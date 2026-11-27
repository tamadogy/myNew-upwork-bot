// Small JSON-file persistence. On Railway, mount a volume and set DATA_DIR=/data
// so keywords, filters, tokens and the Telegram link survive redeploys.
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const config = require('./config');
const { DEFAULT_FILTERS, normalizeFilters } = require('../public/assets/filters.js');

fs.mkdirSync(config.dataDir, { recursive: true });

function filePath(name) {
  return path.join(config.dataDir, name);
}

function readJson(name, fallback) {
  try {
    return JSON.parse(fs.readFileSync(filePath(name), 'utf8'));
  } catch {
    return fallback;
  }
}

function writeJsonAtomic(name, data) {
  const target = filePath(name);
  const tmp = `${target}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(data, null, 2));
  fs.renameSync(tmp, target);
}

const timers = {};
function scheduleSave(name, getData) {
  clearTimeout(timers[name]);
  timers[name] = setTimeout(() => {
    try {
      writeJsonAtomic(name, getData());
    } catch (err) {
      console.error(`[store] failed to save ${name}:`, err.message);
    }
  }, 300);
}

// ---- settings (keywords + filters) ----
const rawSettings = readJson('settings.json', {});
const settings = {
  keywords: Array.isArray(rawSettings.keywords) ? rawSettings.keywords : [],
  filters: normalizeFilters({ ...DEFAULT_FILTERS, ...(rawSettings.filters || {}) }),
  seededKeywords: Array.isArray(rawSettings.seededKeywords) ? rawSettings.seededKeywords : [],
};

function saveSettings() {
  scheduleSave('settings.json', () => settings);
}

// ---- jobs ----
const jobs = new Map(Object.entries(readJson('jobs.json', {})));
function saveJobs() {
  scheduleSave('jobs.json', () => Object.fromEntries(jobs));
}

function pruneJobs() {
  const cutoff = Date.now() - config.retentionDays * 24 * 3600 * 1000;
  for (const [id, job] of jobs) {
    const t = Date.parse(job.postedAt || job.firstSeenAt) || 0;
    if (t < cutoff) jobs.delete(id);
  }
  if (jobs.size > config.maxStoredJobs) {
    const sorted = [...jobs.values()].sort(byNewest);
    for (const job of sorted.slice(config.maxStoredJobs)) jobs.delete(job.id);
  }
}

function byNewest(a, b) {
  return (Date.parse(b.postedAt) || 0) - (Date.parse(a.postedAt) || 0);
}

// ---- secrets (Upwork tokens, Telegram link) ----
const secrets = readJson('secrets.json', {});
secrets.upwork = secrets.upwork || null;
secrets.telegram = secrets.telegram || {};
if (!secrets.telegram.linkCode) secrets.telegram.linkCode = newLinkCode();
if (typeof secrets.telegram.paused !== 'boolean') secrets.telegram.paused = false;
// Persist right away so the Telegram link code stays the same across restarts.
setImmediate(() => saveSecrets());

function newLinkCode() {
  return crypto.randomBytes(4).toString('hex').toUpperCase();
}

function saveSecrets() {
  scheduleSave('secrets.json', () => secrets);
}

module.exports = {
  settings,
  saveSettings,
  jobs,
  saveJobs,
  pruneJobs,
  byNewest,
  secrets,
  saveSecrets,
  newLinkCode,
};
