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

// Email job-alert reader (reads Upwork alert emails from an IMAP inbox).
const emailUser = env.EMAIL_USER || '';
const emailPassword = env.EMAIL_PASSWORD || '';
const emailConfigured = Boolean(emailUser && emailPassword);

// Decide the data source: explicit DATA_SOURCE wins, else Upwork key, else email, else sample.
const autoSource = upworkConfigured ? 'upwork' : emailConfigured ? 'email' : 'sample';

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
  dataSource: (env.DATA_SOURCE || autoSource).toLowerCase(),
  upwork: {
    configured: upworkConfigured,
    clientId: upworkClientId,
    clientSecret: upworkClientSecret,
    redirectUri: env.UPWORK_REDIRECT_URI || `${publicUrl}/callback`,
  },
  email: {
    configured: emailConfigured,
    host: env.EMAIL_HOST || 'imap.gmail.com',
    port: Number(env.EMAIL_PORT) || 993,
    secure: env.EMAIL_SECURE ? env.EMAIL_SECURE !== 'false' : true,
    user: emailUser,
    password: emailPassword,
    mailbox: env.EMAIL_MAILBOX || 'INBOX',
  },
  telegram: {
    token: env.TELEGRAM_BOT_TOKEN || '',
    fixedChatId: env.TELEGRAM_CHAT_ID || '',
  },
  maxKeywords: 15,
  retentionDays: 7,
  maxStoredJobs: 3000,
};
