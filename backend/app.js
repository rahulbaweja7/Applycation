const express = require('express');
const compression = require('compression');
const session = require('express-session');
const logger = require('./utils/logger');
const RedisStoreLib = require('connect-redis').default;
const { Redis } = require('ioredis');
const passport = require('passport');
const { setupSecurity } = require('./middleware/security');
const { notFound, errorHandler } = require('./middleware/errorHandler');
const crypto = require('crypto');
const { getCookie, setCsrfCookie } = require('./utils/cookies');

const app = express();

// Trust proxy in production (for correct secure cookies behind proxies)
if (process.env.NODE_ENV === 'production') {
  app.set('trust proxy', 1);
}

// Observability removed (Sentry disabled)

// Security and basic middleware
setupSecurity(app);
app.use(compression()); // gzip all responses > 1KB
app.use(express.json({ limit: '512kb' }));

// Session configuration (kept for passport compatibility); no auth data stored here
(() => {
  const base = {
    secret: process.env.SESSION_SECRET || 'your-secret-key',
    resave: false,
    saveUninitialized: false,
    cookie: {
      secure: process.env.NODE_ENV === 'production',
      sameSite: process.env.NODE_ENV === 'production' ? 'lax' : 'lax',
      httpOnly: true,
      maxAge: 24 * 60 * 60 * 1000,
    },
  };
  if (process.env.REDIS_URL) {
    const client = new Redis(process.env.REDIS_URL);
    const RedisStore = RedisStoreLib;
    app.use(session({
      ...base,
      store: new RedisStore({ client, prefix: 'sess:' }),
    }));
  } else {
    app.use(session(base));
  }
})();

// Initialize Passport
app.use(passport.initialize());
app.use(passport.session());

// Models
const Job = require('./models/Job');
const User = require('./models/User');
const { isGoogleEmailVerified, linkGoogleToExistingUser } = require('./services/googleAccountService');

// Passport configuration (Google OAuth)
passport.use(new (require('passport-google-oauth20').Strategy)({
  clientID: process.env.GOOGLE_CLIENT_ID,
  clientSecret: process.env.GOOGLE_CLIENT_SECRET,
  callbackURL: process.env.GOOGLE_AUTH_CALLBACK_URL || `${process.env.BACKEND_URL || 'http://localhost:3001'}/api/auth/google/callback`,
}, async (accessToken, refreshToken, profile, done) => {
  try {
    const email = (profile.emails && profile.emails[0] && profile.emails[0].value || '').toLowerCase();

    // 1) Prefer existing link by googleId
    let user = await User.findOne({ googleId: profile.id });
    if (user) return done(null, user);

    // 2) Link to existing account with same email (user registered with email/password earlier).
    //    Only a Google-verified email may claim an existing account.
    if (email) {
      const existingByEmail = await User.findOne({ email });
      if (existingByEmail) {
        if (!isGoogleEmailVerified(profile)) return done(null, false);
        return done(null, await linkGoogleToExistingUser(existingByEmail, profile));
      }
    }

    // 3) Create the Google user. Matches on googleId only: an email collision
    //    (account registered concurrently) falls through to the linking rules below.
    const upsertEmail = email || `user-${profile.id}@google.local`;
    const pictureUrl = (profile.photos && profile.photos[0] && profile.photos[0].value) || undefined;
    const filter = { googleId: profile.id };
    try {
      const doc = await User.findOneAndUpdate(
        filter,
        {
          $setOnInsert: {
            email: upsertEmail,
            name: profile.displayName || 'User',
            createdAt: new Date(),
            isActive: true,
          },
          $set: {
            googleId: profile.id,
            isEmailVerified: true,
            ...(pictureUrl ? { picture: pictureUrl } : {}),
          },
        },
        { new: true, upsert: true }
      );
      return done(null, doc);
    } catch (e) {
      // If duplicate by email raced, link explicitly by email
      const isDup = e && (e.code === 11000 || /E11000/.test(String(e && e.message)));
      if (isDup && email) {
        const existing = await User.findOne({ email: upsertEmail });
        if (existing) {
          if (!isGoogleEmailVerified(profile)) return done(null, false);
          return done(null, await linkGoogleToExistingUser(existing, profile));
        }
      }
      return done(e, null);
    }
  } catch (error) {
    return done(error, null);
  }
}));

// Log which OAuth client and callback URL are configured (for diagnosing redirect_uri_mismatch)
try {
  const cbUrl = process.env.GOOGLE_AUTH_CALLBACK_URL || `${process.env.BACKEND_URL || 'http://localhost:3001'}/api/auth/google/callback`;
  const cid = process.env.GOOGLE_CLIENT_ID || '';
  const cidSuffix = cid.length > 8 ? cid.slice(-8) : cid;
  logger.info({ clientIdSuffix: cidSuffix, callbackURL: cbUrl }, '[OAUTH] Google OAuth configured');
} catch (_) {}

passport.serializeUser((user, done) => {
  done(null, user.id);
});

passport.deserializeUser(async (id, done) => {
  try {
    const user = await User.findById(id);
    done(null, user);
  } catch (error) {
    done(error, null);
  }
});

// Routes
const authRoutes = require('./routes/auth');
const gmailRoutes = require('./routes/gmail');
const { isAuthenticated } = require('./middleware/auth');

app.use('/api/auth', authRoutes);
app.use('/api/gmail', gmailRoutes);

// Lightweight CSRF protection (double-submit cookie):
// - Server issues a non-HttpOnly `csrf` cookie with a random token
// - Client mirrors it in `X-CSRF-Token` header for state-changing requests
const CSRF_COOKIE_NAME = 'csrf';
const regenerateCsrfIfMissing = (req, res, next) => {
  // Reuse existing token if present on the request; otherwise, create a new one
  const existingToken = getCookie(req, CSRF_COOKIE_NAME);
  const token = existingToken || crypto.randomBytes(24).toString('hex');
  setCsrfCookie(res, token);
  return next();
};

const verifyCsrf = (req, res, next) => {
  // Skip safe methods
  const method = (req.method || 'GET').toUpperCase();
  if (method === 'GET' || method === 'HEAD' || method === 'OPTIONS') return next();

  const cookieToken = getCookie(req, CSRF_COOKIE_NAME);
  const headerToken = req.get('X-CSRF-Token') || req.get('x-csrf-token') || '';
  if (!cookieToken || !headerToken || cookieToken !== headerToken) {
    return res.status(403).json({ error: 'CSRF validation failed' });
  }
  return next();
};

app.use(regenerateCsrfIfMissing);
app.use(verifyCsrf);

// Health check (basic ping)
app.get('/healthz', (req, res) => {
  res.json({ ok: true, service: 'internly-api', time: new Date().toISOString() });
});

// Deep health check — verifies DB connectivity, reports uptime + memory
app.get('/api/health', async (req, res) => {
  const start = Date.now();
  try {
    const mongoose = require('mongoose');
    const dbState = mongoose.connection.readyState;
    if (dbState !== 1) {
      return res.status(503).json({ ok: false, db: 'disconnected', latencyMs: Date.now() - start });
    }
    await mongoose.connection.db.admin().ping();
    res.json({ ok: true, db: 'connected', latencyMs: Date.now() - start });
  } catch (err) {
    res.status(503).json({ ok: false, db: 'error', latencyMs: Date.now() - start });
  }
});

// Status precedence for auto-promotion
const statusRank = {
  'Applied': 1,
  'Online Assessment': 2,
  'Phone Interview': 3,
  'Technical Interview': 4,
  'Final Interview': 5,
  'Waitlisted': 6,
  'Accepted': 7,
  'Rejected': 7,
  'Withdrawn': 7,
};

// Protected job routes
app.get('/api/jobs', isAuthenticated, async (req, res) => {
  try {
    const isSummary = req.query.summary === '1' || req.query.summary === 'true';
    const page = parseInt(req.query.page, 10) || 0;
    const limit = Math.min(parseInt(req.query.limit, 10) || 500, 500);
    const isPaginated = page > 0 && limit > 0;

    let query = Job.find({ userId: req.user._id });
    if (isSummary) {
      query = query.select('company role location status stipend dateApplied interviewDate notes emailId statusHistory createdAt');
    }
    query = query.sort({ dateApplied: -1, createdAt: -1 });

    if (isPaginated) {
      query = query.skip((page - 1) * limit).limit(limit);
    }

    const docs = await query.lean();

    if (isSummary) {
      const trimmed = (docs || []).map((j) => ({
        ...j,
        statusHistory: Array.isArray(j.statusHistory) ? j.statusHistory.slice(-2) : [],
      }));
      if (isPaginated) {
        const total = await Job.countDocuments({ userId: req.user._id });
        return res.json({ jobs: trimmed, total, page, limit, pages: Math.ceil(total / limit) });
      }
      return res.json(trimmed);
    }

    res.json(docs);
  } catch (error) {
    logger.error({ err: error }, 'Failed to load jobs');
    res.status(500).json({ error: 'Failed to load jobs' });
  }
});

const validate = require('./middleware/validate');
const { createJobSchema, updateJobSchema, bulkJobSchema } = require('./schemas/job');
const { createRateLimiter } = require('./middleware/security');
const jobCreateLimiter = createRateLimiter(60 * 60 * 1000, 100, 'Too many jobs created — try again in an hour');

app.post('/api/jobs', isAuthenticated, jobCreateLimiter, validate(createJobSchema), async (req, res) => {
  try {
    const { company, role, status, dateApplied, notes, emailId, subject, location, stipend, onlyUpdateStatusIfExists } = req.body;

    const normalize = (v) => (v || '').toString().toLowerCase().replace(/&/g, ' and ').replace(/[^a-z0-9]+/g, ' ').trim().replace(/\s+/g, ' ');
    const normalizedCompany = normalize(company);
    const normalizedRole = normalize(role)
      .replace(/software\s+engineer/gi, 'swe')
      .replace(/full\s*stack/gi, 'fullstack')
      .replace(/internship/gi, 'intern')
      .trim();

    // Find existing job for same user + company + role
    let job = await Job.findOne({ userId: req.user._id, normalizedCompany, normalizedRole });

    if (!job) {
      job = new Job({
        userId: req.user._id,
        company,
        role,
        location,
        status: status || 'Applied',
        stipend,
        dateApplied,
        notes,
        emailId,
        statusHistory: [
          { status: status || 'Applied', at: new Date(dateApplied || Date.now()), source: 'gmail', emailId, subject },
        ],
      });
      await job.save();
      return res.status(201).json(job);
    }

    // Existing job found
    const currentRank = statusRank[job.status] || 0;
    const incomingRank = statusRank[status] || 0;
    let updated = false;
    if (onlyUpdateStatusIfExists) {
      // Only update status (and history) for existing job; do not touch other fields
      if (incomingRank > currentRank) {
        job.status = status;
        job.statusHistory.push({ status, at: new Date(), source: 'gmail', ...(emailId ? { emailId } : {}), ...(subject ? { subject } : {}) });
        updated = true;
      }
    } else {
      // Merge into existing: promote status by precedence and enrich missing fields
      if (incomingRank > currentRank) {
        job.status = status;
        updated = true;
      }
      if (location && !job.location) { job.location = location; updated = true; }
      if (stipend && !job.stipend) { job.stipend = stipend; updated = true; }
      if (dateApplied && (!job.dateApplied || new Date(dateApplied) < job.dateApplied)) {
        job.dateApplied = dateApplied; // keep earliest application date
        updated = true;
      }
      if (notes) { job.notes = job.notes ? `${job.notes}\n${notes}` : notes; updated = true; }

      const hasEmailInHistory = emailId && (job.emailId === emailId || (job.statusHistory || []).some(h => h.emailId === emailId));
      if (emailId && !hasEmailInHistory) {
        if (!job.emailId) { job.emailId = emailId; updated = true; }
        // Only record a history entry if status meaningfully changed
        const willChangeStatus = (incomingRank > currentRank) || (status && status !== job.status);
        if (willChangeStatus) {
          job.statusHistory.push({ status: status || job.status, at: new Date(), source: 'gmail', emailId, subject });
          updated = true;
        }
      } else if (incomingRank > currentRank) {
        // Record status change without duplicating emailId
        job.statusHistory.push({ status: status, at: new Date(), source: 'gmail', subject });
        updated = true;
      }
    }

    if (!updated) {
      return res.status(200).json(job);
    }

    await job.save();
    res.status(200).json(job);
  } catch (error) {
    logger.error({ err: error }, 'Failed to save job');
    res.status(500).json({ error: 'Failed to save job' });
  }
});

// Bulk import from Gmail — accepts up to 200 jobs in one request.
// Uses 2 DB queries (find candidates + bulkWrite) regardless of batch size,
// replacing N sequential POST /api/jobs calls from the browser.
app.post('/api/jobs/bulk', isAuthenticated, validate(bulkJobSchema), async (req, res) => {
  try {
    const { jobs } = req.body;

    const userId = req.user._id;

    const normalizeKey = (v) => (v || '').toString().toLowerCase()
      .replace(/&/g, ' and ')
      .replace(/[^a-z0-9]+/g, ' ')
      .trim()
      .replace(/\s+/g, ' ');

    // Normalize each incoming job and build a lookup key
    const normalized = jobs.map((j) => {
      const nc = normalizeKey(j.company || '');
      const nr = normalizeKey(j.role || j.position || '');
      return { ...j, _nc: nc, _nr: nr, _key: `${nc}::${nr}` };
    });

    // Single query to find all existing jobs that could match by company
    const nCompanies = [...new Set(normalized.map((j) => j._nc))];
    const existing = await Job.find({ userId, normalizedCompany: { $in: nCompanies } }).lean();

    // Build map: "normalizedCompany::normalizedRole" → existing job
    const existingMap = new Map();
    for (const job of existing) {
      existingMap.set(`${job.normalizedCompany}::${job.normalizedRole}`, job);
    }

    const ops = [];
    let created = 0;
    let updated = 0;
    let skipped = 0;

    for (const j of normalized) {
      const existingJob = existingMap.get(j._key);
      const incomingStatus = j.status || 'Applied';

      if (!existingJob) {
        ops.push({
          insertOne: {
            document: {
              userId,
              company: j.company || 'Unknown Company',
              role: j.role || j.position || 'Unknown Position',
              location: j.location || '',
              status: incomingStatus,
              stipend: j.stipend || '',
              dateApplied: j.dateApplied ? new Date(j.dateApplied) : new Date(),
              notes: j.notes || '',
              emailId: j.emailId || null,
              subject: j.subject || null,
              normalizedCompany: j._nc,
              normalizedRole: j._nr,
              statusHistory: [{
                status: incomingStatus,
                at: new Date(j.dateApplied || Date.now()),
                source: 'gmail',
                emailId: j.emailId || null,
                subject: j.subject || null,
              }],
              createdAt: new Date(),
              updatedAt: new Date(),
            },
          },
        });
        created++;
      } else {
        const currentRank = statusRank[existingJob.status] || 0;
        const incomingRank = statusRank[incomingStatus] || 0;
        if (incomingRank <= currentRank) {
          skipped++;
          continue;
        }
        // Promote status and record in history
        ops.push({
          updateOne: {
            filter: { _id: existingJob._id },
            update: {
              $set: { status: incomingStatus, updatedAt: new Date() },
              $push: {
                statusHistory: {
                  status: incomingStatus,
                  at: new Date(),
                  source: 'gmail',
                  ...(j.emailId ? { emailId: j.emailId } : {}),
                  ...(j.subject ? { subject: j.subject } : {}),
                },
              },
            },
          },
        });
        updated++;
      }
    }

    if (ops.length > 0) {
      await Job.bulkWrite(ops, { ordered: false });
    }

    res.json({ success: true, created, updated, skipped });
  } catch (error) {
    logger.error({ err: error }, 'Bulk import error');
    res.status(500).json({ error: 'Failed to import jobs' });
  }
});

app.put('/api/jobs/:id', isAuthenticated, validate(updateJobSchema), async (req, res) => {
  try {
    // Whitelist updatable fields
    const { company, role, status, dateApplied, interviewDate, notes, location, stipend } = req.body || {};
    const update = {};
    if (typeof company === 'string') update.company = company;
    if (typeof role === 'string') update.role = role;
    if (typeof status === 'string') update.status = status;
    if (location !== undefined) update.location = location;
    if (stipend !== undefined) update.stipend = stipend;
    if (dateApplied !== undefined) update.dateApplied = dateApplied;
    if (interviewDate !== undefined) update.interviewDate = interviewDate || null;
    if (typeof notes === 'string') update.notes = notes;

    const job = await Job.findOneAndUpdate(
      { _id: req.params.id, userId: req.user._id },
      update,
      { new: true },
    );
    if (!job) return res.status(404).json({ message: 'Job not found' });
    res.json(job);
  } catch (error) {
    logger.error({ err: error }, 'Failed to update job');
    res.status(500).json({ error: 'Failed to update job' });
  }
});

// delete-all must be registered before /:id so Express doesn't match 'delete-all' as an ID
const deleteAllLimiter = createRateLimiter(10 * 60 * 1000, 1, 'Too many delete requests — wait 10 minutes');
app.delete('/api/jobs/delete-all', isAuthenticated, deleteAllLimiter, async (req, res) => {
  if (req.body?.confirm !== 'delete-all') {
    return res.status(400).json({ error: 'Send { "confirm": "delete-all" } in the request body to confirm' });
  }
  try {
    const result = await Job.deleteMany({ userId: req.user._id });
    res.json({
      message: `Successfully deleted ${result.deletedCount} internship${result.deletedCount !== 1 ? 's' : ''}`,
      deletedCount: result.deletedCount,
    });
  } catch (error) {
    res.status(500).json({ message: 'Failed to delete all internships' });
  }
});

app.delete('/api/jobs/:id', isAuthenticated, async (req, res) => {
  try {
    const job = await Job.findOneAndDelete({ _id: req.params.id, userId: req.user._id });
    if (!job) return res.status(404).json({ message: 'Job not found' });
    res.sendStatus(204);
  } catch (error) {
    res.status(400).json({ message: error.message });
  }
});

// 404 and error handlers
app.use(notFound);
app.use(errorHandler);

module.exports = app;


