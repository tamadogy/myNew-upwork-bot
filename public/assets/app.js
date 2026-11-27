(function () {
  'use strict';
  const { DEFAULT_FILTERS, normalizeFilters, matchesFilters, matchesSearch } = window.JobFilters;

  const $ = (id) => document.getElementById(id);
  const state = {
    jobs: [],
    settings: { keywords: [], filters: { ...DEFAULT_FILTERS } },
    status: {},
    upwork: {},
    telegram: {},
    limits: { maxKeywords: 15 },
    selectedId: null,
    search: '',
    sort: 'newest',
    visible: 150,
  };

  // ---------- "new" tracking (per browser) ----------
  const LS_KEY = 'radar.readUntil';
  function lsGet(k) { try { return localStorage.getItem(k); } catch { return null; } }
  function lsSet(k, v) { try { localStorage.setItem(k, v); } catch { /* ignore */ } }
  let readUntil = Number(lsGet(LS_KEY)) || Date.now() - 30 * 60000;
  const isNew = (job) => (Date.parse(job.firstSeenAt) || 0) > readUntil;

  // ---------- helpers ----------
  function h(tag, attrs, ...children) {
    const el = document.createElement(tag);
    for (const [k, v] of Object.entries(attrs || {})) {
      if (v == null || v === false) continue;
      if (k === 'class') el.className = v;
      else if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
      else el.setAttribute(k, v === true ? '' : v);
    }
    for (const c of children.flat()) {
      if (c == null || c === false) continue;
      el.append(c instanceof Node ? c : document.createTextNode(String(c)));
    }
    return el;
  }

  function money(n) {
    if (n == null) return null;
    if (n >= 1e6) return `$${(n / 1e6).toFixed(1)}M`;
    if (n >= 1e4) return `$${Math.round(n / 1000)}K`;
    if (n >= 1e3) return `$${(n / 1000).toFixed(1)}K`;
    return `$${Math.round(n).toLocaleString()}`;
  }

  function budget(job) {
    if (job.type === 'HOURLY') {
      if (job.hourlyMin != null && job.hourlyMax != null) return `$${job.hourlyMin}–$${job.hourlyMax}/hr`;
      if (job.hourlyMin != null || job.hourlyMax != null) return `$${job.hourlyMin ?? job.hourlyMax}/hr`;
      return 'Hourly';
    }
    return job.fixedBudget != null ? `${money(job.fixedBudget)} fixed` : 'Fixed price';
  }

  function ago(iso) {
    const t = Date.parse(iso);
    if (!t) return '';
    const s = Math.max(0, Math.round((Date.now() - t) / 1000));
    if (s < 60) return `${s}s ago`;
    if (s < 3600) return `${Math.floor(s / 60)} min ago`;
    if (s < 86400) return `${Math.floor(s / 3600)} h ago`;
    return `${Math.floor(s / 86400)} d ago`;
  }

  const levelName = (l) => (l ? l[0] + l.slice(1).toLowerCase() : null);
  const sortValue = (job) => (job.type === 'FIXED' ? job.fixedBudget || 0 : (job.hourlyMax || job.hourlyMin || 0) * 40);

  // ---------- data ----------
  async function api(path, opts) {
    const res = await fetch(path, {
      ...opts,
      headers: { 'Content-Type': 'application/json', ...(opts && opts.headers) },
      credentials: 'same-origin',
    });
    if (res.status === 401) {
      location.href = '/login';
      throw new Error('Not logged in');
    }
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.error || `Request failed (${res.status})`);
    return data;
  }

  async function loadState() {
    const data = await api('/api/state');
    state.jobs = data.jobs;
    // After the first load, the filter panel is the source of truth for filters,
    // so a background refresh can never undo an edit that is still being saved.
    const localFilters = filtersFilled ? state.settings.filters : null;
    state.settings = data.settings;
    if (localFilters) state.settings.filters = localFilters;
    state.status = data.status;
    state.upwork = data.upwork;
    state.telegram = data.telegram;
    state.limits = data.limits;
    renderAll();
  }

  let saveTimer = null;
  function saveFilters() {
    clearTimeout(saveTimer);
    saveTimer = setTimeout(async () => {
      try {
        await api('/api/settings', { method: 'PUT', body: JSON.stringify({ filters: state.settings.filters }) });
        const s = $('filtersSaved');
        s.hidden = false;
        setTimeout(() => (s.hidden = true), 1200);
      } catch (err) {
        showBanner(err.message, 'err');
      }
    }, 500);
  }

  async function saveKeywords(keywords) {
    try {
      const data = await api('/api/settings', { method: 'PUT', body: JSON.stringify({ keywords }) });
      state.settings.keywords = data.settings.keywords;
      renderKeywords();
      renderStatus();
    } catch (err) {
      showBanner(err.message, 'err');
    }
  }

  // ---------- banner ----------
  let bannerOverride = null;
  function showBanner(text, kind) {
    bannerOverride = { text, kind };
    renderBanner();
    setTimeout(() => {
      if (bannerOverride && bannerOverride.text === text) {
        bannerOverride = null;
        renderBanner();
      }
    }, 8000);
  }

  function renderBanner() {
    const b = $('banner');
    let msg = null;
    let kind = '';
    if (bannerOverride) ({ text: msg, kind } = bannerOverride);
    else if (state.status.message) msg = state.status.message;
    else if (state.status.errors && state.status.errors.length) {
      msg = `Last check had problems: ${state.status.errors.join(' | ')}`;
      kind = 'err';
    } else if (state.upwork.source === 'sample') {
      msg = 'Showing SAMPLE DATA for testing. Real Upwork jobs appear once your API key is added and Upwork is connected (Settings).';
    }
    b.hidden = !msg;
    b.className = `banner ${kind || ''}`;
    b.textContent = msg || '';
  }

  // ---------- status bar ----------
  function renderStatus() {
    const s = state.status;
    const dot = $('liveDot');
    dot.className = `dot ${s.running ? 'busy' : s.errors && s.errors.length ? 'error' : s.lastSuccessAt ? 'live' : ''}`;
    const badge = $('sourceBadge');
    const sample = state.upwork.source === 'sample';
    badge.textContent = sample ? 'SAMPLE DATA' : state.upwork.connected ? 'LIVE' : 'NOT CONNECTED';
    badge.className = `badge ${sample || !state.upwork.connected ? 'sample' : ''}`;
    const parts = [];
    if (s.running) parts.push('Checking Upwork…');
    else if (s.lastSuccessAt) parts.push(`Checked ${ago(s.lastSuccessAt)}`);
    else parts.push('Not checked yet');
    if (!s.running && s.nextRunAt) {
      const secs = Math.max(0, Math.round((Date.parse(s.nextRunAt) - Date.now()) / 1000));
      parts.push(`next in ${secs}s`);
    }
    parts.push(`${s.jobCount ?? state.jobs.length} jobs stored`);
    $('statusText').textContent = parts.join(' · ');
  }

  // ---------- keywords ----------
  function renderKeywords() {
    const box = $('keywordChips');
    box.replaceChildren(
      ...state.settings.keywords.map((kw) =>
        h('span', { class: 'chip' }, kw,
          h('button', {
            type: 'button',
            title: `Remove ${kw}`,
            'aria-label': `Remove keyword ${kw}`,
            onclick: () => saveKeywords(state.settings.keywords.filter((k) => k !== kw)),
          }, '×'))
      )
    );
    if (!state.settings.keywords.length) box.append(h('span', { class: 'muted' }, 'No keywords yet — type one in the box here →'));
    const search = $('searchInput');
    search.placeholder = state.settings.keywords.length
      ? 'Search loaded jobs… e.g. react "long term" -wordpress'
      : 'Add a keyword first (box above), or type one here and press Enter';
  }

  $('keywordForm').addEventListener('submit', (e) => {
    e.preventDefault();
    const input = $('keywordInput');
    const kws = input.value.split(',').map((s) => s.trim()).filter(Boolean);
    if (!kws.length) return;
    input.value = '';
    saveKeywords([...state.settings.keywords, ...kws]);
  });

  // ---------- filters panel ----------
  const panel = $('filtersPanel');

  function fillFilterInputs() {
    const f = state.settings.filters;
    panel.querySelectorAll('input[name=jobType]').forEach((r) => (r.checked = r.value === f.jobType));
    panel.querySelectorAll('input[name=experience]').forEach((c) => (c.checked = f.experience.includes(c.value)));
    panel.querySelectorAll('[data-f]').forEach((el) => {
      const v = f[el.dataset.f];
      if (el.type === 'checkbox') el.checked = Boolean(v);
      else if (el.hasAttribute('data-list')) el.value = (v || []).join(', ');
      else el.value = v == null ? '' : String(v);
    });
    updateFilterCount();
  }

  function readFilterInputs() {
    const f = { ...DEFAULT_FILTERS };
    const jt = panel.querySelector('input[name=jobType]:checked');
    f.jobType = jt ? jt.value : 'any';
    f.experience = [...panel.querySelectorAll('input[name=experience]:checked')].map((c) => c.value);
    panel.querySelectorAll('[data-f]').forEach((el) => {
      if (el.type === 'checkbox') f[el.dataset.f] = el.checked;
      else f[el.dataset.f] = el.value;
    });
    return normalizeFilters(f);
  }

  function activeFilterCount() {
    const f = state.settings.filters;
    let n = 0;
    for (const [k, v] of Object.entries(f)) {
      const d = DEFAULT_FILTERS[k];
      if (Array.isArray(v) ? v.length : v !== d && v != null) n++;
    }
    return n;
  }

  function updateFilterCount() {
    const n = activeFilterCount();
    $('filterCount').textContent = n ? String(n) : '';
  }

  panel.addEventListener('input', (e) => {
    if (e.target.matches('[data-list], input[type=number]')) return; // handled on change
    onFiltersChanged();
  });
  panel.addEventListener('change', onFiltersChanged);
  function onFiltersChanged() {
    state.settings.filters = readFilterInputs();
    updateFilterCount();
    state.visible = 150;
    renderList();
    saveFilters();
  }
  $('resetFilters').addEventListener('click', () => {
    state.settings.filters = { ...DEFAULT_FILTERS };
    fillFilterInputs();
    renderList();
    saveFilters();
  });
  $('filtersToggle').addEventListener('click', () => panel.classList.toggle('open'));

  // ---------- search + sort ----------
  let searchTimer = null;
  $('searchInput').addEventListener('input', (e) => {
    clearTimeout(searchTimer);
    searchTimer = setTimeout(() => {
      state.search = e.target.value;
      state.visible = 150;
      renderList();
    }, 120);
  });
  // Common mix-up: typing a keyword into the search bar. With no keywords yet,
  // Enter in the search bar adds the text as a keyword instead.
  $('searchInput').addEventListener('keydown', (e) => {
    if (e.key !== 'Enter' || state.settings.keywords.length) return;
    const text = e.target.value.trim();
    if (!text) return;
    e.preventDefault();
    e.target.value = '';
    state.search = '';
    saveKeywords([text]);
    showBanner(`Added "${text}" as a keyword. Jobs appear within a minute.`, 'ok');
  });

  $('sortSelect').addEventListener('change', (e) => {
    state.sort = e.target.value;
    renderList();
  });

  function filteredJobs() {
    const f = state.settings.filters;
    const list = state.jobs.filter((j) => matchesFilters(j, f) && matchesSearch(j, state.search));
    const by = {
      newest: (a, b) => Date.parse(b.postedAt) - Date.parse(a.postedAt),
      budget: (a, b) => sortValue(b) - sortValue(a),
      spent: (a, b) => ((b.client && b.client.totalSpent) || 0) - ((a.client && a.client.totalSpent) || 0),
      proposals: (a, b) => (a.proposals ?? 999) - (b.proposals ?? 999),
    }[state.sort];
    return list.sort(by);
  }

  // ---------- job list ----------
  function jobCard(job) {
    const c = job.client || {};
    return h('button', {
      type: 'button',
      class: `job ${job.id === state.selectedId ? 'selected' : ''}`,
      'data-id': job.id,
      onclick: () => selectJob(job.id),
    },
      h('div', { class: 'row1' },
        h('h3', null, isNew(job) ? h('span', { class: 'newpill' }, 'NEW') : null, job.title),
        h('span', { class: 'time' }, ago(job.postedAt))),
      h('div', { class: 'meta' },
        h('strong', null, budget(job)),
        job.experienceLevel ? h('span', null, levelName(job.experienceLevel)) : null,
        job.proposals != null ? h('span', null, `${job.proposals} proposals`) : null),
      h('div', { class: 'meta' },
        c.country ? h('span', null, `📍 ${c.country}`) : null,
        c.paymentVerified ? h('span', { class: 'ok' }, '✓ Payment verified') : h('span', { class: 'warn' }, 'Payment unverified'),
        c.totalSpent != null ? h('span', null, `${money(c.totalSpent)} spent`) : null,
        c.rating != null ? h('span', null, `★ ${c.rating.toFixed(1)}`) : null),
      h('div', null,
        (job.matchedKeywords || []).map((k) => h('span', { class: 'tag kw' }, k)),
        (job.skills || []).slice(0, 5).map((s) => h('span', { class: 'tag' }, s)))
    );
  }

  function renderList() {
    const list = filteredJobs();
    const shown = list.slice(0, state.visible);
    $('jobList').replaceChildren(
      ...(shown.length
        ? shown.map(jobCard)
        : [h('p', { class: 'muted', style: 'padding:20px;text-align:center' },
            state.jobs.length
              ? 'No jobs match your search and filters.'
              : state.settings.keywords.length
                ? 'Looking for jobs… results appear within a minute.'
                : 'No keywords yet. Type one in the "Add a keyword" box next to Keywords and press Enter.')])
    );
    $('countText').textContent = `Showing ${shown.length} of ${list.length} matching jobs (${state.jobs.length} total)`;
    $('showMore').hidden = list.length <= state.visible;
  }
  $('showMore').addEventListener('click', () => {
    state.visible += 150;
    renderList();
  });
  $('markRead').addEventListener('click', () => {
    readUntil = Date.now();
    lsSet(LS_KEY, String(readUntil));
    renderList();
  });

  // ---------- detail ----------
  function selectJob(id) {
    state.selectedId = id;
    history.replaceState(null, '', `#job=${encodeURIComponent(id)}`);
    document.querySelectorAll('.job.selected').forEach((el) => el.classList.remove('selected'));
    const card = document.querySelector(`.job[data-id="${CSS.escape(id)}"]`);
    if (card) card.classList.add('selected');
    renderDetail();
  }

  function fact(label, value) {
    return value == null || value === '' ? null : h('div', { class: 'fact' }, h('span', null, label), h('strong', null, value));
  }

  function renderDetail() {
    const box = $('detail');
    const job = state.jobs.find((j) => j.id === state.selectedId);
    if (!job) {
      box.classList.remove('open');
      box.replaceChildren(h('div', { class: 'empty muted' }, 'Select a job to see the full description and client details.'));
      return;
    }
    const c = job.client || {};
    const hireRate = c.totalPostedJobs ? `${Math.round((c.totalHires / c.totalPostedJobs) * 100)}%` : null;
    box.classList.add('open');
    box.replaceChildren(
      h('button', { type: 'button', class: 'btn back', onclick: () => { state.selectedId = null; history.replaceState(null, '', location.pathname); renderDetail(); } }, '← Back to jobs'),
      h('h2', null, job.title),
      h('div', { class: 'muted' }, `Posted ${ago(job.postedAt)} · ${new Date(job.postedAt).toLocaleString()}`,
        job.source === 'sample' ? ' · sample data' : ''),
      h('div', { class: 'actions' },
        job.url ? h('a', { class: 'btn primary', href: job.url, target: '_blank', rel: 'noopener noreferrer' }, 'Open on Upwork ↗') : null),
      h('div', { class: 'facts' },
        fact('Budget', budget(job)),
        fact('Job type', job.type === 'HOURLY' ? 'Hourly' : 'Fixed price'),
        fact('Experience', levelName(job.experienceLevel)),
        fact('Proposals', job.proposals != null ? String(job.proposals) : null),
        fact('Duration', job.duration),
        fact('Workload', job.engagement),
        fact('Category', job.category)),
      h('div', { class: 'section-title' }, 'Client'),
      h('div', { class: 'client' },
        h('div', { class: 'client-grid' },
          c.companyName ? h('div', null, h('span', null, 'Company'), c.companyName) : null,
          h('div', null, h('span', null, 'Location'), [c.city, c.country].filter(Boolean).join(', ') || 'Unknown'),
          h('div', null, h('span', null, 'Payment'), c.paymentVerified ? h('span', { class: 'ok' }, '✓ Verified') : h('span', { class: 'warn' }, 'Not verified')),
          h('div', null, h('span', null, 'Total spent'), c.totalSpent != null ? money(c.totalSpent) : '$0'),
          h('div', null, h('span', null, 'Hires / jobs posted'), `${c.totalHires || 0} / ${c.totalPostedJobs || 0}`),
          hireRate ? h('div', null, h('span', null, 'Hire rate'), hireRate) : null,
          h('div', null, h('span', null, 'Rating'), c.rating != null ? `★ ${c.rating.toFixed(1)} (${c.reviews || 0} reviews)` : 'No reviews yet'),
          c.timezone ? h('div', null, h('span', null, 'Timezone'), c.timezone) : null)),
      h('div', { class: 'section-title' }, 'Job description'),
      h('div', { class: 'description' }, job.description || '(No description)'),
      job.skills && job.skills.length ? h('div', { class: 'section-title' }, 'Skills') : null,
      h('div', null, (job.skills || []).map((s) => h('span', { class: 'tag' }, s))),
      job.matchedKeywords && job.matchedKeywords.length ? h('div', { class: 'section-title' }, 'Matched keywords') : null,
      h('div', null, (job.matchedKeywords || []).map((k) => h('span', { class: 'tag kw' }, k)))
    );
    box.scrollTop = 0;
  }

  // ---------- settings drawer ----------
  function openSettings() {
    renderSettings();
    $('settingsDrawer').hidden = false;
    $('drawerBackdrop').hidden = false;
  }
  function closeSettings() {
    $('settingsDrawer').hidden = true;
    $('drawerBackdrop').hidden = true;
  }
  $('settingsBtn').addEventListener('click', openSettings);
  $('closeSettings').addEventListener('click', closeSettings);
  $('drawerBackdrop').addEventListener('click', closeSettings);
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') closeSettings();
  });

  async function action(path, body, okMsg) {
    try {
      const data = await api(path, { method: 'POST', body: JSON.stringify(body || {}) });
      if (okMsg) showBanner(okMsg, 'ok');
      await loadState();
      renderSettings();
      return data;
    } catch (err) {
      showBanner(err.message, 'err');
    }
  }

  function renderSettings() {
    const u = state.upwork;
    const t = state.telegram;
    const s = state.status;

    const upworkCard = h('div', { class: 'card' },
      h('h4', null, 'Upwork connection'),
      u.source === 'sample' && !u.configured
        ? [
            h('p', null, 'Running on sample data. To get real jobs:'),
            h('ol', null,
              h('li', null, 'Get your API key approved at upwork.com/developer/keys/apply.'),
              h('li', null, 'Register this callback URL in the key settings: ', h('code', null, u.redirectUri)),
              h('li', null, 'Add UPWORK_CLIENT_ID and UPWORK_CLIENT_SECRET in Railway → Variables, then redeploy.'),
              h('li', null, 'Come back here and click Connect Upwork.')),
          ]
        : u.connected
          ? [
              h('p', { class: 'ok' }, '✓ Connected — live jobs every minute.'),
              h('div', { class: 'btnrow' }, h('button', { class: 'btn danger', type: 'button', onclick: () => action('/api/upwork/disconnect', null, 'Upwork disconnected.') }, 'Disconnect')),
            ]
          : [
              h('p', null, 'API key found. Connect your Upwork account to start receiving live jobs.'),
              h('p', { class: 'muted' }, 'Callback URL registered in Upwork must be: ', h('code', null, u.redirectUri)),
              h('div', { class: 'btnrow' }, h('a', { class: 'btn primary', href: '/auth/upwork' }, 'Connect Upwork')),
            ]
    );

    let tgBody;
    if (!t.enabled) {
      tgBody = [
        h('p', null, 'Telegram alerts are off. To turn them on:'),
        h('ol', null,
          h('li', null, 'In Telegram, message @BotFather → /newbot, and copy the token.'),
          h('li', null, 'Add TELEGRAM_BOT_TOKEN in Railway → Variables, then redeploy.')),
      ];
    } else if (!t.linked) {
      tgBody = [
        h('p', null, 'Connect your Telegram chat:'),
        h('ol', null,
          h('li', null, 'Open ', t.botUsername ? h('a', { href: `https://t.me/${t.botUsername}`, target: '_blank', rel: 'noopener noreferrer' }, `@${t.botUsername}`) : 'your bot', ' in Telegram.'),
          h('li', null, 'Send this message: ', h('span', { class: 'code big' }, `/link ${t.linkCode}`))),
        h('p', { class: 'muted' }, 'This page updates automatically once it is linked.'),
      ];
    } else {
      tgBody = [
        h('p', { class: 'ok' }, `✓ Linked${t.botUsername ? ` to @${t.botUsername}` : ''}. ${t.paused ? 'Alerts are PAUSED.' : 'Every new job that passes your filters is sent to Telegram.'}`),
        t.queued ? h('p', { class: 'muted' }, `${t.queued} alerts waiting to send.`) : null,
        h('div', { class: 'btnrow' },
          h('button', { class: 'btn', type: 'button', onclick: () => action('/api/telegram/test', null, 'Test message sent — check Telegram.') }, 'Send test message'),
          h('button', { class: 'btn', type: 'button', onclick: () => action('/api/telegram/pause', { paused: !t.paused }, t.paused ? 'Alerts resumed.' : 'Alerts paused.') }, t.paused ? 'Resume alerts' : 'Pause alerts'),
          t.lockedByEnv ? null : h('button', { class: 'btn danger', type: 'button', onclick: () => action('/api/telegram/unlink', null, 'Telegram unlinked.') }, 'Unlink')),
      ];
    }
    const tgCard = h('div', { class: 'card' }, h('h4', null, 'Telegram alerts'), tgBody,
      t.lastError ? h('p', { class: 'error' }, `Last error: ${t.lastError}`) : null);

    const statusCard = h('div', { class: 'card' },
      h('h4', null, 'Checker status'),
      h('p', null, `Checks every ${s.pollSeconds || 60} seconds. Last successful check: ${s.lastSuccessAt ? new Date(s.lastSuccessAt).toLocaleString() : 'never'}.`),
      h('p', null, `Keywords: ${state.settings.keywords.length}/${state.limits.maxKeywords}. Jobs stored: ${s.jobCount ?? state.jobs.length} (kept for 7 days).`),
      s.errors && s.errors.length ? h('p', { class: 'error' }, s.errors.join(' | ')) : null);

    $('settingsBody').replaceChildren(upworkCard, tgCard, statusCard);
  }

  // ---------- render all ----------
  let filtersFilled = false;
  function renderAll() {
    if (!filtersFilled) {
      fillFilterInputs();
      filtersFilled = true;
    }
    renderStatus();
    renderBanner();
    renderKeywords();
    renderList();
    renderDetail();
    if (!$('settingsDrawer').hidden) renderSettings();
  }

  // ---------- live updates ----------
  function connectEvents() {
    const es = new EventSource('/api/events');
    es.addEventListener('status', (e) => {
      state.status = JSON.parse(e.data);
      renderStatus();
      renderBanner();
    });
    es.addEventListener('jobs', () => loadState().catch(() => {}));
    es.onerror = () => {
      // The browser reconnects automatically; also verify the session is still valid.
      api('/api/state').catch(() => {});
    };
  }

  $('refreshBtn').addEventListener('click', () => api('/api/refresh', { method: 'POST' }).catch((e) => showBanner(e.message, 'err')));

  setInterval(renderStatus, 1000);
  setInterval(() => {
    // Refresh "x min ago" labels and pick up Telegram link changes.
    if (document.visibilityState === 'visible') loadState().catch(() => {});
  }, 30000);

  // Upwork OAuth result banner
  const qp = new URLSearchParams(location.search);
  if (qp.get('upwork') === 'connected') showBanner('Upwork connected! Live jobs will appear within a minute.', 'ok');
  if (qp.get('upwork') === 'error') showBanner(`Upwork connection failed: ${qp.get('reason') || 'unknown error'}`, 'err');
  if (qp.has('upwork')) history.replaceState(null, '', location.pathname + location.hash);

  const hashJob = location.hash.match(/^#job=(.+)$/);
  if (hashJob) state.selectedId = decodeURIComponent(hashJob[1]);

  loadState()
    .then(connectEvents)
    .catch((err) => showBanner(err.message, 'err'));
})();
