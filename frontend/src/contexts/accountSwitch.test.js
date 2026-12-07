import React from 'react';
import { render, screen, fireEvent, waitFor, act } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import axios from 'axios';
import { AuthProvider, useAuth } from './AuthContext';
import { DataProvider, useData } from './DataContext';

jest.mock('../utils/analytics', () => ({ identifyUser: () => {}, resetUser: () => {} }));

const alice = { _id: 'alice' };
const bob = { _id: 'bob' };

let auth;
let data;
function Screen() {
  auth = useAuth();
  data = useData();
  const { jobs, gmailEmail } = data;
  return (
    <>
      <ul>{jobs.map((j) => <li key={j._id}>{j.company}</li>)}</ul>
      <p>{gmailEmail}</p>
      <button onClick={auth.logout}>log out</button>
    </>
  );
}

const ok = (body) => Promise.resolve({ ok: true, status: 200, json: async () => body });
const never = () => new Promise(() => {});

beforeEach(() => {
  localStorage.clear();
  axios.defaults.adapter = async (config) => ({ data: { user: alice }, status: 200, statusText: 'OK', headers: {}, config });
  global.fetch = jest.fn((url) => (url.includes('/api/jobs')
    ? ok([{ _id: '1', company: 'Alice Corp' }])
    : ok({ connected: true, email: 'alice@gmail.com' })));
});

const renderApp = () => {
  // Same cache timings as App.js
  const client = new QueryClient({ defaultOptions: { queries: { staleTime: 30_000, gcTime: 5 * 60_000, retry: false } } });
  render(
    <QueryClientProvider client={client}>
      <AuthProvider><DataProvider><Screen /></DataProvider></AuthProvider>
    </QueryClientProvider>
  );
};

const logOutAlice = async () => {
  await screen.findByText('Alice Corp');
  await screen.findByText('alice@gmail.com');
  fireEvent.click(screen.getByText('log out'));
  await waitFor(() => expect(auth.user).toBeNull());
};

test('the next account in the same tab never sees the previous account data', async () => {
  renderApp();
  await logOutAlice();

  // Bob's own data has not arrived yet
  global.fetch = jest.fn(never);
  act(() => auth.updateUser(bob));

  expect(screen.queryByText('Alice Corp')).toBeNull();
  expect(screen.queryByText('alice@gmail.com')).toBeNull();
});

test('the next account gets its own data', async () => {
  renderApp();
  await logOutAlice();

  global.fetch = jest.fn((url) => (url.includes('/api/jobs')
    ? ok([{ _id: '2', company: 'Bob Inc' }])
    : ok({ connected: false })));
  act(() => auth.updateUser(bob));

  expect(await screen.findByText('Bob Inc')).toBeTruthy();
  expect(screen.queryByText('Alice Corp')).toBeNull();
});

test('an added job appears in the signed-in account list', async () => {
  renderApp();
  await screen.findByText('Alice Corp');

  act(() => data.addJob({ _id: '3', company: 'New Co' }));

  expect(await screen.findByText('New Co')).toBeTruthy();
});

test('logging out removes saved scan results but keeps a scan still in progress', async () => {
  localStorage.setItem('gmail_import_alice_apps_v1', '[{"company":"Private Co"}]');
  localStorage.setItem('gmail_import_alice_last_scan_at', '2026-01-01');
  localStorage.setItem('gmail_import_alice_pending_scan_id', 'scan-1');
  renderApp();
  await logOutAlice();

  expect(localStorage.getItem('gmail_import_alice_apps_v1')).toBeNull();
  expect(localStorage.getItem('gmail_import_alice_last_scan_at')).toBeNull();
  expect(localStorage.getItem('gmail_import_alice_pending_scan_id')).toBe('scan-1');
});
