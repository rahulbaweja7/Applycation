const request = require('supertest');
const passport = require('passport');
const app = require('../app');
const User = require('../models/User');

/**
 * Runs the Google strategy's verify callback the way passport would after a
 * successful OAuth exchange.
 * @param {{ id: string, email: string, verified?: boolean }} googleUser
 * @returns {Promise<object|false>} the signed-in user, or false when refused
 */
const signInWithGoogle = ({ id, email, verified = true }) => {
  const verify = passport._strategy('google')._verify;
  const profile = { id, displayName: 'Google User', emails: [{ value: email, verified }], photos: [] };
  return new Promise((resolve, reject) => {
    verify('access-token', 'refresh-token', profile, (err, user) => (err ? reject(err) : resolve(user)));
  });
};

const register = (email, password) =>
  request(app).post('/api/auth/register').send({ name: 'Local User', email, password });

const login = (email, password) =>
  request(app).post('/api/auth/login').send({ email, password });

describe('Google sign-in linking to an existing email account', () => {
  it('clears the password and revokes sessions when the existing account never verified its email', async () => {
    await register('victim@gmail.com', 'attackerpw1').expect(201);
    const before = await User.findOne({ email: 'victim@gmail.com' });
    expect(before.isEmailVerified).toBe(false);

    const linked = await signInWithGoogle({ id: 'google-victim', email: 'victim@gmail.com' });

    expect(String(linked._id)).toBe(String(before._id));
    const after = await User.findById(before._id);
    expect(after.googleId).toBe('google-victim');
    expect(after.isEmailVerified).toBe(true);
    expect(after.password).toBeUndefined();
    expect(after.tokenVersion).toBe((before.tokenVersion ?? 0) + 1);
    await login('victim@gmail.com', 'attackerpw1').expect(401);
  });

  it('keeps the password of an account that already verified its email', async () => {
    await register('owner@gmail.com', 'ownerpw123').expect(201);
    await User.updateOne({ email: 'owner@gmail.com' }, { isEmailVerified: true });
    const before = await User.findOne({ email: 'owner@gmail.com' });

    await signInWithGoogle({ id: 'google-owner', email: 'owner@gmail.com' });

    const after = await User.findById(before._id);
    expect(after.googleId).toBe('google-owner');
    expect(after.tokenVersion).toBe(before.tokenVersion ?? 0);
    await login('owner@gmail.com', 'ownerpw123').expect(200);
  });

  it('refuses to link when Google reports the email as unverified', async () => {
    await register('someone@example.com', 'ownerpw123').expect(201);
    await User.updateOne({ email: 'someone@example.com' }, { isEmailVerified: true });

    const result = await signInWithGoogle({ id: 'google-impostor', email: 'someone@example.com', verified: false });

    expect(result).toBe(false);
    const after = await User.findOne({ email: 'someone@example.com' });
    expect(after.googleId).toBeUndefined();
  });

  it('returns 401 (not 500) for password login on a Google-only account', async () => {
    await signInWithGoogle({ id: 'google-only', email: 'googleonly@gmail.com' });
    await login('googleonly@gmail.com', 'anything123').expect(401);
  });
});

describe('isGoogleEmailVerified', () => {
  const { isGoogleEmailVerified } = require('../services/googleAccountService');
  const withVerified = (verified) => ({ emails: [{ value: 'a@b.com', verified }] });

  it('accepts only an explicit verified flag', () => {
    expect(isGoogleEmailVerified(withVerified(true))).toBe(true);
    expect(isGoogleEmailVerified(withVerified('true'))).toBe(true);
    expect(isGoogleEmailVerified(withVerified(false))).toBe(false);
    expect(isGoogleEmailVerified(withVerified(undefined))).toBe(false);
    expect(isGoogleEmailVerified({})).toBe(false);
  });
});
