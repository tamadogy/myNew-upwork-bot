// Single-user password login with a signed, HttpOnly session cookie.
const crypto = require('crypto');
const config = require('./config');

const COOKIE = 'radar_session';
const MAX_AGE_MS = 30 * 24 * 3600 * 1000;

function hmac(value) {
  return crypto.createHmac('sha256', config.sessionSecret).update(value).digest('base64url');
}

function safeEqual(a, b) {
  const x = crypto.createHash('sha256').update(String(a)).digest();
  const y = crypto.createHash('sha256').update(String(b)).digest();
  return crypto.timingSafeEqual(x, y);
}

function parseCookies(req) {
  const out = {};
  for (const part of (req.headers.cookie || '').split(';')) {
    const i = part.indexOf('=');
    if (i > 0) out[part.slice(0, i).trim()] = decodeURIComponent(part.slice(i + 1).trim());
  }
  return out;
}

function setCookie(req, res, name, value, maxAgeMs) {
  const parts = [`${name}=${encodeURIComponent(value)}`, 'Path=/', 'HttpOnly', 'SameSite=Lax', `Max-Age=${Math.floor(maxAgeMs / 1000)}`];
  if (req.secure) parts.push('Secure');
  res.append('Set-Cookie', parts.join('; '));
}

function createSession(req, res) {
  const payload = Buffer.from(JSON.stringify({ u: config.dashboardUser, exp: Date.now() + MAX_AGE_MS })).toString('base64url');
  setCookie(req, res, COOKIE, `${payload}.${hmac(payload)}`, MAX_AGE_MS);
}

function clearSession(req, res) {
  setCookie(req, res, COOKIE, '', 0);
}

function isAuthenticated(req) {
  const raw = parseCookies(req)[COOKIE];
  if (!raw || !raw.includes('.')) return false;
  const [payload, sig] = raw.split('.');
  if (!safeEqual(sig, hmac(payload))) return false;
  try {
    const data = JSON.parse(Buffer.from(payload, 'base64url').toString());
    return data.u === config.dashboardUser && data.exp > Date.now();
  } catch {
    return false;
  }
}

function checkCredentials(user, pass) {
  // Evaluate both comparisons to keep timing uniform.
  const okUser = safeEqual(user || '', config.dashboardUser);
  const okPass = safeEqual(pass || '', config.dashboardPassword);
  return okUser && okPass;
}

// Basic brute-force protection: 10 failed attempts per IP per 15 minutes.
const attempts = new Map();
function tooManyAttempts(ip) {
  const a = attempts.get(ip);
  if (!a || Date.now() > a.resetAt) return false;
  return a.count >= 10;
}
function recordFailure(ip) {
  const a = attempts.get(ip);
  if (!a || Date.now() > a.resetAt) attempts.set(ip, { count: 1, resetAt: Date.now() + 15 * 60000 });
  else a.count += 1;
}
function clearFailures(ip) {
  attempts.delete(ip);
}

function requireAuth(req, res, next) {
  if (isAuthenticated(req)) return next();
  if (req.path.startsWith('/api/')) return res.status(401).json({ error: 'Not logged in' });
  return res.redirect('/login');
}

module.exports = {
  parseCookies,
  setCookie,
  createSession,
  clearSession,
  isAuthenticated,
  checkCredentials,
  tooManyAttempts,
  recordFailure,
  clearFailures,
  requireAuth,
};
