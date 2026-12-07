import React from 'react';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import axios from 'axios';
import { AuthProvider } from '../contexts/AuthContext';
import Settings from './Settings';

const mockData = { gmailConnected: true, refreshGmailStatus: jest.fn(), refresh: jest.fn() };
jest.mock('../contexts/DataContext', () => ({ useData: () => mockData }));
jest.mock('../contexts/ThemeContext', () => ({
  useTheme: () => ({ mode: 'light', setMode: () => {}, accentId: 'blue', setAccent: () => {}, ACCENT_COLORS: [] }),
}));
jest.mock('./Navbar', () => ({ Navbar: () => null }));
jest.mock('../utils/analytics', () => ({ identifyUser: () => {}, resetUser: () => {} }));

const user = { _id: 'u1', name: 'Test User', email: 'a@b.com' };
let sent;

// Records what leaves the browser, whichever transport a component uses.
beforeEach(() => {
  sent = [];
  document.cookie = 'csrf=csrf-token-123';
  window.confirm = () => true;
  axios.defaults.adapter = async (cfg) => {
    sent.push({ method: cfg.method.toUpperCase(), url: cfg.url, csrf: cfg.headers['X-CSRF-Token'] });
    return { data: { user }, status: 200, statusText: 'OK', headers: {}, config: cfg };
  };
  global.fetch = jest.fn(async (url, opts = {}) => {
    sent.push({ method: opts.method || 'GET', url, csrf: opts.headers?.['X-CSRF-Token'] });
    return { ok: true, status: 200, json: async () => ({ user }), text: async () => '{}' };
  });
});

const renderTab = async (tab) => {
  localStorage.setItem('user', JSON.stringify(user));
  render(
    <MemoryRouter initialEntries={[`/settings?tab=${tab}`]}>
      <AuthProvider><Settings /></AuthProvider>
    </MemoryRouter>
  );
};

const expectCsrfOn = async (method, path) => {
  await waitFor(() => expect(sent.find((r) => r.method === method && r.url.endsWith(path))).toBeDefined());
  expect(sent.find((r) => r.method === method && r.url.endsWith(path)).csrf).toBe('csrf-token-123');
};

test.each([
  ['privacy', /^delete all$/i, 'DELETE', '/api/jobs/delete-all'],
  ['profile', /delete account/i, 'DELETE', '/api/auth/delete'],
  ['security', /^log out all$/i, 'POST', '/api/auth/logout-all'],
  ['integrations', /^disconnect$/i, 'DELETE', '/api/gmail/disconnect'],
])('%s tab: %s sends the CSRF header', async (tab, button, method, path) => {
  await renderTab(tab);
  fireEvent.click(await screen.findByRole('button', { name: button }));
  await expectCsrfOn(method, path);
});

test('saving the display name sends the CSRF header', async () => {
  await renderTab('profile');
  fireEvent.change(await screen.findByPlaceholderText('Your name'), { target: { value: 'New Name' } });
  fireEvent.click(screen.getByRole('button', { name: /^save$/i }));
  await expectCsrfOn('PUT', '/api/auth/me');
});

test('changing the password sends the CSRF header', async () => {
  await renderTab('security');
  fireEvent.change(await screen.findByPlaceholderText('At least 6 characters'), { target: { value: 'newpass123' } });
  fireEvent.change(screen.getByPlaceholderText('Repeat new password'), { target: { value: 'newpass123' } });
  fireEvent.click(screen.getByRole('button', { name: /save password/i }));
  await expectCsrfOn('PUT', '/api/auth/password');
});

test('delete all refreshes the cached job list', async () => {
  await renderTab('privacy');
  fireEvent.click(await screen.findByRole('button', { name: /^delete all$/i }));
  await waitFor(() => expect(mockData.refresh).toHaveBeenCalled());
});
