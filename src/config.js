const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const ROOT = path.join(__dirname, '..');

// Minimal .env loader (no extra dependency). Real environment variables win.
function loadEnvFile(file) {
  if (!fs.existsSync(file)) return;
  for (const line of fs.readFileSync(file, 'utf8').split(/\r?\n/)) {
    const m = line.match(/^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*?)\s*$/);
    if (!m) continue;
    let value = m[2];
    if (/^(['"]).*\1$/.test(value)) value = value.slice(1, -1);
    if (process.env[m[1]] === undefined) process.env[m[1]] = value;
  }
}
loadEnvFile(path.join(ROOT, '.env'));

const env = process.env;
const port = Number(env.PORT) || 3000;
const isHosted = Boolean(env.RENDER || env.RAILWAY_ENVIRONMENT || env.NODE_ENV === 'production');

const publicUrl = (
  env.PUBLIC_URL ||
  env.RENDER_EXTERNAL_URL ||
  (env.RAILWAY_PUBLIC_DOMAIN ? `https://${env.RAILWAY_PUBLIC_DOMAIN}` : `http://localhost:${port}`)
).replace(/\/+$/, '');

let dashboardPassword = env.DASHBOARD_PASSWORD || '';
if (!dashboardPassword) {
  if (isHosted) {
    console.error('FATAL: DASHBOARD_PASSWORD is not set. Add it in Railway → Variables.');
    process.exit(1);
  }
  dashboardPassword = crypto.randomBytes(6).toString('hex');
  console.log(`[auth] No DASHBOARD_PASSWORD set. Temporary local password: ${dashboardPassword}`);
}

const upworkClientId = env.UPWORK_CLIENT_ID || '';
const upworkClientSecret = env.UPWORK_CLIENT_SECRET || '';
const upworkConfigured = Boolean(upworkClientId && upworkClientSecret);

module.exports = {
  port,
  isHosted,
  publicUrl,
  dataDir: env.DATA_DIR || path.join(ROOT, 'data'),
  mongoUri: env.MONGODB_URI || '',
  mongoDb: env.MONGODB_DB || 'job_radar',
  dashboardUser: env.DASHBOARD_USER || 'admin',
  dashboardPassword,
  // If unset, a secret is generated once and kept in storage (see store.init).
  sessionSecret: env.SESSION_SECRET || '',
  pollSeconds: Math.max(30, Number(env.POLL_SECONDS) || 60),
  dataSource: (env.DATA_SOURCE || (upworkConfigured ? 'upwork' : 'sample')).toLowerCase(),
  upwork: {
    configured: upworkConfigured,
    clientId: upworkClientId,
    clientSecret: upworkClientSecret,
    redirectUri: env.UPWORK_REDIRECT_URI || `${publicUrl}/callback`,
  },
  telegram: {
    token: env.TELEGRAM_BOT_TOKEN || '',
    fixedChatId: env.TELEGRAM_CHAT_ID || '',
  },
  maxKeywords: 15,
  retentionDays: 7,
  maxStoredJobs: 3000,
};
