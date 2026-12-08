import React from 'react';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import axios from 'axios';
import ImportGmail from './ImportGmail';

jest.mock('../contexts/AuthContext', () => ({ useAuth: () => ({ user: { _id: 'u1' } }) }));
jest.mock('./Navbar', () => ({ Navbar: () => null }));
jest.mock('../utils/analytics', () => ({ trackEvent: () => {} }));

const SERVER_LIMIT = 200;
let batches;
let failFromBatch;

const seed = (apps) => localStorage.setItem('gmail_import_u1_apps_v1', JSON.stringify(apps));
const saved = () => JSON.parse(localStorage.getItem('gmail_import_u1_apps_v1'));
const makeApps = (count, company = 'Co') => Array.from({ length: count }, (_, i) => ({
  company: `${company} ${i}`, position: 'Engineer', status: 'Applied', emailId: `${company}-${i}`,
}));

beforeEach(() => {
  localStorage.clear();
  batches = [];
  failFromBatch = Infinity;
  axios.defaults.adapter = async (config) => {
    const reply = (data) => ({ data, status: 200, statusText: 'OK', headers: {}, config });
    if (config.url.endsWith('/api/jobs/bulk')) {
      const { jobs } = JSON.parse(config.data);
      batches.push(jobs.length);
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
