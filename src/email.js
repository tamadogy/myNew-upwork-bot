// Reads Upwork job-alert emails from an IMAP inbox (e.g. Gmail) and turns them
// into jobs in the same shape as src/upwork.js and src/sample.js.
//
// Why this exists: Upwork's official API needs an approved key. Until then (or
// instead), Upwork will email you job alerts for your saved searches. The user
// logs into Upwork themselves and turns those alerts on; this module only reads
// the resulting emails. No Upwork login or session is used, which keeps it
// within Upwork's rules.
//
// Setup (see README): turn on Upwork email alerts, then set EMAIL_HOST / EMAIL_USER /
// EMAIL_PASSWORD (a Gmail *app password*, not the account password).
const { ImapFlow } = require('imapflow');
const { simpleParser } = require('mailparser');
const config = require('./config');

// Upwork sends alerts from these senders; used to avoid parsing unrelated mail.
const UPWORK_SENDERS = [/@upwork\.com$/i, /@mailer\.upwork\.com$/i, /@e\.upwork\.com$/i];

function isConfigured() {
  return Boolean(config.email && config.email.host && config.email.user && config.email.password);
}

// --- parsing -------------------------------------------------------------

// A single Upwork job URL looks like .../jobs/~0123abc... or .../jobs/Title_~0123abc...
// The ~<hex> cipher is the stable job id.
const JOB_LINK = /https?:\/\/[^\s"'<>]*upwork\.com\/(?:jobs|nx\/jobs)\/[^\s"'<>]*~([0-9a-f]+)/gi;

function cleanText(html) {
  return String(html || '')
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&#(\d+);/g, (_, n) => String.fromCharCode(Number(n)))
    .replace(/\s+/g, ' ')
    .trim();
}

function money(text) {
  const m = String(text).match(/\$\s?([\d,]+(?:\.\d+)?)/);
  if (!m) return null;
  const n = Number(m[1].replace(/,/g, ''));
  return Number.isFinite(n) && n > 0 ? n : null;
}

// Pull the readable anchor text + the surrounding block for one job link.
// Upwork templates vary, so we parse defensively: anything we cannot find is left null
// (filters.js treats unknown values as "passes", so a missing field never hides a job).
function parseJobsFromHtml(html, receivedAt) {
  const jobs = [];
  const seen = new Set();

  // Split the email into per-job blocks around each job link's anchor.
  // We walk the raw HTML and, for each job link, capture the anchor text (title)
  // and a window of text after it (description + meta).
  const linkRe = /<a[^>]+href=["']([^"']*upwork\.com\/(?:jobs|nx\/jobs)\/[^"']*~([0-9a-f]+)[^"']*)["'][^>]*>([\s\S]*?)<\/a>/gi;
  let m;
  while ((m = linkRe.exec(html))) {
    const href = m[1];
    const cipher = m[2];
    const title = cleanText(m[3]);
    if (!cipher || seen.has(cipher)) continue;
    if (!title || title.length < 3) continue; // skip "View job", logo links, etc.
    seen.add(cipher);

    // Grab the chunk of the email after this link, up to the next job link, for meta/description.
    const after = html.slice(linkRe.lastIndex);
    const nextLink = after.search(/<a[^>]+href=["'][^"']*upwork\.com\/(?:jobs|nx\/jobs)\/[^"']*~[0-9a-f]+/i);
    const block = cleanText(after.slice(0, nextLink === -1 ? 1200 : Math.min(nextLink, 1200)));

    const hourly = /\/\s*hr|per hour|hourly/i.test(block);
    const level =
      /\bexpert\b/i.test(block) ? 'EXPERT' : /\bintermediate\b/i.test(block) ? 'INTERMEDIATE' : /\bentry\b/i.test(block) ? 'ENTRY' : null;
    const countryM = block.match(/\b(?:Country|Location)\s*[:|-]?\s*([A-Z][A-Za-z .'-]{2,30})/);
    const verified = /payment verified/i.test(block);
    const budget = money(block);

    jobs.push({
      id: `~${cipher}`,
      source: 'email',
      title,
      description: block.slice(0, 800),
      url: href.startsWith('http') ? href : `https://www.upwork.com/jobs/~${cipher}`,
      postedAt: receivedAt,
      type: hourly ? 'HOURLY' : 'FIXED',
      fixedBudget: hourly ? null : budget,
      hourlyMin: hourly ? budget : null,
      hourlyMax: null,
      currency: 'USD',
      experienceLevel: level,
      duration: null,
      engagement: null,
      category: null,
      skills: [],
      proposals: null,
      client: {
        companyName: null,
        country: countryM ? countryM[1].trim() : null,
        city: null,
        timezone: null,
        paymentVerified: verified,
        totalSpent: null,
        totalHires: null,
        totalPostedJobs: null,
        rating: null,
        reviews: null,
      },
    });
  }
  return jobs;
}

// --- IMAP fetch ----------------------------------------------------------

function isUpworkSender(addressText) {
  const addr = String(addressText || '').toLowerCase();
  return UPWORK_SENDERS.some((re) => re.test(addr)) || /upwork/i.test(addr);
}

// Fetch Upwork alert emails received since `sinceDate` and return all jobs found.
async function fetchJobs(sinceDate) {
  const client = new ImapFlow({
    host: config.email.host,
    port: config.email.port,
    secure: config.email.secure,
    auth: { user: config.email.user, pass: config.email.password },
    logger: false,
    socketTimeout: 60000,
  });

  const all = [];
  await client.connect();
  try {
    const lock = await client.getMailboxLock(config.email.mailbox);
    try {
      // IMAP SINCE has day granularity; we over-fetch by a day and filter by exact time below.
      const since = new Date(Math.min(sinceDate, Date.now()) - 24 * 3600 * 1000);
      const uids = await client.search({ since }, { uid: true });
      // Only look at the most recent emails to stay fast.
      const recent = uids.slice(-40);
      for await (const msg of client.fetch(recent, { uid: true, envelope: true, source: true }, { uid: true })) {
        const from = (msg.envelope && msg.envelope.from && msg.envelope.from[0] && msg.envelope.from[0].address) || '';
        const receivedAt = (msg.envelope && msg.envelope.date) || new Date();
        if (receivedAt.getTime() <= sinceDate) continue;
        if (!isUpworkSender(from)) continue;
        const parsed = await simpleParser(msg.source);
        const html = parsed.html || parsed.textAsHtml || parsed.text || '';
        for (const job of parseJobsFromHtml(html, receivedAt.toISOString())) all.push(job);
      }
    } finally {
      lock.release();
    }
  } finally {
    await client.logout().catch(() => {});
  }
  return all;
}

// --- cache + search() contract (matches upwork.js / sample.js) -----------

let cache = []; // most recent jobs parsed from email
let lastFetchAt = 0;
let lastError = null;
// Only re-open IMAP at most once per this interval, even if search() is called per keyword.
const FETCH_EVERY_MS = 45000;

async function refresh() {
  const now = Date.now();
  if (now - lastFetchAt < FETCH_EVERY_MS) return;
  lastFetchAt = now;
  // Look back a few days on first run so there's data immediately; after that the
  // poller's own "seeded keyword" logic decides what counts as new.
  const since = cache.length ? now - 2 * 3600 * 1000 : now - 3 * 24 * 3600 * 1000;
  try {
    const fetched = await fetchJobs(since);
    // Merge, newest first, de-duplicated by id, keep a bounded window.
    const byId = new Map(cache.map((j) => [j.id, j]));
    for (const j of fetched) byId.set(j.id, j);
    cache = [...byId.values()].sort((a, b) => Date.parse(b.postedAt) - Date.parse(a.postedAt)).slice(0, 500);
    lastError = null;
  } catch (err) {
    lastError = err.message;
    throw new Error(`Email inbox: ${err.message}`);
  }
}

function matchesKeyword(job, keyword) {
  const hay = `${job.title} ${job.description} ${(job.skills || []).join(' ')}`.toLowerCase();
  // Upwork saved-search alerts are already filtered by the user's keyword, but a
  // single inbox may hold several alerts, so match the words to the right keyword.
  return keyword
    .toLowerCase()
    .split(/\s+/)
    .filter(Boolean)
    .every((w) => hay.includes(w));
}

async function search(keyword) {
  await refresh();
  const matched = cache.filter((j) => matchesKeyword(j, keyword));
  // If nothing matches the specific words, fall back to all cached jobs so the user
  // still sees their alerts (the saved search on Upwork already did the filtering).
  const list = matched.length ? matched : cache;
  return list.map((j) => JSON.parse(JSON.stringify(j)));
}

function status() {
  return { configured: isConfigured(), cached: cache.length, lastFetchAt, lastError };
}

module.exports = { isConfigured, search, status, parseJobsFromHtml, fetchJobs };
