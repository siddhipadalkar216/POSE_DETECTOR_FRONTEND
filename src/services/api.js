import { uniqueExercises } from '../utils/exercises';

// Empty by default so development and production can proxy /api on the same origin.
const API_BASE_URL = (import.meta.env.VITE_API_BASE_URL || '').replace(/\/$/, '');

// Auth
async function authRequest(path, payload) {
  const res = await fetch(`${API_BASE_URL}${path}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data?.error || 'Authentication request failed.');
  return data;
}

export async function registerUser({ username, password, email, name }) {
  return authRequest('/api/v1/auth/register', { username, password, email, name });
}

export async function verifyRegistrationOtp({ email, code }) {
  return authRequest('/api/v1/auth/register/verify-otp', { email, code });
}

export async function loginUser({ username, password }) {
  return authRequest('/api/v1/auth/login', { username, password });
}

export async function requestPasswordReset({ email }) {
  return authRequest('/api/v1/auth/password/forgot', { email });
}

export async function resetPassword({ email, code, password }) {
  return authRequest('/api/v1/auth/password/reset', { email, code, password });
}

export async function getProfile(token) {
  const res = await fetch(`${API_BASE_URL}/api/v1/profile`, {
    headers: { Authorization: `Bearer ${token}` },
  });
  if (!res.ok) throw new Error('Profile fetch failed');
  return res.json();
}

export async function updateProfile(token, payload) {
  const res = await fetch(`${API_BASE_URL}/api/v1/profile`, {
    method: 'PUT', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
    body: JSON.stringify(payload),
  });
  if (!res.ok) throw new Error('Profile update failed');
  return res.json();
}

export async function fetchExercises() {
  const res = await fetch(`${API_BASE_URL}/api/v1/exercises`);
  if (!res.ok) return [];
  const data = await res.json();
  return uniqueExercises(data.exercises);
}

export async function fetchWorkoutHistory(token) {
  const headers = token ? { Authorization: `Bearer ${token}` } : {};
  const res = await fetch(`${API_BASE_URL}/api/v1/logs`, { headers });
  if (!res.ok) return { logs: [], hiddenCount: 0 };
  const data = await res.json();
  return {
    logs: Array.isArray(data.logs) ? data.logs : [],
    hiddenCount: Number.isFinite(data.hidden_count) ? data.hidden_count : 0,
  };
}

export async function fetchLogs(token) {
  return (await fetchWorkoutHistory(token)).logs;
}

async function updateWorkoutHistory(token, path, method) {
  const res = await fetch(`${API_BASE_URL}${path}`, {
    method,
    headers: { Authorization: `Bearer ${token}` },
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data?.error || 'Workout history could not be updated.');
  return data;
}

export async function hideAllWorkouts(token) {
  return updateWorkoutHistory(token, '/api/v1/logs', 'DELETE');
}

export async function restoreHiddenWorkouts(token) {
  return updateWorkoutHistory(token, '/api/v1/logs/restore', 'POST');
}

export async function createLog(token, payload) {
  const res = await fetch(`${API_BASE_URL}/api/v1/logs`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
    body: JSON.stringify(payload),
  });
  if (!res.ok) throw new Error('Create log failed');
  return res.json();
}

export async function getTtsStatus() {
  const res = await fetch(`${API_BASE_URL}/api/v1/tts/status`);
  if (!res.ok) return { configured: false };
  return res.json();
}

export async function synthesizeSpeech({ text, voice }) {
  const token = localStorage.getItem('auth_token');
  const res = await fetch(`${API_BASE_URL}/api/v1/tts/speech`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
    body: JSON.stringify({ input: text, voice }),
  });
  if (!res.ok) {
    let message = 'Speech service could not generate audio.';
    try {
      const data = await res.json();
      if (data?.error) message = data.error;
    } catch { /* Keep the generic message for non-JSON errors. */ }
    throw new Error(message);
  }
  return res.blob();
}


