import React, { useMemo, useRef, useState, useEffect } from 'react';
import { Navbar } from './Navbar';
import { useSearchParams } from 'react-router-dom';
import { useAuth } from '../contexts/AuthContext';
import { useData } from '../contexts/DataContext';
import config from '../config/config';
import axios from 'axios';
import { User, Shield, Plug, Database, FileDown, Trash2, Palette, Mail, CheckCircle2, XCircle, AlertCircle, Sun, Moon, Check } from 'lucide-react';
import { useTheme } from '../contexts/ThemeContext';
import { toast } from 'sonner';

export default function Settings() {
  const { user, updateUser, logout } = useAuth();
  const { gmailConnected, gmailNeedsReconnect, gmailEmail, gmailLastSyncAt, refreshGmailStatus, refresh } = useData();
  const { mode, setMode, accentId, setAccent, ACCENT_COLORS } = useTheme();
  const [params, setParams] = useSearchParams();
  const active = params.get('tab') || 'profile';
  const setActive = (tab) => setParams((p) => { p.set('tab', tab); return p; });

  // Handle Gmail OAuth redirect params
  useEffect(() => {
    if (params.get('gmail_connected') === 'true') {
      toast.success('Gmail connected successfully');
      setParams((p) => { p.delete('gmail_connected'); return p; });
    } else if (params.get('gmail_error') === 'true') {
      toast.error('Failed to connect Gmail — please try again');
      setParams((p) => { p.delete('gmail_error'); return p; });
    }
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const nameInitial = useMemo(() => {
    if (!user?.name) return 'U';
    const cleanName = user.name.trim();
    if (!cleanName) return 'U';
    if (cleanName.toLowerCase().includes('avatar') || cleanName.toLowerCase().includes('avata')) return 'U';
    return (cleanName[0] || 'U').toUpperCase();
  }, [user]);
  const [displayName, setDisplayName] = useState(user?.name || '');
  const [isSavingName, setIsSavingName] = useState(false);
  const [avatarPreview, setAvatarPreview] = useState('');
  const fileInputRef = useRef(null);

  const saveDisplayName = async () => {
    const trimmed = displayName.trim();
    if (!trimmed) {
      toast.error('Name cannot be empty');
      return;
    }
    if (trimmed === user?.name) return;
    setIsSavingName(true);
    try {
      await axios.put(`${config.API_BASE_URL}/api/auth/me`, { name: trimmed });
      updateUser({ name: trimmed });
      toast.success('Name updated');
    } catch (_) {
      toast.error('Failed to save name — try again');
    } finally {
      setIsSavingName(false);
    }
  };

  useEffect(() => {
    if (user?.picture && (
      user.picture.toLowerCase().includes('avatar') ||
      user.picture.toLowerCase().includes('avata') ||
      (!user.picture.startsWith('data:image') && !user.picture.startsWith('https://'))
    )) {
      updateUser({ picture: '' });
      setAvatarPreview('');
      
      // Also update on server
      axios.put(`${config.API_BASE_URL}/api/auth/me`, { picture: '' }).catch(() => {});
    } else if (user?.picture && (
      user.picture.startsWith('data:image') || 
      user.picture.startsWith('https://')
    )) {
      setAvatarPreview(user.picture);
    } else {
      setAvatarPreview('');
    }
  }, [user?.picture, updateUser]);
  
  // Helpers to persist avatar across refresh by storing a compact data URL
  const readFileAsDataURL = (file) => new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result);
    reader.onerror = reject;
    reader.readAsDataURL(file);
  });

  const downscaleDataUrl = (dataUrl, maxSize = 160) => new Promise((resolve) => {
    const img = new Image();
    img.onload = () => {
      const scale = Math.min(1, maxSize / Math.max(img.width, img.height));
      const w = Math.max(1, Math.round(img.width * scale));
      const h = Math.max(1, Math.round(img.height * scale));
      const canvas = document.createElement('canvas');
      canvas.width = w; canvas.height = h;
      const ctx = canvas.getContext('2d');
      ctx.drawImage(img, 0, 0, w, h);
      resolve(canvas.toDataURL('image/png'));
    };
    img.onerror = () => resolve(dataUrl);
    img.src = dataUrl;
  });

  const tabs = [
    { id: 'profile', label: 'Profile', icon: User },
    { id: 'security', label: 'Security', icon: Shield },
    { id: 'integrations', label: 'Integrations', icon: Plug },
    { id: 'privacy', label: 'Data & privacy', icon: Database },
    { id: 'appearance', label: 'Appearance', icon: Palette },
  ];

  return (
    <div className="min-h-screen bg-background">
      <Navbar />
      <div className="h-16" />
      <div className="mx-auto w-full max-w-6xl px-4 sm:px-6 lg:px-8 py-6">
        <div className="mb-5">
          <h1 className="text-2xl md:text-3xl font-bold tracking-tight">Account settings</h1>
          <p className="text-sm text-muted-foreground mt-1">Manage your profile, security, and data preferences.</p>
        </div>

        {/* Layout with sidebar nav */}
        <div className="grid md:grid-cols-[220px_1fr] gap-6">
          <aside className="rounded-md border border-input bg-background p-2 h-max">
            <nav className="grid gap-1">
              {tabs.map((t) => {
                const Icon = t.icon;
                const isActive = active === t.id;
                return (
                  <button
                    key={t.id}
                    onClick={() => setActive(t.id)}
                    aria-current={isActive ? 'page' : undefined}
                    className={
                      'flex items-center gap-2 rounded-md px-3 py-2 text-sm transition-colors ' +
                      (isActive
                        ? 'bg-muted/60 text-foreground border border-input'
                        : 'text-muted-foreground hover:text-foreground hover:bg-muted/40')
                    }
                  >
                    <Icon className="h-4 w-4" />
                    <span>{t.label}</span>
                  </button>
                );
              })}
            </nav>
          </aside>

          <main className="py-0">
          {active === 'profile' && (
            <div className="space-y-6">
              {/* Profile card with avatar + name side-by-side for a distinct layout */}
              <section className="rounded-md border border-input bg-background p-4 md:p-6">
                <h2 className="text-base font-semibold mb-4">Profile</h2>
                <div className="flex flex-col sm:flex-row sm:items-center gap-4">
                  <button
                    onClick={() => fileInputRef.current?.click()}
                    className="relative h-16 w-16 shrink-0 rounded-full ring-4 ring-muted/60 border border-input overflow-hidden group"
                    title="Change avatar"
                  >
                    {avatarPreview && (avatarPreview.startsWith('data:image') || avatarPreview.startsWith('https://')) ? (
                      <img src={avatarPreview} alt="avatar" className="h-full w-full object-cover" />
                    ) : (
                      <div className="h-full w-full bg-gradient-to-br from-blue-500 to-purple-600 flex items-center justify-center">
                        <span className="text-lg font-semibold text-white select-none">
                          {nameInitial && nameInitial.length === 1 ? nameInitial : 'U'}
                        </span>
                      </div>
                    )}
                    <span className="absolute inset-0 bg-black/0 group-hover:bg-black/10 transition-colors" />
                    <input
                      ref={fileInputRef}
                      type="file"
                      accept="image/*"
                      className="hidden"
                      onChange={async (e) => {
                        const file = e.target.files?.[0];
                        if (!file) return;
                        try {
                          const dataUrl = await readFileAsDataURL(file);
                          const small = await downscaleDataUrl(dataUrl, 160);
                          setAvatarPreview(small);
                          updateUser({ picture: small });
                          await axios.put(`${config.API_BASE_URL}/api/auth/me`, { picture: small }).catch(() => {});
                        } catch (_) { /* noop */ }
                      }}
                    />
                  </button>
                  <div className="flex-1">
                    <label className="text-xs uppercase text-muted-foreground">Display name</label>
                    <div className="mt-1 flex items-center gap-3">
                      <input
                        value={displayName}
                        onChange={(e) => setDisplayName(e.target.value)}
                        className="flex-1 h-10 rounded-md border border-input bg-background px-3 text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                        placeholder="Your name"
                      />
                      <button
                        type="button"
                        className="h-10 rounded-md px-4 text-sm bg-black text-white dark:bg-white dark:text-black disabled:opacity-60"
                        disabled={isSavingName || displayName.trim() === (user?.name || '')}
                        onClick={saveDisplayName}
                      >
                        {isSavingName ? 'Saving…' : 'Save'}
                      </button>
                    </div>
                    <p className="text-xs text-muted-foreground mt-2">Use up to 32 characters.</p>

                    <div className="mt-5">
                      <label className="text-xs uppercase text-muted-foreground">Connected email</label>
                      <div className="mt-1 flex items-center gap-3">
                        <input
                          value={user?.email || ''}
                          readOnly
                          className="flex-1 h-10 rounded-md border border-input bg-muted/40 px-3 text-sm text-muted-foreground"
                        />
                        {user?.isEmailVerified ? (
                          <span className="text-xs text-green-600">Verified</span>
                        ) : (
                          <span className="text-xs text-yellow-600">Unverified</span>
                        )}
                      </div>
                      <p className="text-xs text-muted-foreground mt-2">This is the email linked to your account.</p>
                    </div>
                  </div>
                </div>
                <div className="mt-6 flex justify-end gap-2">
                  <button
                    type="button"
                    className="h-10 rounded-md px-4 text-sm border border-input text-red-600 hover:bg-red-50 dark:hover:bg-red-900/10 inline-flex items-center gap-2"
                    onClick={async () => {
                      if (!window.confirm('This will permanently delete your account and all data. Continue?')) return;
                      try {
                        await axios.delete(`${config.API_BASE_URL}/api/auth/delete`);
                        localStorage.removeItem('user');
                        try { await logout(); } catch (_) {}
                        window.location.href = '/';
                      } catch (_) { /* noop */ }
                    }}
                  >
                    <Trash2 className="h-4 w-4" /> Delete Account
                  </button>
                  <button
                    type="button"
                    onClick={async () => {
                      await logout();
                      window.location.href = '/';
                    }}
                    className="h-10 rounded-md px-4 text-sm border border-input text-red-600 hover:bg-red-50 dark:hover:bg-red-900/10"
                  >
                    Log out
                  </button>
                </div>
              </section>
            </div>
          )}

          {active === 'security' && (
            <section className="grid gap-4">
              {/* Session info */}
              <div className="rounded-md border border-input bg-background divide-y divide-border">
                <div className="px-6 py-4">
                  <h2 className="text-base font-semibold">Session</h2>
                </div>
                <div className="flex items-center justify-between px-6 py-4">
                  <div>
                    <p className="text-sm font-medium text-foreground">Last login</p>
                    <p className="text-xs text-muted-foreground mt-0.5">
                      {user?.lastLoginAt
                        ? new Date(user.lastLoginAt).toLocaleString('en-US', { month: 'short', day: 'numeric', year: 'numeric', hour: 'numeric', minute: '2-digit' })
                        : 'Not recorded yet — will appear after next login'}
                    </p>
                  </div>
                </div>
                <div className="flex items-center justify-between px-6 py-4">
                  <div>
                    <p className="text-sm font-medium text-foreground">Member since</p>
                    <p className="text-xs text-muted-foreground mt-0.5">
                      {user?.createdAt
                        ? new Date(user.createdAt).toLocaleDateString('en-US', { month: 'long', day: 'numeric', year: 'numeric' })
                        : '—'}
                    </p>
                  </div>
                </div>
                <div className="flex items-center justify-between px-6 py-4">
                  <div>
                    <p className="text-sm font-medium text-foreground">Sign-in method</p>
                    <p className="text-xs text-muted-foreground mt-0.5">
                      {user?.googleId ? 'Google OAuth' : 'Email & password'}
                    </p>
                  </div>
                </div>
                <div className="flex items-center justify-between px-6 py-4">
                  <div>
                    <p className="text-sm font-medium text-foreground">Log out all sessions</p>
                    <p className="text-xs text-muted-foreground mt-0.5">Invalidates all devices including this one. You'll need to sign in again.</p>
                  </div>
                  <button
                    type="button"
                    className="inline-flex items-center gap-2 h-8 rounded-md border border-destructive/40 text-destructive px-3 text-xs font-medium hover:bg-destructive/5 transition-colors shrink-0"
                    onClick={async () => {
                      if (!window.confirm('Log out of all devices? You will need to sign in again.')) return;
                      try {
                        await axios.post(`${config.API_BASE_URL}/api/auth/logout-all`);
                        await logout();
                        window.location.href = '/login';
                      } catch (_) {
                        toast.error('Failed — try again');
                      }
                    }}
                  >
                    Log out all
                  </button>
                </div>
              </div>

              {/* Password */}
              {!user?.googleId && (
                <div className="rounded-md border border-input bg-background p-6">
                  <h2 className="text-base font-semibold mb-4">Password</h2>
                  <PasswordSection />
                </div>
              )}
              {user?.googleId && (
                <div className="rounded-md border border-input bg-background px-6 py-4">
                  <p className="text-sm text-muted-foreground">Your account uses Google OAuth — no password is set.</p>
                </div>
              )}
            </section>
          )}

          {active === 'integrations' && (
            <section className="rounded-md border border-input bg-background p-6 space-y-1">
              <h2 className="text-base font-semibold mb-4">Connected accounts</h2>
              <div className="flex items-center justify-between gap-4 py-4 border-t border-border">
                <div className="flex items-center gap-3">
                  <div className="h-9 w-9 rounded-lg bg-muted flex items-center justify-center shrink-0">
                    <Mail className="h-4 w-4 text-muted-foreground" />
                  </div>
                  <div>
                    <p className="text-sm font-medium text-foreground">Gmail</p>
                    {gmailConnected && gmailEmail && (
                      <p className="text-xs text-muted-foreground">{gmailEmail}</p>
                    )}
                    {gmailConnected && gmailLastSyncAt && (
                      <p className="text-xs text-muted-foreground">
                        Last scan {new Date(gmailLastSyncAt).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' })}
                      </p>
                    )}
                    {!gmailConnected && (
                      <p className="text-xs text-muted-foreground">Not connected</p>
                    )}
                  </div>
                </div>
                <div className="flex items-center gap-3 shrink-0">
                  {gmailNeedsReconnect ? (
                    <span className="flex items-center gap-1.5 text-xs text-amber-600 dark:text-amber-400 font-medium">
                      <AlertCircle className="h-3.5 w-3.5" /> Reconnect required
                    </span>
                  ) : gmailConnected ? (
                    <span className="flex items-center gap-1.5 text-xs text-emerald-600 dark:text-emerald-400 font-medium">
                      <CheckCircle2 className="h-3.5 w-3.5" /> Connected
                    </span>
                  ) : (
                    <span className="flex items-center gap-1.5 text-xs text-muted-foreground font-medium">
                      <XCircle className="h-3.5 w-3.5" /> Not connected
                    </span>
                  )}
                  {gmailConnected ? (
                    <button
                      onClick={async () => {
                        try {
                          await axios.delete(`${config.API_BASE_URL}/api/gmail/disconnect`);
                          refreshGmailStatus();
                          toast.success('Gmail disconnected');
                        } catch (_) {
                          toast.error('Failed to disconnect');
                        }
                      }}
                      className="text-xs text-muted-foreground hover:text-destructive transition-colors"
                    >
                      Disconnect
                    </button>
                  ) : (
                    <button
                      onClick={() => { window.location.href = `${config.API_BASE_URL}/api/gmail/auth`; }}
                      className="text-xs font-medium text-foreground underline underline-offset-2 hover:opacity-70 transition-opacity"
                    >
                      {gmailNeedsReconnect ? 'Reconnect' : 'Connect'}
                    </button>
                  )}
                </div>
              </div>
            </section>
          )}

          {active === 'privacy' && (
            <section className="grid gap-4">
              {/* Your data */}
              <div className="rounded-md border border-input bg-background divide-y divide-border">
                <div className="p-6">
                  <h2 className="text-base font-semibold">Your data</h2>
                  <p className="text-sm text-muted-foreground mt-1">We store your name, email, job applications, and Gmail connection token. Nothing is sold or shared with third parties.</p>
                </div>

                {/* Export */}
                <div className="flex items-center justify-between gap-4 px-6 py-4">
                  <div>
                    <p className="text-sm font-medium text-foreground">Export applications</p>
                    <p className="text-xs text-muted-foreground mt-0.5">Download all your tracked jobs as JSON.</p>
                  </div>
                  <button
                    type="button"
                    className="inline-flex items-center gap-2 h-8 rounded-md border border-input bg-background px-3 text-xs font-medium hover:bg-muted transition-colors shrink-0"
                    onClick={async () => {
                      try {
                        const res = await fetch(`${config.API_BASE_URL}/api/auth/export`, { credentials: 'include' });
                        if (!res.ok) throw new Error('Export failed');
                        const text = await res.text();
                        const blob = new Blob([text], { type: 'application/json' });
                        const href = window.URL.createObjectURL(blob);
                        const a = document.createElement('a');
                        a.href = href;
                        a.download = 'applycation-export.json';
                        document.body.appendChild(a);
                        a.click();
                        a.remove();
                        window.URL.revokeObjectURL(href);
                        toast.success('Export downloaded');
                      } catch (_) {
                        toast.error('Export failed — try again');
                      }
                    }}
                  >
                    <FileDown className="h-3.5 w-3.5" />
                    Export JSON
                  </button>
                </div>

                {/* Delete all jobs */}
                <div className="flex items-center justify-between gap-4 px-6 py-4">
                  <div>
                    <p className="text-sm font-medium text-foreground">Delete all applications</p>
                    <p className="text-xs text-muted-foreground mt-0.5">Permanently remove all tracked jobs. Your account stays active.</p>
                  </div>
                  <button
                    type="button"
                    className="inline-flex items-center gap-2 h-8 rounded-md border border-destructive/40 text-destructive px-3 text-xs font-medium hover:bg-destructive/5 transition-colors shrink-0"
                    onClick={async () => {
                      if (!window.confirm('Delete all applications? This cannot be undone.')) return;
                      try {
                        await axios.delete(`${config.API_BASE_URL}/api/jobs/delete-all`, { data: { confirm: 'delete-all' } });
                        refresh();
                        toast.success('All applications deleted');
                      } catch (_) {
                        toast.error('Failed to delete — try again');
                      }
                    }}
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                    Delete all
                  </button>
                </div>
              </div>

              {/* Legal links */}
              <div className="rounded-md border border-input bg-background divide-y divide-border">
                <a href="/privacy" className="flex items-center justify-between px-6 py-4 hover:bg-muted/40 transition-colors group">
                  <div>
                    <p className="text-sm font-medium text-foreground">Privacy Policy</p>
                    <p className="text-xs text-muted-foreground mt-0.5">How we collect, use, and protect your information.</p>
                  </div>
                  <span className="text-muted-foreground group-hover:text-foreground transition-colors text-sm">→</span>
                </a>
                <a href="/terms" className="flex items-center justify-between px-6 py-4 hover:bg-muted/40 transition-colors group">
                  <div>
                    <p className="text-sm font-medium text-foreground">Terms of Service</p>
                    <p className="text-xs text-muted-foreground mt-0.5">Your rights and responsibilities when using Applycation.</p>
                  </div>
                  <span className="text-muted-foreground group-hover:text-foreground transition-colors text-sm">→</span>
                </a>
              </div>
            </section>
          )}

          {active === 'appearance' && (
            <section className="rounded-md border border-input bg-background p-6 space-y-8">
              <h2 className="text-base font-semibold">Appearance</h2>

              {/* Mode */}
              <div className="space-y-3">
                <div className="text-sm font-medium text-foreground">Theme</div>
                <div className="flex gap-3">
                  <button
                    onClick={() => setMode('light')}
                    className={`flex items-center gap-2 px-4 py-2.5 rounded-lg border text-sm transition-colors ${mode === 'light' ? 'border-primary bg-primary/5 text-primary font-medium' : 'border-border hover:bg-muted/40 text-muted-foreground'}`}
                  >
                    <Sun className="h-4 w-4" />
                    Light
                  </button>
                  <button
                    onClick={() => setMode('dark')}
                    className={`flex items-center gap-2 px-4 py-2.5 rounded-lg border text-sm transition-colors ${mode === 'dark' ? 'border-primary bg-primary/5 text-primary font-medium' : 'border-border hover:bg-muted/40 text-muted-foreground'}`}
                  >
                    <Moon className="h-4 w-4" />
                    Dark
                  </button>
                </div>
              </div>

              {/* Accent color */}
              <div className="space-y-3">
                <div className="text-sm font-medium text-foreground">Accent color</div>
                <div className="flex flex-wrap gap-3">
                  {ACCENT_COLORS.map((accent) => (
                    <button
                      key={accent.id}
                      title={accent.name}
                      onClick={() => setAccent(accent.id)}
                      className="relative h-8 w-8 rounded-full transition-transform hover:scale-110 focus:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2"
                      style={{ backgroundColor: accent.hex }}
                    >
                      {accentId === accent.id && (
                        <span className="absolute inset-0 flex items-center justify-center">
                          <Check className="h-4 w-4 text-white drop-shadow" strokeWidth={3} />
                        </span>
                      )}
                    </button>
                  ))}
                </div>
                <p className="text-xs text-muted-foreground">
                  Changes button and link colors across the app. Works in both light and dark mode.
                </p>
              </div>
            </section>
          )}

          {active !== 'profile' && active !== 'security' && active !== 'integrations' && active !== 'privacy' && active !== 'appearance' && (
            <div className="rounded-md border border-input bg-background p-6 text-sm text-muted-foreground">
              {tabs.find((t) => t.id === active)?.label} coming soon.
            </div>
          )}
          </main>
        </div>
      </div>
    </div>
  );
}

function PasswordSection() {
  const [currentPassword, setCurrentPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [message, setMessage] = useState('');
  const [isSaving, setIsSaving] = useState(false);

  const onSave = async () => {
    setMessage('');
    if (newPassword.length < 6) {
      setMessage('New password must be at least 6 characters');
      return;
    }
    if (newPassword !== confirmPassword) {
      setMessage('Passwords do not match');
      return;
    }
    setIsSaving(true);
    try {
      await axios.put(`${config.API_BASE_URL}/api/auth/password`, { currentPassword, newPassword });
      setMessage('Password updated');
      setCurrentPassword('');
      setNewPassword('');
      setConfirmPassword('');
    } catch (e) {
      setMessage(e.response?.data?.error || 'Failed to update password');
    } finally {
      setIsSaving(false);
    }
  };

  return (
    <div className="space-y-4">
      {message && (
        <div className="text-sm text-muted-foreground">{message}</div>
      )}
      <div className="grid sm:grid-cols-2 gap-3">
        <div>
          <label className="text-xs uppercase text-muted-foreground">Current password</label>
          <input
            type="password"
            value={currentPassword}
            onChange={(e) => setCurrentPassword(e.target.value)}
            className="mt-1 w-full h-10 rounded-md border border-input bg-background px-3 text-sm"
            placeholder="••••••••"
          />
        </div>
        <div>
          <label className="text-xs uppercase text-muted-foreground">New password</label>
          <input
            type="password"
            value={newPassword}
            onChange={(e) => setNewPassword(e.target.value)}
            className="mt-1 w-full h-10 rounded-md border border-input bg-background px-3 text-sm"
            placeholder="At least 6 characters"
          />
        </div>
        <div>
          <label className="text-xs uppercase text-muted-foreground">Confirm password</label>
          <input
            type="password"
            value={confirmPassword}
            onChange={(e) => setConfirmPassword(e.target.value)}
            className="mt-1 w-full h-10 rounded-md border border-input bg-background px-3 text-sm"
            placeholder="Repeat new password"
          />
        </div>
      </div>
      <div className="flex justify-end">
        <button
          type="button"
          className="h-10 rounded-md px-4 text-sm bg-black text-white dark:bg-white dark:text-black disabled:opacity-60"
          disabled={isSaving}
          onClick={onSave}
        >
          {isSaving ? 'Saving…' : 'Save password'}
        </button>
      </div>
    </div>
  );
}


