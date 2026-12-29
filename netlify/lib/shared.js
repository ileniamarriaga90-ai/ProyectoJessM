const ACCESS_COOKIE = 'wmw_admin_access';
const REFRESH_COOKIE = 'wmw_admin_refresh';
const PARTNERSHIP_TYPES = ['Prayer Partners', 'Weekly Donations', 'Monthly Donations', 'One-Time Gift'];

function config() {
  const { SUPABASE_URL, SUPABASE_ANON_KEY, SUPABASE_SERVICE_ROLE_KEY } = process.env;
  if (!SUPABASE_URL || !SUPABASE_ANON_KEY || !SUPABASE_SERVICE_ROLE_KEY) {
    throw new Error('Supabase server configuration is incomplete.');
  }
  return {
    url: SUPABASE_URL.replace(/\/$/, ''),
    anonKey: SUPABASE_ANON_KEY,
    serviceKey: SUPABASE_SERVICE_ROLE_KEY
  };
}

function json(statusCode, body, headers = {}) {
  return {
    statusCode,
    headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', ...headers },
    body: JSON.stringify(body)
  };
}

function withCookies(response, cookies) {
  if (cookies && cookies.length) response.multiValueHeaders = { ...(response.multiValueHeaders || {}), 'Set-Cookie': cookies };
  return response;
}

function parseCookies(header = '') {
  return header.split(';').reduce((result, part) => {
    const index = part.indexOf('=');
    if (index < 0) return result;
    const name = part.slice(0, index).trim();
    try { result[name] = decodeURIComponent(part.slice(index + 1).trim()); } catch (_) { result[name] = ''; }
    return result;
  }, {});
}

function cookieOptions(event, maxAge) {
  const forwardedProto = event.headers && (event.headers['x-forwarded-proto'] || event.headers['X-Forwarded-Proto']);
  const secure = forwardedProto === 'https' || process.env.NODE_ENV === 'production' ? '; Secure' : '';
  return `Path=/; HttpOnly; SameSite=Strict; Max-Age=${maxAge}${secure}`;
}

function sessionCookies(event, accessToken, refreshToken, expiresIn = 3600) {
  return [
    `${ACCESS_COOKIE}=${encodeURIComponent(accessToken)}; ${cookieOptions(event, Math.max(60, Math.min(Number(expiresIn) || 3600, 3600)))}`,
    `${REFRESH_COOKIE}=${encodeURIComponent(refreshToken)}; ${cookieOptions(event, 60 * 60 * 24 * 30)}`
  ];
}

function clearSessionCookies(event) {
  return [
    `${ACCESS_COOKIE}=; ${cookieOptions(event, 0)}`,
    `${REFRESH_COOKIE}=; ${cookieOptions(event, 0)}`
  ];
}

function sameOrigin(event) {
  const origin = event.headers && (event.headers.origin || event.headers.Origin);
  const host = event.headers && (event.headers['x-forwarded-host'] || event.headers.host || event.headers.Host);
  if (!origin || !host) return false;
  try { return new URL(origin).host.toLowerCase() === host.toLowerCase(); } catch (_) { return false; }
}

async function supabaseFetch(path, options = {}, useServiceKey = false) {
  const settings = config();
  const { accessToken, ...fetchOptions } = options;
  const key = useServiceKey ? settings.serviceKey : settings.anonKey;
  const response = await fetch(`${settings.url}${path}`, {
    ...fetchOptions,
    headers: {
      apikey: key,
      Authorization: `Bearer ${accessToken || key}`,
      ...(fetchOptions.headers || {})
    },
    signal: AbortSignal.timeout(10000)
  });
  const text = await response.text();
  let data = null;
  try { data = text ? JSON.parse(text) : null; } catch (_) { data = null; }
  return { response, data };
}

async function isAdministrator(userId) {
  const query = `/rest/v1/wmw_admins?user_id=eq.${encodeURIComponent(userId)}&select=user_id&limit=1`;
  const { response, data } = await supabaseFetch(query, {}, true);
  if (!response.ok) throw new Error('Administrator check failed.');
  return Array.isArray(data) && data.length === 1;
}

async function adminContext(event) {
  config();
  const cookies = parseCookies((event.headers && (event.headers.cookie || event.headers.Cookie)) || '');
  let accessToken = cookies[ACCESS_COOKIE];
  const refreshToken = cookies[REFRESH_COOKIE];
  if (!accessToken || !refreshToken) return null;

  let auth = await supabaseFetch('/auth/v1/user', { accessToken });
  let refreshed = null;
  if (!auth.response.ok) {
    const result = await supabaseFetch('/auth/v1/token?grant_type=refresh_token', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ refresh_token: refreshToken })
    });
    if (!result.response.ok || !result.data || !result.data.access_token || !result.data.refresh_token) return null;
    accessToken = result.data.access_token;
    refreshed = sessionCookies(event, accessToken, result.data.refresh_token, result.data.expires_in);
    auth = await supabaseFetch('/auth/v1/user', { accessToken });
  }
  if (!auth.response.ok || !auth.data || !auth.data.id) return null;
  if (!(await isAdministrator(auth.data.id))) return null;
  return { user: { id: auth.data.id, email: auth.data.email || '' }, accessToken, cookies: refreshed };
}

function parseJsonBody(event) {
  try { return JSON.parse(event.body || '{}'); } catch (_) { return null; }
}

module.exports = {
  ACCESS_COOKIE,
  REFRESH_COOKIE,
  PARTNERSHIP_TYPES,
  adminContext,
  clearSessionCookies,
  config,
  isAdministrator,
  json,
  parseCookies,
  parseJsonBody,
  sameOrigin,
  sessionCookies,
  supabaseFetch,
  withCookies
};