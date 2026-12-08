const nodemailer = require('nodemailer');
const he = require('he');
const logger = require('./logger').child({ module: 'reminderService' });
const { unsubscribeUrl } = require('../services/unsubscribeService');

const STALE_DAYS = 14;
const MIN_DAYS_BETWEEN_EMAILS = 7;
const MAX_JOBS_PER_EMAIL = 5;
const ACTIVE_STATUSES = ['Applied', 'Online Assessment', 'Phone Interview', 'Technical Interview', 'Final Interview'];
const MS_PER_DAY = 86400000;

const createTransporter = () => nodemailer.createTransport({
  service: 'gmail',
  auth: { user: process.env.EMAIL_USER, pass: process.env.EMAIL_PASS },
});

const appliedOn = (job) => (job.dateApplied ? ` (Applied ${new Date(job.dateApplied).toLocaleDateString()})` : '');

const sendReminderEmail = async (user, staleJobs, named) => {
  const unsubscribe = unsubscribeUrl(String(user._id));
  const transporter = createTransporter();
  const jobList = named
    .map(j => `<li><strong>${he.escape(j.company)}</strong> — ${he.escape(j.role)}${appliedOn(j)}</li>`)
    .join('');
  const more = staleJobs.length > named.length ? `<p>…and ${staleJobs.length - named.length} more.</p>` : '';
  await transporter.sendMail({
    from: `Internly <${process.env.EMAIL_USER}>`,
    to: user.email,
    headers: {
      'List-Unsubscribe': `<${unsubscribe}>`,
      'List-Unsubscribe-Post': 'List-Unsubscribe=One-Click',
    },
    subject: `${staleJobs.length} application${staleJobs.length !== 1 ? 's' : ''} haven't had updates in ${STALE_DAYS}+ days`,
    html: `
      <div style="font-family:Arial,sans-serif;max-width:600px;margin:0 auto">
        <h2 style="color:#3b82f6">Follow-up reminder</h2>
        <p>Hi ${he.escape(user.name || 'there')},</p>
        <p>These applications haven't had a status update in ${STALE_DAYS}+ days — it might be worth following up:</p>
        <ul>${jobList}</ul>
        ${more}
        <a href="${process.env.FRONTEND_URL || 'http://localhost:3000'}/dashboard"
           style="display:inline-block;background:#3b82f6;color:#fff;padding:10px 20px;border-radius:6px;text-decoration:none;margin-top:16px">
          Open Internly
        </a>
        <p style="color:#9ca3af;font-size:12px;margin-top:24px">
          You're receiving this because you have an Internly account.
          <a href="${unsubscribe}" style="color:#9ca3af">Unsubscribe</a>
        </p>
      </div>`,
  });
};

/**
 * Takes this week's slot for a user, rechecking consent at the moment of sending.
 * @param {string} userId
 * @param {Date} sentAt
 * @returns {Promise<{ previous: Date|undefined }|null>} null if the user must not be emailed
 */
const claimReminderSlot = async (userId, sentAt) => {
  const User = require('../models/User');
  const before = await User.findOneAndUpdate(
    {
      _id: userId,
      emailRemindersEnabled: { $ne: false },
      $or: [
        { lastReminderSentAt: null },
        { lastReminderSentAt: { $lt: new Date(sentAt - MIN_DAYS_BETWEEN_EMAILS * MS_PER_DAY) } },
      ],
    },
    { lastReminderSentAt: sentAt },
  ).select('lastReminderSentAt').lean();
  return before && { previous: before.lastReminderSentAt };
};

/** Gives the slot back after a failed send, so the next run retries. */
const releaseReminderSlot = async (userId, sentAt, previous) => {
  const User = require('../models/User');
  await User.updateOne(
    { _id: userId, lastReminderSentAt: sentAt },
    previous ? { lastReminderSentAt: previous } : { $unset: { lastReminderSentAt: 1 } },
  );
};

/**
 * Emails each user about applications that have gone quiet. A job is mentioned
 * once until it changes, and a user hears from us at most once a week. The week
 * is claimed before sending, so a crash or a failed write can skip a reminder
 * but never repeat one early.
 * @returns {Promise<void>}
 */
const runReminders = async () => {
  if (process.env.NODE_ENV === 'test') return;
  // Without a mail account nothing is sent, so nothing may be marked as sent
  if (!process.env.EMAIL_USER || !process.env.EMAIL_PASS) return;
  const Job = require('../models/Job');
  const User = require('../models/User');
  const now = Date.now();

  const staleJobs = await Job.find({
    status: { $in: ACTIVE_STATUSES },
    updatedAt: { $lt: new Date(now - STALE_DAYS * MS_PER_DAY) },
    $or: [{ reminderSentAt: null }, { $expr: { $lt: ['$reminderSentAt', '$updatedAt'] } }],
  }).select('userId company role dateApplied updatedAt').lean();

  if (staleJobs.length === 0) return;

  const byUser = staleJobs.reduce((acc, job) => {
    const uid = String(job.userId);
    if (!acc[uid]) acc[uid] = [];
    acc[uid].push(job);
    return acc;
  }, {});

  const users = await User.find({ _id: { $in: Object.keys(byUser) }, isEmailVerified: true })
    .select('email name')
    .lean();

  for (const user of users) {
    const jobs = byUser[String(user._id)];
    const named = jobs.slice(0, MAX_JOBS_PER_EMAIL);
    const sentAt = new Date();
    try {
      const slot = await claimReminderSlot(user._id, sentAt);
      if (!slot) continue;
      try {
        await sendReminderEmail(user, jobs, named);
      } catch (error) {
        await releaseReminderSlot(user._id, sentAt, slot.previous);
        throw error;
      }
      // Mark only the versions named in the email. timestamps: false, or marking
      // a job would count as updating it.
      await Job.updateMany(
        { $or: named.map((j) => ({ _id: j._id, updatedAt: j.updatedAt })) },
        { reminderSentAt: new Date() },
        { timestamps: false },
      );
    } catch (error) {
      logger.error({ err: error, userId: user._id }, 'Reminder failed');
    }
  }
};

module.exports = { runReminders };
