// Client for the Go hub (server-go): accounts, sessions, rooms, join tickets.
//
// Session model:
//  - the access token (15 min) lives only in memory;
//  - the refresh token (30 days, single use, rotated on every refresh) is kept
//    in localStorage so a returning player is signed in without typing a
//    password. Rotation plus the hub's reuse detection limits the damage if it
//    ever leaks. (Moving it to an httpOnly cookie is possible later; it is one
//    place, getRefresh/setRefresh below.)
//  - refreshing is serialised: inside this tab by sharing one promise, and
//    across tabs with the Web Locks API, always re-reading the newest refresh
//    token inside the lock. Two parallel refreshes with the same token would
//    look like token theft to the hub and sign the player out everywhere.

const HUB_URL = (import.meta.env?.VITE_HUB_URL || `http://${location.hostname || 'localhost'}:8091`).replace(/\/+$/, '');
const REFRESH_KEY = 'voxel_hub_refresh';

export class HubError extends Error {
  constructor(message, code = 'error', status = 0) {
    super(message);
    this.code = code;
    this.status = status;
  }
}

let accessToken = null;
let currentUser = null;
let refreshing = null;

function getRefresh() {
  try { return localStorage.getItem(REFRESH_KEY); } catch { return null; }
}
function setRefresh(token) {
  try {
    if (token) localStorage.setItem(REFRESH_KEY, token); else localStorage.removeItem(REFRESH_KEY);
  } catch { /* storage blocked: the session just won't survive a reload */ }
}

function adopt(session) {
  accessToken = session.accessToken;
  currentUser = session.user;
  setRefresh(session.refreshToken);
  return session.user;
}

export function clearSession() {
  accessToken = null;
  currentUser = null;
  setRefresh(null);
}

export const getUser = () => currentUser;
export const hasStoredSession = () => !!getRefresh();

async function raw(method, path, body, token) {
  let res;
  try {
    res = await fetch(HUB_URL + path, {
      method,
      headers: {
        ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
      },
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
  } catch {
    throw new HubError('Cannot reach the game service. Check your connection and try again.', 'unreachable');
  }
  if (res.status === 204) return null;
  let data = null;
  try { data = await res.json(); } catch { /* non-JSON error body */ }
  if (!res.ok) {
    if (res.status === 429) {
      const wait = Number(res.headers.get('Retry-After')) || 0;
      throw new HubError(`Too many attempts. Please wait${wait ? ` ${wait}s` : ' a moment'} and try again.`, 'rate_limited', 429);
    }
    throw new HubError(data?.error || `Request failed (${res.status})`, data?.code || 'error', res.status);
  }
  return data;
}

async function doRefresh() {
  const run = async () => {
    const token = getRefresh(); // newest value, another tab may have rotated it
    if (!token) throw new HubError('Please log in.', 'unauthorized', 401);
    try {
      return adopt(await raw('POST', '/api/auth/refresh', { refreshToken: token }));
    } catch (e) {
      if (e.status === 401) clearSession(); // dead or reused: forget it
      throw e;
    }
  };
  if (navigator.locks?.request) return navigator.locks.request('voxel-hub-refresh', run);
  return run();
}

function refreshOnce() {
  if (!refreshing) refreshing = doRefresh().finally(() => { refreshing = null; });
  return refreshing;
}

/** Authenticated call: retries once after a refresh if the access token has expired. */
async function authed(method, path, body) {
  if (!accessToken) await refreshOnce();
  try {
    return await raw(method, path, body, accessToken);
  } catch (e) {
    if (e.status !== 401) throw e;
    await refreshOnce();
    return raw(method, path, body, accessToken);
  }
}

// ---- accounts ----
export async function register(username, password) {
  return adopt(await raw('POST', '/api/auth/register', { username, password }));
}

export async function login(username, password) {
  return adopt(await raw('POST', '/api/auth/login', { username, password }));
}

/** Restores a stored session. Resolves to the user, or null if there is none / it expired. */
export async function restore() {
  if (!getRefresh()) return null;
  try {
    return await refreshOnce();
  } catch (e) {
    if (e.code === 'unreachable') throw e; // keep the stored session; the hub may just be down
    return null;
  }
}

export async function logout() {
  const token = getRefresh();
  clearSession();
  if (token) { try { await raw('POST', '/api/auth/logout', { refreshToken: token }); } catch { /* already gone */ } }
}

export async function saveProfile(displayName, skinColor) {
  currentUser = await authed('PUT', '/api/me/profile', { displayName, skinColor });
  return currentUser;
}

// ---- feature requests ----
const request = (id, tail = '') => `/api/requests/${encodeURIComponent(id)}${tail}`;
const manage = (id, tail) => `/api/admin/requests/${encodeURIComponent(id)}${tail}`;
export const myRequests = () => authed('GET', '/api/requests');
export const unreadRequests = () => authed('GET', '/api/requests/unread');
export const createRequest = (title, details) => authed('POST', '/api/requests', { title, details });
export const getRequest = (id) => authed('GET', request(id));
export const sayRequest = (id, text) => authed('POST', request(id, '/messages'), { text });
export const acceptRequest = (id, price) => authed('POST', request(id, '/accept'), { price });
export const declineRequest = (id) => authed('POST', request(id, '/decline'), {});
export const adminRequests = () => authed('GET', '/api/admin/requests');
export const quoteRequest = (id, text, price) => authed('POST', manage(id, '/quote'), { text, price });
export const setRequestStatus = (id, status) => authed('POST', manage(id, '/status'), { status });

// ---- rooms ----
export const listRooms = async () => (await authed('GET', '/api/rooms')).rooms;
export const getRoom = (code) => authed('GET', `/api/rooms/${encodeURIComponent(code)}`);
export const createRoom = (name, visibility, capacity) => authed('POST', '/api/rooms', { name, visibility, capacity });
export const deleteRoom = (code) => authed('DELETE', `/api/rooms/${encodeURIComponent(code)}`);
/** -> { ticket, wsUrl, expiresIn, room } */
export const joinRoom = (code) => authed('POST', `/api/rooms/${encodeURIComponent(code)}/join`);
