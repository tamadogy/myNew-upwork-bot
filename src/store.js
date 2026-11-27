// Persistence for settings, jobs and secrets.
//  - MONGODB_URI set  → MongoDB (use this on Render, whose free disk is wiped on restart)
//  - otherwise        → JSON files in DATA_DIR
// Other modules read/modify the exported objects and call save*(); writes are debounced.
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const config = require('./config');
const { DEFAULT_FILTERS, normalizeFilters } = require('../public/assets/filters.js');

const settings = { keywords: [], filters: { ...DEFAULT_FILTERS }, seededKeywords: [] };
const jobs = new Map();
const secrets = { upwork: null, telegram: {}, sessionSecret: null };

// ---------------- backends ----------------
function fileBackend() {
  const file = (name) => path.join(config.dataDir, `${name}.json`);
  const read = (name) => {
    try {
      return JSON.parse(fs.readFileSync(file(name), 'utf8'));
    } catch {
      return null;
    }
  };
  const write = (name, data) => {
    const tmp = `${file(name)}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(data, null, 2));
    fs.renameSync(tmp, file(name));
  };
  return {
    label: `files in ${config.dataDir}`,
    async connect() {
      fs.mkdirSync(config.dataDir, { recursive: true });
    },
    async load(name) {
      return read(name);
    },
    async save(name, value) {
      write(name, value);
    },
    async loadJobs() {
      return Object.values(read('jobs') || {});
    },
    async saveJobs(map) {
      write('jobs', Object.fromEntries(map));
    },
    async close() {},
  };
}

function mongoBackend() {
  const { MongoClient } = require('mongodb');
  const client = new MongoClient(config.mongoUri, { serverSelectionTimeoutMS: 20000, appName: 'job-radar' });
  let kv;
  let jobsCol;
  const savedHashes = new Map(); // job id -> hash of last saved version
  const hash = (job) => crypto.createHash('sha1').update(JSON.stringify(job)).digest('base64');
  return {
    label: `MongoDB (${config.mongoDb})`,
    async connect() {
      await client.connect();
      const db = client.db(config.mongoDb);
      kv = db.collection('kv');
      jobsCol = db.collection('jobs');
    },
    async load(name) {
      const doc = await kv.findOne({ _id: name });
      return doc ? doc.value : null;
    },
    async save(name, value) {
      await kv.replaceOne({ _id: name }, { _id: name, value }, { upsert: true });
    },
    async loadJobs() {
      const docs = await jobsCol.find({}).toArray();
      return docs.map(({ _id, ...job }) => {
        savedHashes.set(job.id, hash(job));
        return job;
      });
    },
    // Only writes jobs that changed since the last save, and deletes pruned ones.
    async saveJobs(map) {
      const ops = [];
      const nextHashes = new Map();
      for (const [id, job] of map) {
        const h = hash(job);
        nextHashes.set(id, h);
        if (savedHashes.get(id) !== h) ops.push({ replaceOne: { filter: { _id: id }, replacement: { _id: id, ...job }, upsert: true } });
      }
      for (const id of savedHashes.keys()) {
        if (!map.has(id)) ops.push({ deleteOne: { filter: { _id: id } } });
      }
      for (let i = 0; i < ops.length; i += 500) {
        await jobsCol.bulkWrite(ops.slice(i, i + 500), { ordered: false });
      }
      savedHashes.clear();
      for (const [id, h] of nextHashes) savedHashes.set(id, h);
    },
    async close() {
      await client.close();
    },
  };
}

const backend = config.mongoUri ? mongoBackend() : fileBackend();

// ---------------- debounced, serialized saving ----------------
const pending = new Map(); // name -> timer
let chain = Promise.resolve();

function runSave(name) {
  const task = () =>
    (name === 'jobs' ? backend.saveJobs(jobs) : backend.save(name, name === 'settings' ? settings : secrets)).catch((err) =>
      console.error(`[store] failed to save ${name}:`, err.message)
    );
  chain = chain.then(task);
  return chain;
}

function scheduleSave(name, delay) {
  clearTimeout(pending.get(name));
  pending.set(
    name,
    setTimeout(() => {
      pending.delete(name);
      runSave(name);
    }, delay)
  );
}

const saveSettings = () => scheduleSave('settings', 300);
const saveSecrets = () => scheduleSave('secrets', 300);
const saveJobs = () => scheduleSave('jobs', 1000);

async function flush() {
  const names = [...pending.keys()];
  for (const name of names) {
    clearTimeout(pending.get(name));
    pending.delete(name);
    runSave(name);
  }
  await chain;
}

// ---------------- startup ----------------
function newLinkCode() {
  return crypto.randomBytes(4).toString('hex').toUpperCase();
}

async function init() {
  await backend.connect();

  const s = (await backend.load('settings')) || {};
  settings.keywords = Array.isArray(s.keywords) ? s.keywords : [];
  settings.filters = normalizeFilters({ ...DEFAULT_FILTERS, ...(s.filters || {}) });
  settings.seededKeywords = Array.isArray(s.seededKeywords) ? s.seededKeywords : [];

  const sec = (await backend.load('secrets')) || {};
  secrets.upwork = sec.upwork || null;
  secrets.telegram = sec.telegram || {};
  secrets.sessionSecret = sec.sessionSecret || crypto.randomBytes(32).toString('hex');
  if (!secrets.telegram.linkCode) secrets.telegram.linkCode = newLinkCode();
  if (typeof secrets.telegram.paused !== 'boolean') secrets.telegram.paused = false;
  await backend.save('secrets', secrets);

  // Keeps logins valid across restarts even when SESSION_SECRET is not set.
  if (!config.sessionSecret) config.sessionSecret = secrets.sessionSecret;

  for (const job of await backend.loadJobs()) if (job && job.id) jobs.set(job.id, job);
  console.log(`[store] using ${backend.label}: ${settings.keywords.length} keywords, ${jobs.size} jobs`);
}

// ---------------- jobs helpers ----------------
function byNewest(a, b) {
  return (Date.parse(b.postedAt) || 0) - (Date.parse(a.postedAt) || 0);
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

async function close() {
  await flush();
  await backend.close();
}

module.exports = {
  init,
  close,
  flush,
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
