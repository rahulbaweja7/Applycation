import React, { createContext, useContext, useState, useEffect } from 'react';
import axios from 'axios';
import config from '../config/config';
import { identifyUser, resetUser } from '../utils/analytics';
import { clearSavedScanResults } from '../lib/gmailImportCache';

// Send cookies with every request. Set once at module load rather than on
// every AuthProvider render.
axios.defaults.withCredentials = true;

// Mirror the CSRF cookie into a header on state-changing requests. Registered at
// module load: a child's mount effect runs before AuthProvider's, so registering
// in an effect would let early writes go out without the header.
axios.interceptors.request.use((cfg) => {
  const method = (cfg.method || 'get').toLowerCase();
  if (['post', 'put', 'patch', 'delete'].includes(method)) {
    const match = document.cookie.match(/(?:^|; )csrf=([^;]+)/);
    if (match) cfg.headers['X-CSRF-Token'] = decodeURIComponent(match[1]);
  }
  return cfg;
});

const AuthContext = createContext();

export const useAuth = () => {
  const context = useContext(AuthContext);
  if (!context) {
    throw new Error('useAuth must be used within an AuthProvider');
  }
  return context;
};

export const AuthProvider = ({ children }) => {
  const [user, setUser] = useState(null);
  const [loading, setLoading] = useState(true);

  const checkAuth = async () => {
    try {
      // 1) Hydrate from cache immediately so Protected routes can render without blocking
      const storedUser = localStorage.getItem('user');
      if (storedUser) {
        try { setUser(JSON.parse(storedUser)); } catch (_) { /* ignore */ }
        // Do not block UI if we already have a cached user; refresh in background
        setLoading(false);
      }

      // 2) Refresh user from server (cookie-auth) in the background
      const response = await axios.get(`${config.API_BASE_URL}/api/auth/me`);
      setUser(response.data.user);
      try { localStorage.setItem('user', JSON.stringify(response.data.user)); } catch (_) {}
    } catch (error) {
      // Clear invalid local user cache if server says unauthenticated
      localStorage.removeItem('user');
      setUser(null);
    } finally {
      // If there was no cached user, we were blocking; release now
      setLoading(false);
    }
  };

  const logout = async () => {
    try {
      // Call logout endpoint to clear cookie
      await axios.get(`${config.API_BASE_URL}/api/auth/logout`);
    } catch (error) {
      console.error('Logout error:', error);
    } finally {
      ['user', 'streakDays', 'streakDaysTime', 'recentSearches'].forEach(k => localStorage.removeItem(k));
      clearSavedScanResults();
      setUser(null);
    }
  };

  const updateUser = (updates) => {
    setUser((prev) => {
      const next = { ...(prev || {}), ...(updates || {}) };
      try {
        localStorage.setItem('user', JSON.stringify(next));
      } catch (_) {}
      return next;
    });
  };

  // Identify the user in PostHog whenever the user ID changes (login, OAuth, session restore).
  // Reset on logout (user becomes null).
  useEffect(() => {
    if (user?._id) {
      identifyUser(user._id);
    } else if (!user?._id && !loading) {
      resetUser();
    }
  }, [user?._id, loading]);

  useEffect(() => {
    checkAuth();
  }, []);

  const value = {
    user,
    loading,
    logout,
    checkAuth,
    updateUser
  };

  return (
    <AuthContext.Provider value={value}>
      {children}
    </AuthContext.Provider>
  );
}; 