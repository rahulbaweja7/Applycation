/**
 * Unsubscribe links for reminder emails.
 *
 * The token must work without a login, from any device, for as long as the email
 * exists, so it does not expire. It can only toggle reminders for one user, and
 * is signed with its own derived key so it is useless as anything else.
 */
const crypto = require('crypto');
const User = require('../models/User');

const KEY_PURPOSE = 'reminder-unsubscribe';

const sign = (userId) => crypto
  .createHmac('sha256', crypto
    .createHmac('sha256', process.env.JWT_SECRET || 'your-secret-key')
    .update(KEY_PURPOSE)
    .digest())
  .update(userId)
  .digest('hex');

/** @param {string} userId @returns {string} */
const createUnsubscribeToken = (userId) => `${userId}.${sign(userId)}`;

/**
 * @param {string} token
 * @returns {string|null} the user id, or null if the token was not issued by us
 */
const verifyUnsubscribeToken = (token) => {
  const [userId, signature = ''] = String(token).split('.');
  const expected = Buffer.from(sign(userId));
  const given = Buffer.from(signature);
  return given.length === expected.length && crypto.timingSafeEqual(given, expected) ? userId : null;
};

/** Public origin of this API. Falls back to the OAuth callback URLs, which must already be public. */
const apiOrigin = () => {
  const configured = process.env.BACKEND_URL
    || process.env.GOOGLE_AUTH_CALLBACK_URL
    || process.env.REDIRECT_URI
    || 'http://localhost:3001';
  return new URL(configured).origin;
};

/** @param {string} userId @returns {string} */
const unsubscribeUrl = (userId) =>
  `${apiOrigin()}/api/reminders/unsubscribe?token=${createUnsubscribeToken(userId)}`;

/**
 * @param {string} userId
 * @param {boolean} enabled
 * @returns {Promise<void>}
 */
const setRemindersEnabled = async (userId, enabled) => {
  await User.updateOne({ _id: userId }, { emailRemindersEnabled: enabled });
};

module.exports = { createUnsubscribeToken, verifyUnsubscribeToken, unsubscribeUrl, setRemindersEnabled };
