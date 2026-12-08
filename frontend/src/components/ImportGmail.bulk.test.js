import React from 'react';
import { render, screen, fireEvent, waitFor, act } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import axios from 'axios';
import ImportGmail from './ImportGmail';

jest.mock('../contexts/AuthContext', () => ({ useAuth: () => ({ user: { _id: 'u1' } }) }));
jest.mock('./Navbar', () => ({ Navbar: () => null }));
jest.mock('../utils/analytics', () => ({ trackEvent: () => {} }));

const SERVER_LIMIT = 200;
let batches;
let failFromBatch;
let gate; // when set, bulk responses wait for it

const seed = (apps) => localStorage.setItem('gmail_import_u1_apps_v1', JSON.stringify(apps));
const saved = () => JSON.parse(localStorage.getItem('gmail_import_u1_apps_v1'));
const makeApps = (count, company = 'Co') => Array.from({ length: count }, (_, i) => ({
  company: `${company} ${i}`, position: 'Engineer', status: 'Applied', emailId: `${company}-${i}`,
}));

beforeEach(() => {
  localStorage.clear();
  batches = [];
  failFromBatch = Infinity;
  gate = null;
  localStorage.setItem('user', JSON.stringify({ _id: 'u1' }));
  axios.defaults.adapter = async (config) => {
    const reply = (data) => ({ data, status: 200, statusText: 'OK', headers: {}, config });
    if (config.url.endsWith('/api/jobs/bulk')) {
      const { jobs } = JSON.parse(config.data);
      batches.push(jobs.length);
      if (gate) await gate;
      if (jobs.length > SERVER_LIMIT || batches.length >= failFromBatch) throw new Error('rejected');
      return reply({ created: jobs.length, updated: 0, skipped: 0 });
    }
    return reply(config.url.endsWith('/api/jobs') ? [] : { connected: true });
  };
});

const addAll = async () => {
  render(<MemoryRouter><ImportGmail /></MemoryRouter>);
  fireEvent.click(await screen.findByRole('button', { name: /add all/i }));
};

test('imports a large scan in batches the server accepts', async () => {
  seed(makeApps(450));
  await addAll();
  await waitFor(() => expect(saved()).toEqual([]));
  expect(batches).toEqual([200, 200, 50]);
});

test('keeps only the unsaved jobs when a later batch fails', async () => {
  seed(makeApps(450));
  failFromBatch = 2;
  await addAll();
  await waitFor(() => expect(saved()).toHaveLength(250));
  expect(saved()[0].company).toBe('Co 200');
});

test('keeps jobs hidden by the search filter', async () => {
  seed([...makeApps(2, 'Acme'), ...makeApps(3, 'Other')]);
  render(<MemoryRouter><ImportGmail /></MemoryRouter>);
  fireEvent.change(await screen.findByPlaceholderText(/search detected/i), { target: { value: 'Acme' } });
  fireEvent.click(screen.getByRole('button', { name: 'Add All (2)' }));
  await waitFor(() => expect(saved()).toHaveLength(3));
  expect(batches).toEqual([2]);
});

/** Starts a 450-job import and holds the first batch's response. */
const startHeldImport = async () => {
  seed(makeApps(450));
  let release;
  gate = new Promise((resolve) => { release = resolve; });
  const view = render(<MemoryRouter><ImportGmail /></MemoryRouter>);
  fireEvent.click(await screen.findByRole('button', { name: /add all/i }));
  await waitFor(() => expect(batches).toEqual([200]));
  const finish = () => act(async () => { release(); await new Promise((r) => setTimeout(r, 20)); });
  return { view, finish };
};

test('stops and writes nothing back when the user logs out mid-import', async () => {
  const { view, finish } = await startHeldImport();
  localStorage.removeItem('user');
  localStorage.removeItem('gmail_import_u1_apps_v1');
  view.unmount();
  await finish();
  expect(batches).toEqual([200]);
  expect(localStorage.getItem('gmail_import_u1_apps_v1')).toBeNull();
});

test('stops when another account signs in from a different tab', async () => {
  const { finish } = await startHeldImport();
  localStorage.setItem('user', JSON.stringify({ _id: 'someone-else' }));
  await finish();
  expect(batches).toEqual([200]);
});

test('leaving the page keeps the unsent jobs for later', async () => {
  const { view, finish } = await startHeldImport();
  view.unmount();
  await finish();
  expect(batches).toEqual([200]);
  expect(saved()).toHaveLength(250);
});

test('edit, scan and disconnect are locked while importing', async () => {
  const { finish } = await startHeldImport();
  expect(screen.getAllByRole('button', { name: /^edit$/i })[0].disabled).toBe(true);
  expect(screen.getByRole('button', { name: /scan emails/i }).disabled).toBe(true);
  expect(screen.getByRole('button', { name: /^disconnect$/i }).disabled).toBe(true);
  gate = null;
  await finish();
});

test('cannot import while a scan is still running', async () => {
  seed(makeApps(2));
  localStorage.setItem('gmail_import_u1_pending_scan_id', 'scan-1');
  render(<MemoryRouter><ImportGmail /></MemoryRouter>);
  expect((await screen.findByRole('button', { name: /add all/i })).disabled).toBe(true);
});

test('still imports when the browser could not store the signed-in user', async () => {
  localStorage.removeItem('user');
  seed(makeApps(250));
  await addAll();
  await waitFor(() => expect(batches).toEqual([200, 50]));
});

test('a reopened page waits for the batch in flight, then offers only what is left', async () => {
  const { view, finish } = await startHeldImport();
  view.unmount();
  render(<MemoryRouter><ImportGmail /></MemoryRouter>);
  expect((await screen.findByRole('button', { name: /adding/i })).disabled).toBe(true);

  gate = null;
  await finish();
  fireEvent.click(await screen.findByRole('button', { name: 'Add All (250)' }));

  await waitFor(() => expect(saved()).toEqual([]));
  expect(batches).toEqual([200, 200, 50]);
});
