const nodemailer = require('nodemailer');
const he = require('he');
const logger = require('./logger').child({ module: 'reminderService' });
const { unsubscribeUrl } = require('../services/unsubscribeService');

const STALE_DAYS = 14;
const MIN_DAYS_BETWEEN_EMAILS = 7;
const ACTIVE_STATUSES = ['Applied', 'Online Assessment', 'Phone Interview', 'Technical Interview', 'Final Interview'];
const MS_PER_DAY = 86400000;

const createTransporter = () => nodemailer.createTransport({
  service: 'gmail',
  auth: { user: process.env.EMAIL_USER, pass: process.env.EMAIL_PASS },
});

const appliedOn = (job) => (job.dateApplied ? ` (Applied ${new Date(job.dateApplied).toLocaleDateString()})` : '');

const sendReminderEmail = async (user, staleJobs) => {
  const unsubscribe = unsubscribeUrl(String(user._id));
  const transporter = createTransporter();
  const jobList = staleJobs
    .slice(0, 5)
    .map(j => `<li><strong>${he.escape(j.company)}</strong> — ${he.escape(j.role)}${appliedOn(j)}</li>`)
    .join('');
  const more = staleJobs.length > 5 ? `<p>…and ${staleJobs.length - 5} more.</p>` : '';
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
 * Emails each user about applications that have gone quiet. Each job is
 * mentioned once until it changes, and each user hears from us at most once a
 * week. A user is only marked after a successful send, so a rerun retries
 * exactly the ones that failed.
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
  }).select('userId company role dateApplied').lean();

  if (staleJobs.length === 0) return;

  const byUser = staleJobs.reduce((acc, job) => {
    const uid = String(job.userId);
    if (!acc[uid]) acc[uid] = [];
    acc[uid].push(job);
    return acc;
  }, {});

  const users = await User.find({
    _id: { $in: Object.keys(byUser) },
    isEmailVerified: true,
    emailRemindersEnabled: { $ne: false },
    $or: [
      { lastReminderSentAt: null },
      { lastReminderSentAt: { $lt: new Date(now - MIN_DAYS_BETWEEN_EMAILS * MS_PER_DAY) } },
    ],
  }).select('email name').lean();

  for (const user of users) {
    const jobs = byUser[String(user._id)];
    try {
      await sendReminderEmail(user, jobs);
      const sentAt = new Date();
      // timestamps: false, or marking a job would count as updating it
      await Job.updateMany({ _id: { $in: jobs.map((j) => j._id) } }, { reminderSentAt: sentAt }, { timestamps: false });
      await User.updateOne({ _id: user._id }, { lastReminderSentAt: sentAt });
    } catch (error) {
      logger.error({ err: error, userId: user._id }, 'Failed to send reminder');
    }
  }
};

module.exports = { runReminders };
