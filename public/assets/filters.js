// Shared by the server (Telegram alerts) and the browser (dashboard),
// so a job shown on the dashboard is exactly a job that gets alerted.
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.JobFilters = api;
})(typeof self !== 'undefined' ? self : this, function () {
  const EXPERIENCE_LEVELS = ['ENTRY', 'INTERMEDIATE', 'EXPERT'];

  const DEFAULT_FILTERS = {
    jobType: 'any', // any | hourly | fixed
    fixedMin: null,
    fixedMax: null,
    hourlyMin: null,
    hourlyMax: null,
    experience: [], // empty = any
    paymentVerifiedOnly: false,
    minClientSpent: null,
    minClientHires: null,
    minClientRating: null,
    maxProposals: null,
    postedWithinHours: null,
    countriesInclude: [],
    countriesExclude: [],
    excludeWords: [],
  };

  function num(v) {
    if (v === null || v === undefined || v === '') return null;
    const n = Number(v);
    return Number.isFinite(n) && n >= 0 ? n : null;
  }

  function list(v) {
    const arr = Array.isArray(v) ? v : typeof v === 'string' ? v.split(',') : [];
    return [...new Set(arr.map((s) => String(s).trim()).filter(Boolean))].slice(0, 50);
  }

  function normalizeFilters(f) {
    f = f || {};
    return {
      jobType: ['any', 'hourly', 'fixed'].includes(f.jobType) ? f.jobType : 'any',
      fixedMin: num(f.fixedMin),
      fixedMax: num(f.fixedMax),
      hourlyMin: num(f.hourlyMin),
      hourlyMax: num(f.hourlyMax),
      experience: list(f.experience)
        .map((s) => s.toUpperCase())
        .filter((s) => EXPERIENCE_LEVELS.includes(s)),
      paymentVerifiedOnly: Boolean(f.paymentVerifiedOnly),
      minClientSpent: num(f.minClientSpent),
      minClientHires: num(f.minClientHires),
      minClientRating: num(f.minClientRating),
      maxProposals: num(f.maxProposals),
      postedWithinHours: num(f.postedWithinHours),
      countriesInclude: list(f.countriesInclude),
      countriesExclude: list(f.countriesExclude),
      excludeWords: list(f.excludeWords),
    };
  }

  function lower(s) {
    return String(s || '').toLowerCase();
  }

  function haystack(job) {
    const c = job.client || {};
    return lower(
      [job.title, job.description, (job.skills || []).join(' '), job.category, c.country, c.city, c.companyName].join(' ')
    );
  }

  // Unknown values (e.g. a job with no budget listed) pass numeric filters,
  // so we never hide a job just because Upwork did not return a field.
  function matchesFilters(job, f, now) {
    now = now || Date.now();
    const c = job.client || {};

    if (f.jobType === 'hourly' && job.type !== 'HOURLY') return false;
    if (f.jobType === 'fixed' && job.type !== 'FIXED') return false;

    if (job.type === 'FIXED' && job.fixedBudget != null) {
      if (f.fixedMin != null && job.fixedBudget < f.fixedMin) return false;
      if (f.fixedMax != null && job.fixedBudget > f.fixedMax) return false;
    }
    if (job.type === 'HOURLY') {
      const lo = job.hourlyMin != null ? job.hourlyMin : job.hourlyMax;
      const hi = job.hourlyMax != null ? job.hourlyMax : job.hourlyMin;
      if (f.hourlyMin != null && hi != null && hi < f.hourlyMin) return false;
      if (f.hourlyMax != null && lo != null && lo > f.hourlyMax) return false;
    }

    if (f.experience.length && job.experienceLevel && !f.experience.includes(job.experienceLevel)) return false;
    if (f.paymentVerifiedOnly && !c.paymentVerified) return false;
    if (f.minClientSpent != null && (c.totalSpent || 0) < f.minClientSpent) return false;
    if (f.minClientHires != null && (c.totalHires || 0) < f.minClientHires) return false;
    if (f.minClientRating != null && c.rating != null && c.rating < f.minClientRating) return false;
    if (f.minClientRating != null && c.rating == null && f.minClientRating > 0) return false;
    if (f.maxProposals != null && job.proposals != null && job.proposals > f.maxProposals) return false;

    if (f.postedWithinHours != null) {
      const t = Date.parse(job.postedAt);
      if (t && now - t > f.postedWithinHours * 3600 * 1000) return false;
    }

    const country = lower(c.country);
    if (f.countriesInclude.length && !f.countriesInclude.some((x) => country === lower(x))) return false;
    if (f.countriesExclude.length && f.countriesExclude.some((x) => country === lower(x))) return false;

    if (f.excludeWords.length) {
      const text = haystack(job);
      if (f.excludeWords.some((w) => text.includes(lower(w)))) return false;
    }
    return true;
  }

  // Search bar: every word must appear; "-word" excludes; "quoted phrases" stay together.
  function matchesSearch(job, query) {
    const q = String(query || '').trim();
    if (!q) return true;
    const text = haystack(job);
    const tokens = q.match(/-?"[^"]+"|\S+/g) || [];
    return tokens.every((tok) => {
      const negative = tok.startsWith('-') && tok.length > 1;
      const term = lower((negative ? tok.slice(1) : tok).replace(/"/g, ''));
      if (!term) return true;
      return negative ? !text.includes(term) : text.includes(term);
    });
  }

  return { EXPERIENCE_LEVELS, DEFAULT_FILTERS, normalizeFilters, matchesFilters, matchesSearch };
});
