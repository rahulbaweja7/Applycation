jest.mock('nodemailer');

const nodemailer = require('nodemailer');
const Job = require('../models/Job');
const User = require('../models/User');
const { runReminders } = require('../utils/reminderService');
const { sendVerificationEmail, sendPasswordResetEmail } = require('../utils/emailService');

const INJECTION = '<a href="https://evil.example">Verify here</a>';
const DAY = 86400000;

let sendMail;
beforeEach(() => {
  process.env.EMAIL_USER = 'sender@example.com';
  process.env.EMAIL_PASS = 'pass';
  sendMail = jest.fn().mockResolvedValue({});
  nodemailer.createTransport.mockReturnValue({ sendMail });
});
afterAll(() => {
  delete process.env.EMAIL_USER;
  delete process.env.EMAIL_PASS;
});

const sentHtml = () => sendMail.mock.calls[0][0].html;

const expectEscaped = () => {
  expect(sentHtml()).not.toContain('<a href="https://evil.example">');
  expect(sentHtml()).toContain('&lt;a href=&quot;https://evil.example&quot;&gt;');
};

it.each([
  ['verification', sendVerificationEmail],
  ['password reset', sendPasswordResetEmail],
])('%s email shows the account name as text, not markup', async (_label, send) => {
  await send('someone@example.com', INJECTION, 'token');
  expectEscaped();
});

it('reminder email shows name, company and role as text', async () => {
  const user = await User.create({ name: INJECTION, email: 'r@example.com', password: 'password123', isEmailVerified: true });
  const job = await Job.create({ userId: user._id, company: INJECTION, role: INJECTION, status: 'Applied' });
  await Job.collection.updateOne({ _id: job._id }, { $set: { updatedAt: new Date(Date.now() - 20 * DAY) } });

  const previous = process.env.NODE_ENV;
  process.env.NODE_ENV = 'development';
  try {
    await runReminders();
  } finally {
    process.env.NODE_ENV = previous;
  }
  expectEscaped();
});
