const path = require('path');
const express = require('express');
const config = require('./config');
const store = require('./store');
const auth = require('./auth');
const upwork = require('./upwork');
const telegram = require('./telegram');
const poller = require('./poller');
const { normalizeFilters } = require('../public/assets/filters.js');

const PUBLIC = path.join(__dirname, '..', 'public');
const app = express();
app.set('trust proxy', 1);
app.disable('x-powered-by');

app.use((req, res, next) => {
  res.set({
    'X-Content-Type-Options': 'nosniff',
    'X-Frame-Options': 'DENY',
    'Referrer-Policy': 'same-origin',
    'Content-Security-Policy':
      "default-src 'self'; img-src 'self' data:; style-src 'self' 'unsafe-inline'; script-src 'self'; connect-src 'self'; frame-ancestors 'none'; form-action 'self' https://www.upwork.com",
  });
  next();
});

app.use(express.json({ limit: '100kb' }));
app.use(express.urlencoded({ extended: false, limit: '10kb' }));

// ---------- public routes ----------
app.get('/healthz', (req, res) => res.json({ ok: true }));
app.use('/assets', express.static(path.join(PUBLIC, 'assets'), { maxAge: '1h' }));

app.get('/login', (req, res) => {
  if (auth.isAuthenticated(req)) return res.redirect('/');
  res.sendFile(path.join(PUBLIC, 'login.html'));
});

app.post('/login', (req, res) => {
  const ip = req.ip;
  if (auth.tooManyAttempts(ip)) return res.redirect('/login?error=locked');
  if (!auth.checkCredentials(req.body.username, req.body.password)) {
    auth.recordFailure(ip);
    return res.redirect('/login?error=1');
  }
  auth.clearFailures(ip);
  auth.createSession(req, res);
  res.redirect('/');
});

app.post('/logout', (req, res) => {
  auth.clearSession(req, res);
  res.redirect('/login');
});

// ---------- everything below requires login ----------
app.use(auth.requireAuth);

app.get('/', (req, res) => res.sendFile(path.join(PUBLIC, 'index.html')));

function statePayload() {
  const jobs = [...store.jobs.values()].sort(store.byNewest).slice(0, 1500);
  return {
    settings: { keywords: store.settings.keywords, filters: store.settings.filters },
    status: poller.publicStatus(),
    jobs,
    upwork: {
      source: config.dataSource,
      configured: config.upwork.configured,
      connected: upwork.isConnected(),
      redirectUri: config.upwork.redirectUri,
    },
    telegram: telegram.info(),
    limits: { maxKeywords: config.maxKeywords },
  };
}

app.get('/api/state', (req, res) => res.json(statePayload()));

app.put('/api/settings', (req, res) => {
  const body = req.body || {};
  let keywordsChanged = false;
  if (body.keywords !== undefined) {
    if (!Array.isArray(body.keywords)) return res.status(400).json({ error: 'keywords must be a list' });
    const cleaned = [];
    for (const k of body.keywords) {
      const kw = String(k).replace(/\s+/g, ' ').trim().slice(0, 80);
      if (kw && !cleaned.some((c) => c.toLowerCase() === kw.toLowerCase())) cleaned.push(kw);
    }
    if (cleaned.length > config.maxKeywords) {
      return res.status(400).json({ error: `You can track up to ${config.maxKeywords} keywords.` });
    }
    keywordsChanged = JSON.stringify(cleaned) !== JSON.stringify(store.settings.keywords);
    store.settings.keywords = cleaned;
  }
  if (body.filters !== undefined) store.settings.filters = normalizeFilters(body.filters);
  store.saveSettings();
  if (keywordsChanged) poller.triggerSoon();
  res.json({ settings: { keywords: store.settings.keywords, filters: store.settings.filters } });
});

app.post('/api/refresh', (req, res) => {
  poller.triggerSoon();
  res.json({ ok: true });
});

// Server-sent events: the dashboard updates the moment a poll finishes.
app.get('/api/events', (req, res) => {
  res.set({ 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache', Connection: 'keep-alive', 'X-Accel-Buffering': 'no' });
  res.flushHeaders();
  const send = (event, data) => res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
  send('status', poller.publicStatus());
  const onStatus = (s) => send('status', s);
  const onJobs = (j) => send('jobs', j);
  poller.events.on('status', onStatus);
  poller.events.on('jobs', onJobs);
  const ping = setInterval(() => res.write(': ping\n\n'), 25000);
  req.on('close', () => {
    clearInterval(ping);
    poller.events.off('status', onStatus);
    poller.events.off('jobs', onJobs);
  });
});

// ---------- Upwork OAuth ----------
app.get('/auth/upwork', (req, res) => {
  if (!config.upwork.configured) return res.status(400).send('UPWORK_CLIENT_ID / UPWORK_CLIENT_SECRET are not set.');
  const state = upwork.newState();
  auth.setCookie(req, res, 'upwork_oauth_state', state, 10 * 60000);
  res.redirect(upwork.authorizeUrl(state));
});

app.get('/callback', async (req, res) => {
  const expected = auth.parseCookies(req).upwork_oauth_state;
  auth.setCookie(req, res, 'upwork_oauth_state', '', 0);
  if (req.query.error) return res.redirect(`/?upwork=error&reason=${encodeURIComponent(String(req.query.error))}`);
  if (!req.query.code || !expected || req.query.state !== expected) {
    return res.redirect('/?upwork=error&reason=state_mismatch');
  }
  try {
    await upwork.exchangeCode(String(req.query.code));
    poller.triggerSoon();
    res.redirect('/?upwork=connected');
  } catch (err) {
    console.error('[upwork] token exchange failed:', err.message);
    res.redirect(`/?upwork=error&reason=${encodeURIComponent(err.message.slice(0, 200))}`);
  }
});

app.post('/api/upwork/disconnect', (req, res) => {
  upwork.disconnect();
  res.json({ ok: true });
});

// ---------- Telegram ----------
app.post('/api/telegram/test', async (req, res) => {
  try {
    await telegram.sendText('✅ Test message from your Upwork Job Radar. Alerts are working.');
    res.json({ ok: true });
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

app.post('/api/telegram/pause', (req, res) => {
  telegram.setPaused(Boolean(req.body && req.body.paused));
  res.json(telegram.info());
});

app.post('/api/telegram/unlink', (req, res) => {
  telegram.unlink();
  res.json(telegram.info());
});

app.use((err, req, res, next) => {
  console.error('[server]', err);
  res.status(500).json({ error: 'Server error' });
});

async function main() {
  try {
    await store.init();
  } catch (err) {
    console.error('FATAL: could not open storage:', err.message);
    if (config.mongoUri) console.error('Check MONGODB_URI and that Atlas Network Access allows 0.0.0.0/0.');
    process.exit(1);
  }

  const server = app.listen(config.port, () => {
    console.log(`[server] Upwork Job Radar on ${config.publicUrl} (port ${config.port}), data source: ${config.dataSource}`);
    telegram.start(poller.publicStatus);
    poller.start();
  });

  // Hosts (Render, Railway) send SIGTERM on redeploy/restart: save everything first.
  let stopping = false;
  const shutdown = async (signal) => {
    if (stopping) return;
    stopping = true;
    console.log(`[server] ${signal} received, saving and shutting down`);
    server.close();
    try {
      await store.close();
    } catch (err) {
      console.error('[server] error while saving:', err.message);
    }
    process.exit(0);
  };
  process.on('SIGTERM', () => shutdown('SIGTERM'));
  process.on('SIGINT', () => shutdown('SIGINT'));
}

main();
