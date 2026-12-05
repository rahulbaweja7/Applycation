const request = require('supertest');
const jwt = require('jsonwebtoken');

jest.mock('bullmq', () => ({
  Worker: jest.fn().mockImplementation(() => ({ on: jest.fn() })),
}));
jest.mock('../queues/connection', () => ({ set: jest.fn() }));
jest.mock('../gmailAuth', () => ({
  generateAuthUrl: jest.fn(),
  getTokensFromCode: jest.fn(),
  createGmailService: jest.fn(),
  parseJobApplicationFromEmail: jest.fn(),
}));

const { Worker } = require('bullmq');
const { createGmailService, parseJobApplicationFromEmail } = require('../gmailAuth');
const GmailToken = require('../models/GmailToken');
const User = require('../models/User');
const { startGmailScanWorker } = require('../workers/gmailScanWorker');
const app = require('../app');

describe('durable Gmail scan results', () => {
  let processScan;
  let user;
  let authToken;
  const application = { emailId: 'message-1', company: 'Acme', position: 'Engineer' };

  beforeEach(async () => {
    jest.clearAllMocks();
    user = await User.create({ name: 'Scanner', email: 'scanner@example.com', password: 'password123', isEmailVerified: true });
    authToken = jwt.sign({ id: user._id }, process.env.JWT_SECRET);
    await GmailToken.create({
      userId: String(user._id),
      access_token: 'access', refresh_token: 'refresh',
      scope: 'gmail.readonly', token_type: 'Bearer', expiry_date: Date.now() + 3600000,
      historyId: 'old-history',
    });
    createGmailService.mockReturnValue({
      fetchNewJobApplicationEmails: jest.fn().mockResolvedValue({
        emails: [{ id: 'message-1', internalDate: '1000' }], historyId: 'new-history',
      }),
    });
    parseJobApplicationFromEmail.mockReturnValue(application);
    const previousEnv = process.env.NODE_ENV;
    process.env.NODE_ENV = 'development';
    try {
      startGmailScanWorker();
    } finally {
      process.env.NODE_ENV = previousEnv;
    }
    processScan = Worker.mock.calls[0][1];
  });

  afterEach(() => jest.restoreAllMocks());

  const runScan = () => processScan({ id: 'scan-1', data: { userId: String(user._id), limit: 500 } });

  it('atomically saves results and the cursor after parsing', async () => {
    const update = jest.spyOn(GmailToken, 'findOneAndUpdate');
    await expect(runScan()).resolves.toEqual({ count: 1 });
    expect(update).toHaveBeenCalledWith({ userId: String(user._id) }, expect.objectContaining({
      historyId: 'new-history', lastScanResult: { scanId: 'scan-1', applications: [application] },
    }));
    const saved = await GmailToken.findOne({ userId: String(user._id) });
    expect(saved.historyId).toBe('new-history');
    expect(saved.lastScanResult.applications).toEqual([application]);
  });

  it('leaves the cursor unchanged when parsing fails', async () => {
    parseJobApplicationFromEmail.mockImplementation(() => { throw new Error('Parser failed'); });
    await expect(runScan()).rejects.toThrow('Parser failed');
    const saved = await GmailToken.findOne({ userId: String(user._id) });
    expect(saved.historyId).toBe('old-history');
    expect(saved.lastScanResult).toBeUndefined();
  });

  it('leaves the cursor unchanged when result persistence fails', async () => {
    jest.spyOn(GmailToken, 'findOneAndUpdate').mockRejectedValueOnce(new Error('Database unavailable'));
    await expect(runScan()).rejects.toThrow('Database unavailable');
    const saved = await GmailToken.findOne({ userId: String(user._id) });
    expect(saved.historyId).toBe('old-history');
    expect(saved.lastScanResult).toBeUndefined();
  });

  it('recovers completed results without Redis or the BullMQ job', async () => {
    await runScan();
    const response = await request(app).get('/api/gmail/scan/scan-1').set('Authorization', `Bearer ${authToken}`);
    expect(response.status).toBe(200);
    expect(response.body).toEqual({ scanId: 'scan-1', state: 'completed', applications: [application], count: 1 });
  });

  it('does not expose another user\'s persisted results', async () => {
    await runScan();
    const otherUser = await User.create({ name: 'Other', email: 'other@example.com', password: 'password123', isEmailVerified: true });
    const otherToken = jwt.sign({ id: otherUser._id }, process.env.JWT_SECRET);
    const response = await request(app).get('/api/gmail/scan/scan-1').set('Authorization', `Bearer ${otherToken}`);
    expect(response.status).toBe(404);
    expect(response.body.applications).toBeUndefined();
  });
});
