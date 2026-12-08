const request = require('supertest');
const jwt = require('jsonwebtoken');
const app = require('../app');
const User = require('../models/User');
const Job = require('../models/Job');

const send = (method, path, token) => request(app)[method](path)
  .set('Authorization', `Bearer ${token}`)
  .set('Cookie', 'csrf=t').set('X-CSRF-Token', 't');

let token;
beforeEach(async () => {
  const user = await User.create({ name: 'U', email: 'd@example.com', password: 'password123' });
  token = jwt.sign({ id: user._id }, process.env.JWT_SECRET);
});

it('create with a null date stores no date', async () => {
  await send('post', '/api/jobs', token).send({ company: 'A', role: 'R', dateApplied: null }).expect(201);
  expect((await Job.findOne().lean()).dateApplied).toBeUndefined();
});

it('update with a null date keeps the stored date', async () => {
  const created = await send('post', '/api/jobs', token).send({ company: 'A', role: 'R', dateApplied: '2026-03-04' });
  await send('put', `/api/jobs/${created.body._id}`, token).send({ dateApplied: null, notes: 'x' }).expect(200);
  const job = await Job.findById(created.body._id).lean();
  expect(job.dateApplied.toISOString()).toBe('2026-03-04T00:00:00.000Z');
  expect(job.notes).toBe('x');
});

it('bulk import with a null date does not store 1970', async () => {
  await send('post', '/api/jobs/bulk', token).send({ jobs: [{ company: 'B', role: 'R', dateApplied: null }] }).expect(200);
  expect((await Job.findOne().lean()).dateApplied.getUTCFullYear()).toBeGreaterThan(2000);
});
