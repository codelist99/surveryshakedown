import crypto from 'node:crypto';

const COOKIE_NAME = 'ipr_admin';
const COOKIE_AGE_SECONDS = 7 * 24 * 60 * 60;
const clean = value => String(value ?? '').trim();

function secret() {
  const value = clean(process.env.SESSION_SECRET);
  if (!value) throw new Error('Admin access is not configured.');
  return value;
}

export function secureEqual(left, right) {
  const a = Buffer.from(String(left ?? ''));
  const b = Buffer.from(String(right ?? ''));
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

function adminToken() {
  return crypto.createHmac('sha256', secret()).update('intellipay-research-admin').digest('base64url');
}

export function adminAuthorized(request) {
  const cookie = clean(request.headers.cookie)
    .split(';')
    .map(value => value.trim())
    .find(value => value.startsWith(`${COOKIE_NAME}=`));
  if (!cookie) return false;
  return secureEqual(decodeURIComponent(cookie.slice(COOKIE_NAME.length + 1)), adminToken());
}

export function adminPinValid(pin) {
  return secureEqual(pin, process.env.ADMIN_PIN || '67');
}

export function setAdminCookie(response) {
  response.setHeader(
    'set-cookie',
    `${COOKIE_NAME}=${encodeURIComponent(adminToken())}; Path=/; HttpOnly; Secure; SameSite=Strict; Max-Age=${COOKIE_AGE_SECONDS}`
  );
}

export function clearAdminCookie(response) {
  response.setHeader(
    'set-cookie',
    `${COOKIE_NAME}=; Path=/; HttpOnly; Secure; SameSite=Strict; Max-Age=0`
  );
}
