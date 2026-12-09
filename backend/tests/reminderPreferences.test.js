jest.mock('nodemailer');

const request = require('supertest');
const nodemailer = require('nodemailer');
const app = require('../app');
const Job = require('../models/Job');
const User = require('../models/User');
const { runReminders } = require('../utils/reminderService');

const DAY = 86400000;
let sendMail;

beforeEach(() => {
  process.env.EMAIL_USER = 'reminders@example.com';
  process.env.EMAIL_PASS = 'secret';
  process.env.BACKEND_URL = 'https://api.example.test';
  sendMail = jest.fn().mockResolvedValue({});
  nodemailer.createTransport.mockReturnValue({ sendMail });
});
afterAll(() => {
  delete process.env.EMAIL_USER;
  delete process.env.EMAIL_PASS;
  delete process.env.BACKEND_URL;
});

const makeUser = (email = 'a@example.com') =>
  User.create({ name: 'A', email, password: 'secret123', isEmailVerified: true });

const makeStaleJob = async (userId, company = 'Acme', ageDays = 20) => {
  const job = await Job.create({ userId, company, role: 'Engineer', status: 'Applied' });
  await Job.collection.updateOne({ _id: job._id }, { $set: { updatedAt: new Date(Date.now() - ageDays * DAY) } });
  return job;
};

const run = async () => {
  const previous = process.env.NODE_ENV;
  process.env.NODE_ENV = 'development';
  try {
    await runReminders();
  } finally {
    process.env.NODE_ENV = previous;
  }
};

/** Pretend the last email to this user went out `days` ago. */
const ageLastEmail = (userId, days) =>
  User.collection.updateOne({ _id: userId }, { $set: { lastReminderSentAt: new Date(Date.now() - days * DAY) } });

const unsubscribeLink = () => {
  const header = sendMail.mock.calls[0][0].headers['List-Unsubscribe'];
  return new URL(header.slice(1, -1));
};
const pathOf = (url) => `${url.pathname}${url.search}`;

describe('how often reminders are sent', () => {
  it('does not repeat the next day', async () => {
    const user = await makeUser();
    await makeStaleJob(user._id);
    await run();
    await run();
    expect(sendMail).toHaveBeenCalledTimes(1);
  });

  it('does not mention the same unchanged job again a week later', async () => {
    const user = await makeUser();
    await makeStaleJob(user._id);
    await run();
    await ageLastEmail(user._id, 8);
    await run();
    expect(sendMail).toHaveBeenCalledTimes(1);
  });

  it('mentions only newly stale jobs, at most once a week', async () => {
    const user = await makeUser();
    await makeStaleJob(user._id, 'First');
    await run();
    await makeStaleJob(user._id, 'Second');
    await run();
    expect(sendMail).toHaveBeenCalledTimes(1);

    await ageLastEmail(user._id, 8);
    await run();
    expect(sendMail).toHaveBeenCalledTimes(2);
    expect(sendMail.mock.calls[1][0].html).toContain('Second');
    expect(sendMail.mock.calls[1][0].html).not.toContain('First');
  });

  it('leaves the job update time alone', async () => {
    const user = await makeUser();
    const job = await makeStaleJob(user._id);
    const before = (await Job.findById(job._id).lean()).updatedAt;
    await run();
    expect((await Job.findById(job._id).lean()).updatedAt).toEqual(before);
  });

  it('keeps going after one failed send, and retries only that user', async () => {
    const first = await makeUser('first@example.com');
    const second = await makeUser('second@example.com');
    await makeStaleJob(first._id);
    await makeStaleJob(second._id);
    sendMail.mockRejectedValueOnce(new Error('smtp down'));

    await run();
    expect(sendMail).toHaveBeenCalledTimes(2);
    const failed = sendMail.mock.calls[0][0].to;

    sendMail.mockClear();
    await run();
    expect(sendMail.mock.calls.map((c) => c[0].to)).toEqual([failed]);
  });
});

describe('unsubscribe', () => {
  const sendOne = async () => {
    const user = await makeUser();
    await makeStaleJob(user._id);
    await run();
    return user;
  };
  const enabled = async (user) => (await User.findById(user._id).lean()).emailRemindersEnabled;

  it('is linked from the email and its one-click headers', async () => {
    await sendOne();
    const mail = sendMail.mock.calls[0][0];
    const link = unsubscribeLink();
    expect(link.origin).toBe('https://api.example.test');
    expect(mail.headers['List-Unsubscribe-Post']).toBe('List-Unsubscribe=One-Click');
    expect(mail.html).toContain(link.href);
  });

  it('opening the link only asks for confirmation', async () => {
    const user = await sendOne();
    const res = await request(app).get(pathOf(unsubscribeLink())).expect(200);
    expect(res.text).toContain('<form method="post"');
    expect(await enabled(user)).toBe(true);
  });

  it('confirming stops reminders, and they can be turned back on', async () => {
    const user = await sendOne();
    const link = unsubscribeLink();
    // No cookies or CSRF token: this is what a mail provider's one-click sends
    const res = await request(app).post(pathOf(link)).type('form').send('List-Unsubscribe=One-Click').expect(200);
    expect(await enabled(user)).toBe(false);

    await makeStaleJob(user._id, 'Another');
    await ageLastEmail(user._id, 8);
    await run();
    expect(sendMail).toHaveBeenCalledTimes(1);

    expect(res.text).toContain('/api/reminders/resubscribe?token=');
    await request(app).post(`/api/reminders/resubscribe${link.search}`).expect(200);
    expect(await enabled(user)).toBe(true);
  });

  it('rejects a tampered or missing token', async () => {
    const user = await sendOne();
    const other = await makeUser('other@example.com');
    const [, signature] = unsubscribeLink().searchParams.get('token').split('.');

    await request(app).post(`/api/reminders/unsubscribe?token=${other._id}.${signature}`).expect(400);
    await request(app).post('/api/reminders/unsubscribe').expect(400);
    expect(await enabled(other)).toBe(true);
    expect(await enabled(user)).toBe(true);
  });
});

describe('unsubscribe from a real browser', () => {
  it.each(['unsubscribe', 'resubscribe'])('%s accepts a form posted from the API origin itself', async (action) => {
    const user = await makeUser();
    const { createUnsubscribeToken } = require('../services/unsubscribeService');
    await request(app)
      .post(`/api/reminders/${action}?token=${createUnsubscribeToken(String(user._id))}`)
      .set('Origin', 'https://api.example.test')
      .type('form')
      .expect(200);
  });

  it.each(['token', '%74oken'])('keeps the %s query value out of error logs', async (name) => {
    const { logger } = require('../middleware/errorHandler');
    const spy = jest.spyOn(logger, 'warn').mockImplementation(() => {});
    await request(app)
      .post(`/api/reminders/unsubscribe?${name}=super-secret-token`)
      .set('Content-Type', 'application/json')
      .send('{not json');
    expect(spy).toHaveBeenCalled();
    expect(JSON.stringify(spy.mock.calls)).not.toContain('super-secret-token');
    spy.mockRestore();
  });
});

describe('what counts as already reminded', () => {
  it('leaves jobs the email did not name for the next one', async () => {
    const user = await makeUser();
    for (let i = 1; i <= 6; i += 1) await makeStaleJob(user._id, `Company${i}`);
    await run();
    const first = sendMail.mock.calls[0][0].html;
    await ageLastEmail(user._id, 8);
    await run();

    expect(sendMail).toHaveBeenCalledTimes(2);
    const unnamed = [1, 2, 3, 4, 5, 6].filter((i) => !first.includes(`Company${i}<`));
    expect(unnamed).toHaveLength(1);
    expect(sendMail.mock.calls[1][0].html).toContain(`Company${unnamed[0]}<`);
  });

  it('does not mark a job that changed while the email was sending', async () => {
    const user = await makeUser();
    const job = await makeStaleJob(user._id);
    sendMail.mockImplementationOnce(async () => { await Job.updateOne({ _id: job._id }, { notes: 'edited' }); });
    await run();
    expect((await Job.findById(job._id).lean()).reminderSentAt).toBeUndefined();
  });

  it('keeps the weekly limit when recording the jobs fails after a send', async () => {
    const user = await makeUser();
    await makeStaleJob(user._id);
    const spy = jest.spyOn(Job, 'updateMany').mockRejectedValueOnce(new Error('db down'));
    await run();
    await run();
    spy.mockRestore();
    expect(sendMail).toHaveBeenCalledTimes(1);
  });

  it('honours an unsubscribe made while the run is in progress', async () => {
    const first = await makeUser('first@example.com');
    const second = await makeUser('second@example.com');
    await makeStaleJob(first._id);
    await makeStaleJob(second._id);
    sendMail.mockImplementationOnce(async ({ to }) => {
      await User.updateMany({ email: { $ne: to } }, { emailRemindersEnabled: false });
    });
    await run();
    expect(sendMail).toHaveBeenCalledTimes(1);
  });
});

describe('unsubscribeService', () => {
  const {
    createUnsubscribeToken, verifyUnsubscribeToken, unsubscribeUrl,
  } = require('../services/unsubscribeService');
  const id = 'a'.repeat(24);

  it('accepts only its own tokens', () => {
    expect(verifyUnsubscribeToken(createUnsubscribeToken(id))).toBe(id);
    expect(verifyUnsubscribeToken(`${id}.abc`)).toBeNull();
    expect(verifyUnsubscribeToken('')).toBeNull();
  });

  it('finds the public API origin from the OAuth callback when BACKEND_URL is unset', () => {
    delete process.env.BACKEND_URL;
    process.env.GOOGLE_AUTH_CALLBACK_URL = 'https://api.callback.test/api/auth/google/callback';
    expect(unsubscribeUrl(id).startsWith('https://api.callback.test/api/reminders/unsubscribe?token=')).toBe(true);
    delete process.env.GOOGLE_AUTH_CALLBACK_URL;
  });
});
