const request = require('supertest');
const jwt = require('jsonwebtoken');

jest.mock('../gmailAuth', () => ({
  generateAuthUrl: jest.fn((state) => `https://accounts.google.com/o/oauth2/auth?state=${state}`),
  getTokensFromCode: jest.fn(async () => ({ access_token: 'a', refresh_token: 'r' })),
  createGmailService: jest.fn(),
  parseJobApplicationFromEmail: jest.fn(),
}));
jest.mock('googleapis', () => ({
  google: {
    auth: { OAuth2: jest.fn(() => ({ setCredentials: () => {} })) },
    oauth2: () => ({ userinfo: { get: async () => ({ data: { email: 'inbox@gmail.com' } }) } }),
  },
}));

const app = require('../app');
const User = require('../models/User');
const GmailToken = require('../models/GmailToken');
const { hashToken } = require('../utils/tokenUtils');

const CSRF = { Cookie: 'csrf=t0k3n', 'X-CSRF-Token': 't0k3n' };

const makeUser = async (email = 'user@example.com') => {
  const user = await User.create({ name: 'U', email, password: 'password123', isEmailVerified: true });
  return { user, token: jwt.sign({ id: user._id, tv: 0 }, process.env.JWT_SECRET) };
};
const sessionCookie = (token) => `token=${token}`;
const me = (token) => request(app).get('/api/auth/me').set('Authorization', `Bearer ${token}`);

/** Starts the real Gmail OAuth flow and returns what the browser would hold. */
const startGmailOAuth = async (token) => {
  const res = await request(app).get('/api/gmail/auth').set('Authorization', `Bearer ${token}`).expect(302);
  const state = new URL(res.headers.location).searchParams.get('state');
  const cookie = res.headers['set-cookie'].find((c) => c.startsWith('gmail_oauth_nonce='));
  return { state, cookie: cookie?.split(';')[0], rawCookie: cookie };
};
const callback = (state, cookie) => {
  const req = request(app).get('/api/gmail/oauth2callback').query({ code: 'c', state });
  return cookie ? req.set('Cookie', cookie) : req;
};

describe('Gmail OAuth state token', () => {
  it('is not accepted as a login token', async () => {
    const { token } = await makeUser();
    const { state } = await startGmailOAuth(token);
    await me(state).expect(401);
  });

  it('only completes in the browser that started the flow', async () => {
    const { user, token } = await makeUser();
    const { state, cookie, rawCookie } = await startGmailOAuth(token);
    expect(rawCookie).toMatch(/HttpOnly/);

    await callback(state).expect(401);
    await callback(state, 'gmail_oauth_nonce=someone-elses').expect(401);
    expect(await GmailToken.countDocuments()).toBe(0);

    const ok = await callback(state, cookie).expect(302);
    expect(ok.headers.location).toContain('gmail_connected=true');
    expect(ok.headers['set-cookie'].join()).toMatch(/gmail_oauth_nonce=;[^,]*Max-Age=0/);
    expect((await GmailToken.findOne({ userId: String(user._id) })).access_token).toBe('a');
  });

  it('rejects a login token used as state', async () => {
    const { token } = await makeUser();
    const { cookie } = await startGmailOAuth(token);
    await callback(token, cookie).expect(401);
  });

  it('cannot be started with a revoked session', async () => {
    const { user, token } = await makeUser();
    await User.updateOne({ _id: user._id }, { $inc: { tokenVersion: 1 } });
    await request(app).get('/api/gmail/auth').set('Authorization', `Bearer ${token}`).expect(401);
  });
});

describe('CSRF protection on auth and gmail writes', () => {
  it.each([
    ['put', '/api/auth/me'],
    ['put', '/api/auth/password'],
    ['post', '/api/auth/logout-all'],
    ['delete', '/api/auth/delete'],
    ['delete', '/api/gmail/disconnect'],
    ['post', '/api/gmail/scan'],
  ])('%s %s is rejected with a session cookie but no CSRF header', async (method, path) => {
    const { user, token } = await makeUser();
    const res = await request(app)[method](path).set('Cookie', sessionCookie(token)).send({});
    expect(res.status).toBe(403);
    expect(await User.findById(user._id)).not.toBeNull();
  });

  it('allows the write when the header matches the cookie', async () => {
    const { token } = await makeUser();
    await request(app).put('/api/auth/me')
      .set('Cookie', `${sessionCookie(token)}; csrf=t0k3n`).set('X-CSRF-Token', 't0k3n')
      .send({ name: 'Renamed' }).expect(200);
  });

  it.each([
    '/api/auth/register', '/api/auth/login', '/api/auth/verify-email',
    '/api/auth/forgot-password', '/api/auth/reset-password', '/api/auth/contact',
  ])('does not require a CSRF token before sign-in on %s', async (path) => {
    const res = await request(app).post(path).send({});
    expect(res.status).not.toBe(403);
  });

  it('issues the CSRF cookie on auth routes', async () => {
    const res = await request(app).get('/api/auth/me');
    expect(res.headers['set-cookie'].join()).toMatch(/csrf=/);
  });
});

describe('password changes revoke other sessions', () => {
  it('change: old tokens stop working and this browser gets a new one', async () => {
    const { token } = await makeUser();
    const res = await request(app).put('/api/auth/password')
      .set('Authorization', `Bearer ${token}`).set(CSRF)
      .send({ currentPassword: 'password123', newPassword: 'newpass123' }).expect(200);

    await me(token).expect(401);
    const fresh = res.headers['set-cookie'].find((c) => c.startsWith('token=')).split(';')[0];
    await request(app).get('/api/auth/me').set('Cookie', fresh).expect(200);
  });

  it('reset: old tokens stop working', async () => {
    const { user, token } = await makeUser();
    await User.updateOne({ _id: user._id }, {
      passwordResetToken: hashToken('reset-me'),
      passwordResetExpires: new Date(Date.now() + 60_000),
    });
    await request(app).post('/api/auth/reset-password').send({ token: 'reset-me', password: 'newpass123' }).expect(200);

    await me(token).expect(401);
  });
});

describe('gmailOAuthStateService', () => {
  const { createOAuthState, verifyOAuthState } = require('../services/gmailOAuthStateService');

  it('returns the user id only for the matching nonce', () => {
    const { state, nonce } = createOAuthState('user-1');
    expect(verifyOAuthState(state, nonce)).toBe('user-1');
    expect(verifyOAuthState(state, 'wrong')).toBeNull();
    expect(verifyOAuthState(state, '')).toBeNull();
    expect(verifyOAuthState('garbage', nonce)).toBeNull();
  });
});

describe('setPasswordAndRevokeSessions', () => {
  const { setPasswordAndRevokeSessions } = require('../services/passwordService');

  it('stores the new password hashed and bumps tokenVersion', async () => {
    const { user } = await makeUser();
    await setPasswordAndRevokeSessions(user, 'another-pass');
    const saved = await User.findById(user._id);
    expect(saved.tokenVersion).toBe(1);
    expect(saved.password).not.toBe('another-pass');
    expect(await saved.comparePassword('another-pass')).toBe(true);
  });
});
