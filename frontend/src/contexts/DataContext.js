import React, { createContext, useContext, useCallback, useMemo } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import config from '../config/config';
import { useAuth } from './AuthContext';

const DataContext = createContext();

// Every per-user query key includes the user id, so one account's cache can
// never be served to the next account signed in on the same tab.
const jobsKey = (userId) => ['jobs', userId];
const gmailStatusKey = (userId) => ['gmailStatus', userId];
// Stable reference — prevents useEffect deps from firing on every render
// when the query hasn't returned data yet.
const EMPTY_JOBS = [];

async function fetchJobsFromApi() {
  const res = await fetch(`${config.API_BASE_URL}/api/jobs?summary=1`, {
    credentials: 'include',
  });
  if (!res.ok) throw new Error(`Failed to fetch jobs: ${res.status}`);
  return res.json();
}

async function fetchGmailStatus() {
  const res = await fetch(`${config.API_BASE_URL}/api/gmail/status`, {
    credentials: 'include',
  });
  if (!res.ok) throw new Error(`Failed to fetch Gmail status: ${res.status}`);
  return res.json();
}

export function DataProvider({ children }) {
  const { user } = useAuth();
  const queryClient = useQueryClient();
  const userId = user?._id ?? null;
  const JOBS_KEY = useMemo(() => jobsKey(userId), [userId]);

  const { data, isLoading: loading, error, refetch } = useQuery({
    queryKey: JOBS_KEY,
    queryFn: fetchJobsFromApi,
    enabled: !!user,
  });

  const { data: gmailStatusData, refetch: refetchGmailStatus } = useQuery({
    queryKey: gmailStatusKey(userId),
    queryFn: fetchGmailStatus,
    enabled: !!user,
    staleTime: 30_000,
  });

  const jobs = data ?? EMPTY_JOBS;
  const gmailConnected = gmailStatusData?.connected ?? false;
  const gmailNeedsReconnect = gmailStatusData?.needsReconnect ?? false;
  const gmailEmail = gmailStatusData?.email ?? null;
  const gmailLastSyncAt = gmailStatusData?.lastSyncAt ?? null;

  const addJob = useCallback((newJob) => {
    queryClient.setQueryData(JOBS_KEY, (prev = []) => [newJob, ...prev]);
  }, [queryClient, JOBS_KEY]);

  const updateJob = useCallback((jobId, updates) => {
    queryClient.setQueryData(JOBS_KEY, (prev = []) =>
      prev.map(job => job._id === jobId ? { ...job, ...updates } : job)
    );
  }, [queryClient, JOBS_KEY]);

  const deleteJob = useCallback((jobId) => {
    queryClient.setQueryData(JOBS_KEY, (prev = []) =>
      prev.filter(job => job._id !== jobId)
    );
  }, [queryClient, JOBS_KEY]);

  const deleteJobs = useCallback((jobIds) => {
    queryClient.setQueryData(JOBS_KEY, (prev = []) =>
      prev.filter(job => !jobIds.includes(job._id))
    );
  }, [queryClient, JOBS_KEY]);

  const fetchJobs = useCallback((force = false) => {
    if (force) queryClient.invalidateQueries({ queryKey: JOBS_KEY });
    else refetch();
  }, [queryClient, refetch, JOBS_KEY]);

  const refresh = useCallback(() => {
    queryClient.invalidateQueries({ queryKey: JOBS_KEY });
  }, [queryClient, JOBS_KEY]);

  const refreshGmailStatus = useCallback(() => {
    refetchGmailStatus();
  }, [refetchGmailStatus]);

  const value = useMemo(() => ({
    jobs,
    loading,
    error,
    fetchJobs,
    addJob,
    updateJob,
    deleteJob,
    deleteJobs,
    refresh,
    gmailConnected,
    gmailNeedsReconnect,
    gmailEmail,
    gmailLastSyncAt,
    refreshGmailStatus,
  }), [jobs, loading, error, fetchJobs, addJob, updateJob, deleteJob, deleteJobs, refresh, gmailConnected, gmailNeedsReconnect, gmailEmail, gmailLastSyncAt, refreshGmailStatus]);

  return (
    <DataContext.Provider value={value}>
      {children}
    </DataContext.Provider>
  );
}

export function useData() {
  const context = useContext(DataContext);
  if (!context) {
    throw new Error('useData must be used within a DataProvider');
  }
  return context;
}
