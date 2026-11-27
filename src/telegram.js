// Telegram alerts. The bot only talks to the chat that proved it owns the
// dashboard by sending "/link CODE" (code shown in dashboard Settings).
const crypto = require('crypto');
const config = require('./config');
const store = require('./store');

const enabled = Boolean(config.telegram.token);
const API = `https://api.telegram.org/bot${config.telegram.token}`;

let botUsername = null;
let lastError = null;
let statusProvider = () => ({});
const queue = [];
let sending = false;

async function call(method, body) {
  const res = await fetch(`${API}/${method}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body || {}),
  });
  const data = await res.json().catch(() => ({ ok: false, description: `HTTP ${res.status}` }));
  if (!data.ok) {
    const err = new Error(data.description || 'Telegram error');
    err.retryAfter = data.parameters && data.parameters.retry_after;
    err.code = data.error_code;
    throw err;
  }
  return data.result;
}

function chatId() {
  return config.telegram.fixedChatId || store.secrets.telegram.chatId || null;
}

function esc(s) {
  return String(s == null ? '' : s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

function fmtMoney(n) {
  if (n == null) return null;
  if (n >= 1e6) return `$${(n / 1e6).toFixed(1)}M`;
  if (n >= 1e3) return `$${Math.round(n / 100) / 10}K`;
  return `$${Math.round(n)}`;
}

function budgetText(job) {
  if (job.type === 'HOURLY') {
    if (job.hourlyMin != null && job.hourlyMax != null) return `Hourly · $${job.hourlyMin}–$${job.hourlyMax}/hr`;
    if (job.hourlyMin != null || job.hourlyMax != null) return `Hourly · $${job.hourlyMin ?? job.hourlyMax}/hr`;
    return 'Hourly';
  }
  return job.fixedBudget != null ? `Fixed · ${fmtMoney(job.fixedBudget)}` : 'Fixed price';
}

function formatJob(job) {
  const c = job.client || {};
  const level = job.experienceLevel ? job.experienceLevel[0] + job.experienceLevel.slice(1).toLowerCase() : null;
  const desc = job.description.length > 700 ? `${job.description.slice(0, 700).trim()}…` : job.description;
  const clientBits = [
    c.country ? `📍 ${esc(c.country)}` : null,
    c.paymentVerified ? '✅ Payment verified' : '⚠️ Payment not verified',
    c.totalSpent != null ? `💰 ${fmtMoney(c.totalSpent)} spent` : null,
    `👥 ${c.totalHires || 0} hires`,
    c.rating != null ? `⭐ ${c.rating.toFixed(1)} (${c.reviews || 0})` : null,
  ].filter(Boolean);
  const lines = [
    job.source === 'sample' ? '🧪 <i>Sample data</i>' : null,
    `<b>${esc(job.title)}</b>`,
    [budgetText(job), level, job.proposals != null ? `${job.proposals} proposals` : null].filter(Boolean).map(esc).join(' · '),
    '',
    `<b>Client:</b> ${clientBits.join(' · ')}`,
    job.skills && job.skills.length ? `<b>Skills:</b> ${esc(job.skills.slice(0, 8).join(', '))}` : null,
    job.matchedKeywords && job.matchedKeywords.length ? `<b>Keyword:</b> ${esc(job.matchedKeywords.join(', '))}` : null,
    '',
    esc(desc),
    '',
    [job.url ? `<a href="${esc(job.url)}">Open on Upwork</a>` : null, `<a href="${esc(config.publicUrl)}/#job=${encodeURIComponent(job.id)}">Dashboard</a>`]
      .filter(Boolean)
      .join(' · '),
  ];
  return lines.filter((l) => l !== null).join('\n').slice(0, 4000);
}

function enqueueJobs(jobs) {
  if (!enabled || !chatId() || store.secrets.telegram.paused) return;
  for (const job of jobs) queue.push({ text: formatJob(job) });
  drain();
}

async function drain() {
  if (sending) return;
  sending = true;
  try {
    while (queue.length) {
      const target = chatId();
      if (!target || store.secrets.telegram.paused) {
        queue.length = 0;
        break;
      }
      const msg = queue[0];
      try {
        await call('sendMessage', { chat_id: target, text: msg.text, parse_mode: 'HTML', disable_web_page_preview: true });
        queue.shift();
        lastError = null;
        await sleep(1100);
      } catch (err) {
        lastError = err.message;
        if (err.retryAfter) {
          await sleep(err.retryAfter * 1000 + 500);
        } else {
          console.error('[telegram] send failed:', err.message);
          queue.shift();
          if (err.code === 403) {
            // User blocked the bot or deleted the chat.
            queue.length = 0;
          }
        }
      }
    }
  } finally {
    sending = false;
  }
}

function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

async function sendText(text) {
  const target = chatId();
  if (!enabled) throw new Error('TELEGRAM_BOT_TOKEN is not set.');
  if (!target) throw new Error('Telegram is not linked yet.');
  await call('sendMessage', { chat_id: target, text, parse_mode: 'HTML', disable_web_page_preview: true });
}

function codesMatch(a, b) {
  const x = Buffer.from(String(a).toUpperCase());
  const y = Buffer.from(String(b).toUpperCase());
  return x.length === y.length && crypto.timingSafeEqual(x, y);
}

async function handleMessage(msg) {
  const text = (msg.text || '').trim();
  const from = String(msg.chat.id);
  const linked = chatId() && String(chatId()) === from;
  const reply = (t) => call('sendMessage', { chat_id: from, text: t, parse_mode: 'HTML' }).catch(() => {});
  const [cmd, arg] = text.split(/\s+/);
  const command = (cmd || '').split('@')[0].toLowerCase();

  if (command === '/link') {
    if (config.telegram.fixedChatId) return reply('This bot is locked to a chat set by TELEGRAM_CHAT_ID.');
    if (arg && codesMatch(arg, store.secrets.telegram.linkCode)) {
      store.secrets.telegram.chatId = from;
      store.secrets.telegram.linkCode = store.newLinkCode();
      store.secrets.telegram.paused = false;
      store.saveSecrets();
      return reply('✅ Connected! New Upwork jobs that match your keywords and filters will arrive here.\n\nCommands: /status /pause /resume /unlink');
    }
    return reply('❌ Wrong code. Open your dashboard → Settings → Telegram to see the current code.');
  }

  if (!linked) {
    return reply('👋 To receive Upwork job alerts, open your dashboard → <b>Settings</b> → <b>Telegram</b> and send me <code>/link YOURCODE</code>.');
  }

  switch (command) {
    case '/start':
    case '/help':
      return reply('You are connected.\n\n/status – bot status\n/pause – stop alerts\n/resume – restart alerts\n/unlink – disconnect this chat');
    case '/pause':
      store.secrets.telegram.paused = true;
      store.saveSecrets();
      return reply('⏸ Alerts paused. Send /resume to turn them back on.');
    case '/resume':
      store.secrets.telegram.paused = false;
      store.saveSecrets();
      return reply('▶️ Alerts resumed.');
    case '/unlink':
      store.secrets.telegram.chatId = null;
      store.saveSecrets();
      return reply('Disconnected. Link again from the dashboard any time.');
    case '/status': {
      const s = statusProvider();
      return reply(
        [
          `<b>Source:</b> ${esc(s.source)}`,
          `<b>Keywords:</b> ${esc((store.settings.keywords || []).join(', ') || 'none')}`,
          `<b>Jobs tracked:</b> ${s.jobCount}`,
          `<b>Last check:</b> ${s.lastSuccessAt ? esc(new Date(s.lastSuccessAt).toUTCString()) : 'never'}`,
          `<b>Alerts:</b> ${store.secrets.telegram.paused ? 'paused' : 'on'}`,
          s.errors && s.errors.length ? `<b>Errors:</b> ${esc(s.errors.join('; '))}` : null,
        ]
          .filter(Boolean)
          .join('\n')
      );
    }
    default:
      return reply('Commands: /status /pause /resume /unlink');
  }
}

async function updatesLoop() {
  let offset = 0;
  for (;;) {
    try {
      const updates = await call('getUpdates', { offset, timeout: 50, allowed_updates: ['message'] });
      for (const u of updates) {
        offset = u.update_id + 1;
        if (u.message && u.message.chat) await handleMessage(u.message);
      }
      lastError = null;
    } catch (err) {
      lastError = err.code === 409 ? 'Another copy of this bot is running with the same token (stop the local copy).' : err.message;
      await sleep(err.code === 409 ? 15000 : 5000);
    }
  }
}

async function start(provider) {
  if (provider) statusProvider = provider;
  if (!enabled) {
    console.log('[telegram] TELEGRAM_BOT_TOKEN not set — alerts disabled.');
    return;
  }
  try {
    const me = await call('getMe');
    botUsername = me.username;
    await call('deleteWebhook', {});
    console.log(`[telegram] bot @${botUsername} ready`);
  } catch (err) {
    lastError = err.message;
    console.error('[telegram] startup failed:', err.message);
  }
  updatesLoop();
}

function info() {
  return {
    enabled,
    botUsername,
    linked: Boolean(chatId()),
    lockedByEnv: Boolean(config.telegram.fixedChatId),
    paused: store.secrets.telegram.paused,
    linkCode: store.secrets.telegram.linkCode,
    queued: queue.length,
    lastError,
  };
}

function unlink() {
  store.secrets.telegram.chatId = null;
  store.secrets.telegram.linkCode = store.newLinkCode();
  store.saveSecrets();
}

function setPaused(p) {
  store.secrets.telegram.paused = Boolean(p);
  store.saveSecrets();
}

module.exports = { start, enqueueJobs, sendText, info, unlink, setPaused, formatJob };
