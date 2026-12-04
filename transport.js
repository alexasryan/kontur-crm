import {platformConfig} from './platform-config.js?v=264ace551765';

export const isPages = platformConfig.mode === 'pages';
export const setupUrl = isPages ? String(platformConfig.setupUrl || '') : '';
const SESSION_KEY = 'kontur-auth-session-v1';
let session = readSession();
let refreshing = null;

function readSession() {
  if (!isPages) return null;
  try {
    const stored = JSON.parse(sessionStorage.getItem(SESSION_KEY) || 'null');
    return stored && typeof stored.access_token === 'string' && typeof stored.refresh_token === 'string' ? stored : null;
  } catch { return null; }
}
function clearSession() {
  session = null;
  try { sessionStorage.removeItem(SESSION_KEY); } catch { /* The in-memory session is still cleared. */ }
}
function saveSession(data) {
  if (!data || typeof data.access_token !== 'string' || typeof data.refresh_token !== 'string') throw Error('Сервис входа вернул некорректный ответ.');
  session = {
    access_token: data.access_token,
    refresh_token: data.refresh_token,
    expires_at: Number(data.expires_at) || Math.floor(Date.now() / 1000) + (Number(data.expires_in) || 3600),
    user: {id: String(data.user?.id || session?.user?.id || ''), email: String(data.user?.email || session?.user?.email || '')}
  };
  try { sessionStorage.setItem(SESSION_KEY, JSON.stringify(session)); } catch { /* Memory-only login remains available when storage is disabled. */ }
}
function backend() {
  const origin = String(platformConfig.supabaseUrl || '').replace(/\/$/, '');
  if (!origin.startsWith('https://') || !platformConfig.publishableKey) throw Error('Для этой версии не настроено подключение к CRM.');
  return origin;
}
function unauthorized() {
  return new Response(JSON.stringify({error: 'Войдите в CRM.'}), {status: 401, headers: {'Content-Type': 'application/json'}});
}
export function currentUser() { return session?.user || null; }

export async function login(email, password) {
  if (!isPages) throw Error('На этой странице используется вход через ChatGPT.');
  const response = await fetch(`${backend()}/auth/v1/token?grant_type=password`, {
    method: 'POST', credentials: 'omit',
    headers: {'Content-Type': 'application/json', apikey: platformConfig.publishableKey},
    body: JSON.stringify({email: String(email).trim(), password: String(password)})
  });
  const data = await response.json().catch(() => null);
  if (!response.ok) {
    if (response.status === 429) throw Error('Слишком много попыток. Подождите немного и повторите вход.');
    throw Error('Не удалось войти. Проверьте email и пароль. Для первого входа или смены пароля откройте «Настроить первый вход».');
  }
  saveSession(data);
  return currentUser();
}
async function refreshSession() {
  if (!session?.refresh_token) return false;
  if (refreshing) return refreshing;
  const refreshToken = session.refresh_token;
  refreshing = (async () => {
    const response = await fetch(`${backend()}/auth/v1/token?grant_type=refresh_token`, {
      method: 'POST', credentials: 'omit',
      headers: {'Content-Type': 'application/json', apikey: platformConfig.publishableKey},
      body: JSON.stringify({refresh_token: refreshToken})
    });
    const data = await response.json().catch(() => null);
    if (!response.ok) { if (response.status >= 400 && response.status < 500) clearSession(); return false; }
    // Logging out during refresh must not restore the old session.
    if (!session || session.refresh_token !== refreshToken) return !!session;
    saveSession(data);
    return true;
  })();
  try { return await refreshing; } finally { refreshing = null; }
}
export async function logout() {
  const accessToken = session?.access_token;
  clearSession();
  if (!isPages || !accessToken) return true;
  try {
    const response = await fetch(`${backend()}/auth/v1/logout`, {
      method: 'POST', credentials: 'omit',
      headers: {apikey: platformConfig.publishableKey, Authorization: `Bearer ${accessToken}`}
    });
    return response.ok;
  } catch { return false; }
}
export async function requestApi(path, options = {}) {
  if (!isPages) return fetch(path, options);
  if (!/^\/api(?:\/|$)/.test(path) || path.includes('..')) throw Error('Некорректный адрес API.');
  if (!session) return unauthorized();
  const url = `${backend()}/functions/v1/kontur-crm${path}`;
  let refreshed = false;
  if (Number(session.expires_at) <= Date.now() / 1000 + 30) {
    if (!await refreshSession()) { clearSession(); return unauthorized(); }
    refreshed = true;
  }
  const send = () => {
    if (!session) return Promise.resolve(unauthorized());
    const headers = new Headers(options.headers || {});
    headers.set('apikey', platformConfig.publishableKey);
    headers.set('Authorization', `Bearer ${session.access_token}`);
    return fetch(url, {...options, credentials: 'omit', headers});
  };
  let response = await send();
  if (response.status === 401 && !refreshed) {
    if (await refreshSession()) response = await send();
  }
  if (!session) return unauthorized();
  if (response.status === 401) clearSession();
  return response;
}
