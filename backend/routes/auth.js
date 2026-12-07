const express = require('express');
const logger = require('../utils/logger').child({ module: 'auth' });
const passport = require('passport');
const jwt = require('jsonwebtoken');
const User = require('../models/User');
const { isAuthenticated, isNotAuthenticated } = require('../middleware/auth');
const { authLimiter, createRateLimiter } = require('../middleware/security');
const contactLimiter = createRateLimiter(60 * 60 * 1000, 5, 'Too many messages — try again in an hour');
const passwordLimiter = createRateLimiter(60 * 60 * 1000, 5, 'Too many password change attempts — try again in an hour');
const profileLimiter = createRateLimiter(15 * 60 * 1000, 20, 'Too many profile updates — slow down');
const { sendVerificationEmail, sendPasswordResetEmail } = require('../utils/emailService');
const { generateEmailVerificationToken, generatePasswordResetToken, hashToken, verifyToken } = require('../utils/tokenUtils');
const { createTransport } = require('nodemailer');
const validate = require('../middleware/validate');
const {
  registerSchema, loginSchema, verifyEmailSchema,
  forgotPasswordSchema, resetPasswordSchema, contactSchema,
} = require('../schemas/auth');
const { setAuthCookie, clearAuthCookies } = require('../utils/cookies');
const { setPasswordAndRevokeSessions } = require('../services/passwordService');

const router = express.Router();
// Export user data (jobs + basic profile) – authenticated via cookie or Authorization header
router.get('/export', isAuthenticated, async (req, res) => {
  try {
    const Job = require('../models/Job');
    const jobs = await Job.find({ userId: req.user._id }).lean();
    const data = {
      user: req.user.toPublicJSON(),
      jobs,
      exportedAt: new Date().toISOString(),
      version: 1,
    };
    res.setHeader('Content-Type', 'application/json');
    res.setHeader('Content-Disposition', 'attachment; filename="internly-export.json"');
    res.send(JSON.stringify(data, null, 2));
  } catch (e) {
    logger.error({ err: e }, 'Export error');
    res.status(500).json({ error: 'Export failed' });
  }
});

// Delete account and data
router.delete('/delete', isAuthenticated, async (req, res) => {
  try {
    const Job = require('../models/Job');
    const User = require('../models/User');

    const ProcessedEmail = require('../models/ProcessedEmail');
    const GmailToken = require('../models/GmailToken');
    await Promise.all([
      Job.deleteMany({ userId: req.user._id }),
      ProcessedEmail.deleteMany({ userId: req.user._id }).catch(() => {}),
      GmailToken.deleteMany({ userId: req.user._id }).catch(() => {}),
    ]);
    await User.deleteOne({ _id: req.user._id });
    // Also clear auth cookies just like /logout so the browser session is gone
    clearAuthCookies(res);
    res.json({ success: true });
  } catch (e) {
    logger.error({ err: e, userId: req.user?._id }, 'Delete account error');
    res.status(500).json({ error: 'Delete failed' });
  }
});

// Google OAuth routes
router.get(
  '/google',
  authLimiter,
  isNotAuthenticated,
  passport.authenticate('google', {
    scope: ['profile', 'email'],
    prompt: 'select_account',
  })
);

router.get('/google/callback', 
  passport.authenticate('google', { session: false, failureRedirect: (process.env.FRONTEND_URL || 'http://localhost:3000') + '/login?oauth=failed' }),
  async (req, res) => {
    // Stamp last login and issue JWT
    try { req.user.lastLoginAt = new Date(); await req.user.save(); } catch (_) {}
    const token = generateToken(req.user);
    setAuthCookie(res, token);
    const rawUrl = process.env.FRONTEND_URL || 'http://localhost:3000';
    const frontendUrl = rawUrl.replace(/\/$/, ''); // strip trailing slash
    res.redirect(`${frontendUrl}/dashboard`);
  }
);

// Generate JWT token
const generateToken = (user) => {
  return jwt.sign(
    {
      id: user._id,
      email: user.email,
      isEmailVerified: user.isEmailVerified,
      tv: user.tokenVersion ?? 0,
    },
    process.env.JWT_SECRET || 'your-secret-key',
    { expiresIn: '7d' }
  );
};

// Register new user
router.post('/register', authLimiter, isNotAuthenticated, validate(registerSchema), async (req, res) => {
  try {
    const { name, email, password } = req.body;

    // Check if user already exists
    const existingUser = await User.findOne({ email });
    if (existingUser) {
      return res.status(400).json({ error: 'User with this email already exists' });
    }

    // Generate verification token
    const verificationToken = generateEmailVerificationToken();
    const hashedToken = hashToken(verificationToken);

    // Create new user
    const user = new User({
      name,
      email,
      password,
      emailVerificationToken: hashedToken,
      emailVerificationExpires: new Date(Date.now() + 24 * 60 * 60 * 1000) // 24 hours
    });

    await user.save();

    // Send verification email (skip during automated tests)
    if (process.env.NODE_ENV !== 'test') {
      await sendVerificationEmail(email, name, verificationToken);
    }

    // Set JWT cookie
    const token = generateToken(user);
    setAuthCookie(res, token);

    res.status(201).json({
      message: 'User registered successfully. Please check your email to verify your account.',
      user: user.toPublicJSON()
    });

  } catch (error) {
    logger.error({ err: error }, 'Registration error');
    res.status(500).json({ error: 'Registration failed' });
  }
});

// Login user
router.post('/login', authLimiter, isNotAuthenticated, validate(loginSchema), async (req, res) => {
  try {
    const { email, password } = req.body;

    // Find user
    const user = await User.findOne({ email });
    if (!user) {
      return res.status(401).json({ error: 'Invalid email or password' });
    }

    // Check if user is active
    if (!user.isActive) {
      return res.status(401).json({ error: 'Account is deactivated' });
    }

    // Check password
    const isPasswordValid = await user.comparePassword(password);
    if (!isPasswordValid) {
      return res.status(401).json({ error: 'Invalid email or password' });
    }

    user.lastLoginAt = new Date();
    await user.save();

    // Set JWT cookie
    const token = generateToken(user);
    setAuthCookie(res, token);

    res.json({
      message: 'Login successful',
      user: user.toPublicJSON()
    });

  } catch (error) {
    logger.error({ err: error }, 'Login error');
    res.status(500).json({ error: 'Login failed' });
  }
});

// Verify email
router.post('/verify-email', authLimiter, validate(verifyEmailSchema), async (req, res) => {
  try {
    const { token } = req.body;

    const hashedToken = hashToken(token);
    const user = await User.findOne({
      emailVerificationToken: hashedToken,
      emailVerificationExpires: { $gt: Date.now() }
    });

    if (!user) {
      return res.status(400).json({ error: 'Invalid or expired verification token' });
    }

    // Mark email as verified
    user.isEmailVerified = true;
    user.emailVerificationToken = undefined;
    user.emailVerificationExpires = undefined;
    await user.save();

    res.json({ message: 'Email verified successfully' });

  } catch (error) {
    logger.error({ err: error }, 'Email verification error');
    res.status(500).json({ error: 'Email verification failed' });
  }
});

// Request password reset
router.post('/forgot-password', authLimiter, validate(forgotPasswordSchema), async (req, res) => {
  try {
    const { email } = req.body;

    const user = await User.findOne({ email });
    if (!user) {
      // Don't reveal if user exists or not
      return res.json({ message: 'If an account with that email exists, a password reset link has been sent.' });
    }

    // Generate reset token
    const resetToken = generatePasswordResetToken();
    const hashedToken = hashToken(resetToken);

    user.passwordResetToken = hashedToken;
    user.passwordResetExpires = new Date(Date.now() + 60 * 60 * 1000); // 1 hour
    await user.save();

    // Send reset email
    await sendPasswordResetEmail(email, user.name, resetToken);

    res.json({ message: 'If an account with that email exists, a password reset link has been sent.' });

  } catch (error) {
    logger.error({ err: error }, 'Password reset request error');
    res.status(500).json({ error: 'Password reset request failed' });
  }
});

// Reset password
router.post('/reset-password', authLimiter, validate(resetPasswordSchema), async (req, res) => {
  try {
    const { token, password } = req.body;

    const hashedToken = hashToken(token);
    const user = await User.findOne({
      passwordResetToken: hashedToken,
      passwordResetExpires: { $gt: Date.now() }
    });

    if (!user) {
      return res.status(400).json({ error: 'Invalid or expired reset token' });
    }

    user.passwordResetToken = undefined;
    user.passwordResetExpires = undefined;
    await setPasswordAndRevokeSessions(user, password);

    res.json({ message: 'Password reset successfully' });

  } catch (error) {
    logger.error({ err: error }, 'Password reset error');
    res.status(500).json({ error: 'Password reset failed' });
  }
});

// Get current user
router.get('/me', isAuthenticated, (req, res) => {
  res.json({
    user: req.user.toPublicJSON()
  });
});

// Update current user's profile (name/picture)
router.put('/me', isAuthenticated, profileLimiter, async (req, res) => {
  try {
    const { name, picture, location, bio } = req.body || {};

    if (typeof name === 'string') {
      req.user.name = name.trim().slice(0, 64);
    }

    if (typeof picture === 'string') {
      // Accept HTTPS URLs or small data URLs (image/*)
      const isHttpsUrl = /^https:\/\//i.test(picture);
      const isDataUrl = /^data:image\/(png|jpeg|jpg|webp);base64,/i.test(picture);
      if (isHttpsUrl || isDataUrl) {
        // Basic size guard for data URLs (~< 500KB)
        if (isDataUrl && picture.length > 700000) {
          return res.status(400).json({ error: 'Avatar is too large' });
        }
        req.user.picture = picture;
      }
    }

    if (typeof location === 'string') {
      req.user.location = location.trim().slice(0, 120);
    }
    if (typeof bio === 'string') {
      req.user.bio = bio.trim().slice(0, 600);
    }

    await req.user.save();
    return res.json({ user: req.user.toPublicJSON() });
  } catch (e) {
    logger.error({ err: e }, 'Update /me error');
    res.status(500).json({ error: 'Failed to update profile' });
  }
});

// Logout (JWT: client-side token removal)
router.get('/logout', (req, res) => {
  // Clear auth cookies for both host-only and domain-wide scopes
  clearAuthCookies(res);
  const frontendUrl = process.env.FRONTEND_URL || 'http://localhost:3000';
  res.redirect(`${frontendUrl}/`);
});

// Invalidate all existing JWTs by bumping tokenVersion
router.post('/logout-all', isAuthenticated, async (req, res) => {
  try {
    await User.findByIdAndUpdate(req.user._id, { $inc: { tokenVersion: 1 } });
    res.json({ success: true });
  } catch (error) {
    logger.error({ err: error }, 'logout-all error');
    res.status(500).json({ error: 'Failed to invalidate sessions' });
  }
});

// Set or change password for the current user
// - If the user already has a password, currentPassword is required and must match
// - If the account was created via Google (no password yet), currentPassword is optional
router.put('/password', isAuthenticated, passwordLimiter, async (req, res) => {
  try {
    const { currentPassword, newPassword } = req.body || {};

    if (!newPassword || typeof newPassword !== 'string' || newPassword.length < 6) {
      return res.status(400).json({ error: 'New password must be at least 6 characters' });
    }

    const user = req.user;

    // If a password exists, verify current password
    if (user.password) {
      const matches = await user.comparePassword(currentPassword || '');
      if (!matches) {
        return res.status(400).json({ error: 'Current password is incorrect' });
      }
    }

    await setPasswordAndRevokeSessions(user, newPassword);
    // Keep this browser signed in; every other token is now stale
    setAuthCookie(res, generateToken(user));
    return res.json({ success: true });
  } catch (e) {
    logger.error({ err: e }, 'Update password error');
    res.status(500).json({ error: 'Failed to update password' });
  }
});

// Lightweight contact endpoint – sends message to a fixed inbox
router.post('/contact', contactLimiter, validate(contactSchema), async (req, res) => {
  try {
    const { name, email, message } = req.body;

    const to = process.env.CONTACT_TO;
    if (!to) {
      logger.error('CONTACT_TO env var not set — contact form disabled');
      return res.status(500).json({ error: 'Contact form not configured' });
    }
    const subject = `Applycation contact form: ${name}`;
    const text = `From: ${name}${email ? ` <${email}>` : ''}\n\n${message}`;

    // Prefer Resend HTTP API if configured (no dependency on global fetch)
    if (process.env.RESEND_API_KEY) {
      const from = process.env.RESEND_FROM || 'onboarding@resend.dev';
      const payload = JSON.stringify({ from, to, subject, text, reply_to: email || undefined });
      const https = require('node:https');
      const options = {
        hostname: 'api.resend.com',
        path: '/emails',
        method: 'POST',
        headers: {
          'Authorization': `Bearer ${process.env.RESEND_API_KEY}`,
          'Content-Type': 'application/json',
          'Content-Length': Buffer.byteLength(payload),
        },
      };
      const result = await new Promise((resolve, reject) => {
        const req2 = https.request(options, (resp) => {
          let data = '';
          resp.on('data', (d) => (data += d));
          resp.on('end', () => {
            if (resp.statusCode && resp.statusCode >= 200 && resp.statusCode < 300) {
              resolve({ ok: true, status: resp.statusCode, body: data });
            } else {
              logger.error({ statusCode: resp.statusCode, body: data }, 'Resend API error');
              resolve({ ok: false, status: resp.statusCode, body: data });
            }
          });
        });
        req2.on('error', reject);
        req2.write(payload);
        req2.end();
      });
      if (!result.ok) return res.status(500).json({ error: 'Failed to send message' });
      return res.json({ success: true });
    }

    // Fallback to SMTP (Gmail or other)
    if (process.env.EMAIL_USER && process.env.EMAIL_PASS) {
      const transporter = require('nodemailer').createTransport({
        service: 'gmail',
        auth: {
          user: process.env.EMAIL_USER,
          pass: process.env.EMAIL_PASS,
        },
      });
      await transporter.sendMail({
        from: process.env.EMAIL_USER,
        to,
        subject,
        text,
        replyTo: email || undefined,
      });
      return res.json({ success: true });
    }

    logger.error('No email transport configured. Set RESEND_API_KEY (preferred) or EMAIL_USER/EMAIL_PASS.');
    return res.status(500).json({ error: 'Email service not configured' });
  } catch (e) {
    logger.error({ err: e }, 'Contact form error');
    return res.status(500).json({ error: 'Failed to send message' });
  }
});

module.exports = router; 