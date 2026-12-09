// Double-submit cookie CSRF protection:
// - the server issues a readable `csrf` cookie holding a random token
// - the client mirrors it in the `X-CSRF-Token` header on state-changing requests
const crypto = require('crypto');
const { getCookie, setCsrfCookie } = require('../utils/cookies');

const CSRF_COOKIE_NAME = 'csrf';
const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);

// Public endpoints used before sign-in. They act on what is in the request body,
// not on a session cookie, and a first-time visitor may not have a token yet.
const EXEMPT_PATHS = new Set([
  '/api/auth/register',
  '/api/auth/login',
  '/api/auth/verify-email',
  '/api/auth/forgot-password',
  '/api/auth/reset-password',
  '/api/auth/contact',
  // Posted from an email, with no session: the signed token is the authority
  '/api/reminders/unsubscribe',
  '/api/reminders/resubscribe',
]);

/** @type {import('express').RequestHandler} */
const issueCsrfCookie = (req, res, next) => {
  setCsrfCookie(res, getCookie(req, CSRF_COOKIE_NAME) || crypto.randomBytes(24).toString('hex'));
  return next();
};

/** @type {import('express').RequestHandler} */
const verifyCsrf = (req, res, next) => {
  if (SAFE_METHODS.has(req.method) || EXEMPT_PATHS.has(req.path)) return next();

  const cookieToken = getCookie(req, CSRF_COOKIE_NAME);
  const headerToken = req.get('X-CSRF-Token') || '';
  if (!cookieToken || !headerToken || cookieToken !== headerToken) {
    return res.status(403).json({ error: 'CSRF validation failed' });
  }
  return next();
};

module.exports = { issueCsrfCookie, verifyCsrf };
