// Checks Upwork every POLL_SECONDS for each keyword, stores jobs,
// and sends Telegram alerts for new jobs that pass the saved filters.
const { EventEmitter } = require('events');
const config = require('./config');
const store = require('./store');
const upwork = require('./upwork');
const email = require('./email');
const sample = require('./sample');
const telegram = require('./telegram');
const { matchesFilters } = require('../public/assets/filters.js');

const events = new EventEmitter();
events.setMaxListeners(100);

const status = {
  source: config.dataSource,
  running: false,
  lastRunAt: null,
  lastSuccessAt: null,
  nextRunAt: null,
  lastNewCount: 0,
  errors: [],
  message: null,
};

function sourceModule() {
  if (config.dataSource === 'upwork') return upwork;
  if (config.dataSource === 'email') return email;
  return sample;
}

function publicStatus() {
  return { ...status, jobCount: store.jobs.size, pollSeconds: config.pollSeconds };
}

async function pollOnce() {
  if (status.running) return;
  status.running = true;
  status.lastRunAt = new Date().toISOString();
  status.errors = [];
  status.message = null;
  events.emit('status', publicStatus());

  try {
    const keywords = store.settings.keywords;
    if (!keywords.length) {
      status.message = 'Add at least one keyword to start finding jobs.';
      return;
    }
    if (config.dataSource === 'upwork' && !upwork.isConnected()) {
      status.message = 'Upwork is not connected yet. Open Settings → Connect Upwork.';
      return;
    }
    if (config.dataSource === 'email' && !email.isConfigured()) {
      status.message = 'Email reader is not configured. Set EMAIL_USER and EMAIL_PASSWORD.';
      return;
    }

    const seeded = new Set(store.settings.seededKeywords.map((k) => k.toLowerCase()));
    const found = new Map();
    const okKeywords = [];

    for (const kw of keywords) {
      try {
        const results = await sourceModule().search(kw);
        okKeywords.push(kw);
        for (const job of results) {
          const existing = found.get(job.id) || { ...job, matchedKeywords: [] };
          if (!existing.matchedKeywords.includes(kw)) existing.matchedKeywords.push(kw);
          found.set(job.id, existing);
        }
      } catch (err) {
        status.errors.push(`${kw}: ${err.message}`);
      }
    }

    const now = new Date().toISOString();
    const alertable = [];
    for (const job of found.values()) {
      const prev = store.jobs.get(job.id);
      if (prev) {
        const kws = [...new Set([...(prev.matchedKeywords || []), ...job.matchedKeywords])];
        store.jobs.set(job.id, { ...prev, ...job, matchedKeywords: kws, firstSeenAt: prev.firstSeenAt });
      } else {
        job.firstSeenAt = now;
        store.jobs.set(job.id, job);
        // The first fetch for a new keyword returns a backlog of older jobs —
        // store them, but only alert for jobs that appear after that.
        if (job.matchedKeywords.some((k) => seeded.has(k.toLowerCase()))) alertable.push(job);
      }
    }

    const filters = store.settings.filters;
    const toAlert = alertable.filter((j) => matchesFilters(j, filters)).sort((a, b) => Date.parse(a.postedAt) - Date.parse(b.postedAt));
    telegram.enqueueJobs(toAlert);

    for (const kw of okKeywords) seeded.add(kw.toLowerCase());
    store.settings.seededKeywords = [...seeded].filter((k) => keywords.some((kw) => kw.toLowerCase() === k));
    store.saveSettings();

    store.pruneJobs();
    store.saveJobs();

    status.lastNewCount = alertable.length;
    if (okKeywords.length) status.lastSuccessAt = new Date().toISOString();
    events.emit('jobs', { newCount: alertable.length });
  } catch (err) {
    status.errors.push(err.message);
    console.error('[poller]', err);
  } finally {
    status.running = false;
    if (status.errors.length) console.warn('[poller] errors:', status.errors.join(' | '));
    events.emit('status', publicStatus());
  }
}

let timer = null;
function scheduleNext(delayMs) {
  clearTimeout(timer);
  status.nextRunAt = new Date(Date.now() + delayMs).toISOString();
  timer = setTimeout(async () => {
    const started = Date.now();
    await pollOnce();
    scheduleNext(Math.max(5000, config.pollSeconds * 1000 - (Date.now() - started)));
  }, delayMs);
}

function start() {
  scheduleNext(1000);
}

// Run soon (e.g. after keywords change or "Refresh now"), then continue the normal rhythm.
function triggerSoon() {
  if (!status.running) scheduleNext(500);
}

module.exports = { start, triggerSoon, events, publicStatus };
