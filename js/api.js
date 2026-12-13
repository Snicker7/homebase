// js/api.js — everything the dashboard needs from Supabase: the auth session,
// the authenticated `api` calls, and the anon-key check-in call.
// supabase-js is vendored as a UMD bundle (js/vendor/supabase.js, loaded by
// index.html) so the login screen never waits on a CDN module graph.
const { createClient } = window.supabase;

const cfg = window.CONFIG || {};
export const configured = () =>
  /^https?:\/\//.test(cfg.SUPABASE_URL || '') &&
  !!cfg.SUPABASE_ANON_KEY &&
  !/paste/.test(cfg.SUPABASE_ANON_KEY);

const supabase = configured() ? createClient(cfg.SUPABASE_URL, cfg.SUPABASE_ANON_KEY) : null;
// Direct reads under row-level security. Writes never go this way.
export const sb = supabase;
const fnUrl = (name) => cfg.SUPABASE_URL.replace(/\/$/, '') + '/functions/v1/' + name;

async function post(name, body, token) {
  if (!supabase) throw new Error('Backend not configured (set SUPABASE_URL and SUPABASE_ANON_KEY in js/config.js)');
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 20000);
  let res;
  try {
    res = await fetch(fnUrl(name), {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        // Run the function next to the database: every request opens a
        // connection and makes three round trips, and cross-region each one
        // costs about 100 ms.
        'x-region': 'us-west-1',
        apikey: cfg.SUPABASE_ANON_KEY,
        Authorization: 'Bearer ' + (token || cfg.SUPABASE_ANON_KEY),
      },
      body: JSON.stringify(body || {}),
      signal: ctrl.signal,
    });
  } catch (e) {
    throw new Error(e.name === 'AbortError' ? 'Network timeout — check your connection' : 'Could not reach the backend');
  } finally {
    clearTimeout(timer);
  }
  let data;
  try { data = await res.json(); } catch { throw new Error('Backend returned an unreadable response'); }
  return data;
}

export async function getSession() {
  if (!supabase) return null;
  const { data, error } = await supabase.auth.getSession();
  if (data.session) return data.session;
  // With no signal an expired session cannot be renewed, and without this
  // the app would show the login form to someone who is signed in. The kept
  // session opens the screens; nothing it asks of the server will be honoured
  // until it renews, so this lets nobody in who was not already.
  if (error && (!navigator.onLine || error.name === 'AuthRetryableFetchError')) return storedSession();
  return null;
}

function storedSession() {
  try {
    for (let i = 0; i < localStorage.length; i++) {
      const key = localStorage.key(i);
      if (/^sb-.*-auth-token$/.test(key)) {
        const s = JSON.parse(localStorage.getItem(key));
        if (s && s.user && s.user.email) return s;
      }
    }
  } catch { /* no storage, no session */ }
  return null;
}

export async function api(action, extra) {
  const session = await getSession();
  if (!session) return { ok: false, error: 'not authorized — please log in again' };
  return post('api', Object.assign({ action }, extra || {}), session.access_token);
}

export const checkup = (t) => post('checkup', { t });

// The plaid function: bank linking and syncing.
export async function bank(action, extra) {
  const session = await getSession();
  if (!session) return { ok: false, error: 'not authorized — please log in again' };
  return post('plaid', Object.assign({ action }, extra || {}), session.access_token);
}

export async function requestLogin(email) {
  if (!supabase) throw new Error('Backend not configured');
  const { error } = await supabase.auth.signInWithOtp({
    email,
    options: { emailRedirectTo: location.origin + location.pathname },
  });
  // Unknown emails are rejected by the database trigger; say the same thing
  // either way so the allowlist can't be probed.
  if (error && !/signups are closed|Database error/i.test(error.message)) throw new Error(error.message);
}

// The code from the same email, for where the link cannot work: an app on the
// Home Screen keeps its own storage, and the link opens in the browser.
export async function verifyLoginCode(email, code) {
  if (!supabase) throw new Error('Backend not configured');
  const { error } = await supabase.auth.verifyOtp({ email, token: code, type: 'email' });
  if (error) throw new Error('That code didn\'t work. Check it, or send a new one.');
}

export async function signOut() {
  // What the worker kept for reading without a signal is this person's data.
  try { if (navigator.serviceWorker && navigator.serviceWorker.controller) navigator.serviceWorker.controller.postMessage({ type: 'forget' }); } catch { /* no worker */ }
  try { if (window.caches) await caches.delete('hb-data-v1'); } catch { /* nothing kept */ }
  if (supabase) await supabase.auth.signOut();
}
export const onAuthChange = (cb) => supabase && supabase.auth.onAuthStateChange((_evt, session) => cb(session));
