// Public pages behind the unsubscribe link in reminder emails. No session is
// involved: the signed token in the URL is the only authority.
const express = require('express');
const { z } = require('zod');
const logger = require('../utils/logger').child({ module: 'reminder-routes' });
const { createRateLimiter } = require('../middleware/security');
const { verifyUnsubscribeToken, setRemindersEnabled } = require('../services/unsubscribeService');

const router = express.Router();
const limiter = createRateLimiter(15 * 60 * 1000, 30, 'Too many requests — try again later');
const querySchema = z.object({ token: z.string().regex(/^[a-f0-9]{24}\.[a-f0-9]{64}$/) });

const page = (title, body) => `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>${title}</title></head>
<body style="font-family:Arial,sans-serif;max-width:480px;margin:64px auto;padding:0 16px">
<h1 style="font-size:22px">${title}</h1>${body}</body></html>`;

// The token is safe to interpolate: querySchema allows only hex and one dot
const button = (action, token, label) =>
  `<form method="post" action="/api/reminders/${action}?token=${token}">
<button type="submit" style="padding:10px 20px">${label}</button></form>`;

/** @type {import('express').RequestHandler} */
const requireToken = (req, res, next) => {
  const parsed = querySchema.safeParse(req.query);
  const userId = parsed.success ? verifyUnsubscribeToken(parsed.data.token) : null;
  if (!userId) {
    return res.status(400).send(page('This link is not valid', '<p>Use the link from your most recent reminder email.</p>'));
  }
  res.locals.userId = userId;
  res.locals.token = parsed.data.token;
  return next();
};

// GET only asks: mail scanners open links, which must not unsubscribe anyone
router.get('/unsubscribe', limiter, requireToken, (req, res) => {
  res.send(page('Stop reminder emails?', button('unsubscribe', res.locals.token, 'Unsubscribe')));
});

const toggle = (enabled, render) => async (req, res) => {
  try {
    await setRemindersEnabled(res.locals.userId, enabled);
    res.send(render(res.locals.token));
  } catch (error) {
    logger.error({ err: error }, 'Failed to update reminder preference');
    res.status(500).send(page('Something went wrong', '<p>Please try again.</p>'));
  }
};

router.post('/unsubscribe', limiter, requireToken, toggle(false, (token) =>
  page('You are unsubscribed', `<p>You will not get any more reminder emails.</p>${button('resubscribe', token, 'Turn them back on')}`)));

router.post('/resubscribe', limiter, requireToken, toggle(true, () =>
  page('Reminders are on', '<p>You will get reminder emails again.</p>')));

module.exports = router;
