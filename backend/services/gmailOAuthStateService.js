/**
 * The `state` parameter for the Gmail connect flow.
 *
 * It travels through Google and browser history, so it must not work as a login
 * token: it is signed with its own derived key. It must also be useless outside
 * the browser that started the flow, so it carries the hash of a nonce that only
 * that browser holds in a cookie.
 */
const crypto = require('crypto');
const jwt = require('jsonwebtoken');
const { hashToken, generateToken } = require('../utils/tokenUtils');

const STATE_TTL_SECONDS = 10 * 60;
const KEY_PURPOSE = 'gmail-oauth-state';

const stateKey = () => crypto
  .createHmac('sha256', process.env.JWT_SECRET || 'your-secret-key')
  .update(KEY_PURPOSE)
  .digest('hex');

/**
 * @param {string} userId
 * @returns {{ state: string, nonce: string }} send `state` to Google, keep `nonce` in the browser
 */
const createOAuthState = (userId) => {
  const nonce = generateToken();
  const state = jwt.sign({ id: userId, nh: hashToken(nonce) }, stateKey(), { expiresIn: STATE_TTL_SECONDS });
  return { state, nonce };
};

/**
 * @param {string} state value returned by Google
 * @param {string} nonce value from this browser's cookie
 * @returns {string|null} the user id, or null if the state is invalid, expired or from another browser
 */
const verifyOAuthState = (state, nonce) => {
  if (!nonce) return null;
  try {
    const decoded = jwt.verify(state, stateKey());
    return decoded.nh === hashToken(nonce) ? String(decoded.id) : null;
  } catch (error) {
    if (error instanceof jwt.JsonWebTokenError) return null;
    throw error;
  }
};

module.exports = { createOAuthState, verifyOAuthState, STATE_TTL_SECONDS };
