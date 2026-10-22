<p align="center">
  <img src="frontend/public/applycation-logo.svg" alt="Applycation" width="72" />
</p>

<h1 align="center">Applycation</h1>

<p align="center">
  <strong>Stop tracking job applications in spreadsheets.</strong><br />
  Connect Gmail once and every application email you've sent is turned into a tracked application: company, role, date and status, filled in for you.
</p>

<p align="center">
  <a href="https://www.applycation.net/"><strong>applycation.net</strong></a>
</p>

<p align="center">
  <img src="docs/screenshots/landing.jpg" alt="Applycation landing page" width="900" />
</p>

---

## What it does

Applying to internships and new-grad roles means hundreds of applications spread across dozens of portals. Most people end up with a spreadsheet they stop updating after week two. Applycation does the bookkeeping for you.

- **Gmail import.** Connect Gmail with read-only access and Applycation scans your inbox for application confirmations, assessments, interview invites and rejections. Each one becomes a tracked application with the company, role and date already filled in. You review what it found before anything is added.
- **One dashboard for every application.** See everything you've applied to as cards with live status, location, pay and notes. Search, filter by status, and bulk-select to clean up.
- **A real pipeline.** Track each application through `Applied → Online Assessment → Phone → Technical → Final → Accepted / Rejected`, plus Waitlisted and Withdrawn. Every status change is saved to a history, so you can see when each one moved.
- **Analytics that show where your funnel leaks.** A status-flow Sankey diagram, applications-over-time chart, a GitHub-style yearly heatmap, response rate, and application → interview → offer conversion.
- **Follow-up reminders.** If an application hasn't moved in 14 days you get an email nudging you to follow up.
- **Add from any job posting.** The companion Chrome extension opens the Add Job form pre-filled with the title, company and description of the page you're on.
- **Your data stays yours.** Export everything as CSV or JSON, delete all applications, or delete your account from Settings. Gmail access is read-only and can be revoked at any time.
- **Light and dark mode**, with a responsive layout that works on mobile.

## Screenshots

<table>
  <tr>
    <td width="50%"><img src="docs/screenshots/dashboard-light.jpg" alt="Dashboard in light mode" /></td>
    <td width="50%"><img src="docs/screenshots/dashboard-dark.jpg" alt="Dashboard in dark mode" /></td>
  </tr>
  <tr>
    <td align="center"><sub>Dashboard: every application with live status</sub></td>
    <td align="center"><sub>Same dashboard in dark mode</sub></td>
  </tr>
  <tr>
    <td width="50%"><img src="docs/screenshots/analytics.jpg" alt="Analytics with Sankey status flow and timeline" /></td>
    <td width="50%"><img src="docs/screenshots/heatmap-insights.jpg" alt="Application heatmap and conversion insights" /></td>
  </tr>
  <tr>
    <td align="center"><sub>Analytics: status flow and applications over time</sub></td>
    <td align="center"><sub>Yearly heatmap and conversion rates</sub></td>
  </tr>
  <tr>
    <td colspan="2"><img src="docs/screenshots/add-job.jpg" alt="Add job form" /></td>
  </tr>
  <tr>
    <td colspan="2" align="center"><sub>Add an application manually, or have the Chrome extension pre-fill it from a job posting</sub></td>
  </tr>
</table>

<sub>Screenshots use a demo account with made-up data.</sub>

## How Gmail import works

1. You sign in with Google and grant the `gmail.readonly` scope. Applycation never sends, deletes or modifies email.
2. A scan searches your mailbox by **subject line** for application-related messages (confirmations, assessments, interviews, offers, rejections) within a date range you choose (one year by default), and filters out common noise.
3. Each match is parsed into company, role, status and date, then shown to you for review. You choose what to add.
4. Emails you've already processed are remembered, so rescans only surface new activity. Only the parsed fields are stored, never the email body.
5. You can disconnect Gmail from the Import page or Settings at any time.

Scans run as background jobs on a BullMQ queue when Redis is configured, so a large mailbox doesn't block the request.

## Tech stack

| Layer | Tools |
| --- | --- |
| Frontend | React 19, React Router 6, Tailwind CSS, Radix UI, TanStack Query, Recharts, Lucide icons |
| Backend | Node.js 22, Express 5, MongoDB + Mongoose |
| Auth | Email/password with email verification, Google OAuth 2.0 (Passport), JWT in HttpOnly cookies |
| Integrations | Gmail API (read-only), Nodemailer for verification, reset and reminder emails |
| Background jobs | BullMQ + Redis for Gmail scans and daily reminders, with an in-process fallback when Redis isn't set |
| Security | CSRF double-submit tokens, Helmet, rate limiting on auth and write endpoints, request validation, Mongo query sanitization |
| Infra | Vercel (frontend), MongoDB Atlas, Docker, GitHub Actions CI |
| Testing | Jest, React Testing Library, `mongodb-memory-server` |

## Project structure

```
Applycation/
├── frontend/          React app (dashboard, analytics, Gmail import, settings)
│   └── src/
│       ├── components/    Pages and UI (Dashboard, Analytics, ImportGmail, SankeyChart, …)
│       ├── contexts/      Auth, data and theme providers
│       ├── hooks/         Job filtering and actions
│       └── lib/, utils/   Stats and analytics helpers
├── backend/           Express API
│   ├── routes/        auth and gmail routes (job routes live in app.js)
│   ├── models/        User, Job, GmailToken, ProcessedEmail
│   ├── schemas/       Request validation
│   ├── middleware/    auth, security, validation, error handling
│   ├── queues/        BullMQ queues (gmail-scan, reminders)
│   ├── workers/       Queue workers
│   ├── utils/         Email parsing, reminder service, tokens, logger
│   └── tests/         Jest test suites
├── extension/         "Add to Applycation" Chrome extension
└── docs/screenshots/  Images used in this README
```

## Running locally

### Prerequisites

- Node.js 22
- MongoDB, either local `mongod` or a free MongoDB Atlas cluster
- *Optional:* Redis, for background job queues
- *Optional:* a Google Cloud OAuth client, for Google sign-in and Gmail import

### 1. Backend

```bash
cd backend
npm install
cp env.example .env
```

Fill in `.env`. At minimum you need:

```bash
MONGO_URI=mongodb://127.0.0.1:27017/applycation   # or your Atlas connection string
JWT_SECRET=<random string>
SESSION_SECRET=<random string>
FRONTEND_URL=http://localhost:3000
```

For Google sign-in and Gmail import, also set `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`, `GOOGLE_AUTH_CALLBACK_URL` and `REDIRECT_URI`. See [AUTHENTICATION_SETUP.md](AUTHENTICATION_SETUP.md). For verification and reminder emails, set `EMAIL_USER` and `EMAIL_PASS` (a Gmail app password). Set `REDIS_URL` to run scans and reminders on BullMQ.

```bash
npm run dev        # API on http://localhost:3001
```

### 2. Frontend

```bash
cd frontend
npm install
npm start          # app on http://localhost:3000
```

### 3. Chrome extension (optional)

Open `chrome://extensions`, enable **Developer mode**, click **Load unpacked** and select the `extension/` folder. See [extension/README.md](extension/README.md).

### Docker

```bash
docker compose up --build
```

## Tests

```bash
cd backend && npm test      # API, auth, Gmail parsing, reminders
cd frontend && npm test     # hooks, contexts, stats utils, accessibility
```

CI runs the backend tests and a frontend build on every push and pull request.

## Deployment

See [DEPLOYMENT.md](DEPLOYMENT.md) for production configuration.

## Privacy and security

- [Privacy Policy](PRIVACY.md)
- [Terms of Service](TERMS.md)
- [Security Policy](SECURITY.md)
