// Official Upwork API: OAuth2 (authorization code) + GraphQL job search.
const crypto = require('crypto');
const config = require('./config');
const store = require('./store');

const AUTH_URL = 'https://www.upwork.com/ab/account-security/oauth2/authorize';
const TOKEN_URL = 'https://www.upwork.com/api/v3/oauth2/token';
const GRAPHQL_URL = 'https://api.upwork.com/graphql';

// Field names follow Upwork's public GraphQL schema for marketplace job search.
// If Upwork renames a field, the error is shown on the dashboard (Settings → Upwork)
// and only this query needs to change.
const SEARCH_QUERY = `
query searchJobs($filter: MarketplaceJobPostingsSearchFilter, $searchType: MarketplaceJobPostingSearchType, $sort: [MarketplaceJobPostingSearchSortAttribute]) {
  marketplaceJobPostingsSearch(marketPlaceJobFilter: $filter, searchType: $searchType, sortAttributes: $sort) {
    totalCount
    edges {
      node {
        id
        ciphertext
        title
        description
        createdDateTime
        publishedDateTime
        experienceLevel
        duration
        durationLabel
        engagement
        category
        subcategory
        totalApplicants
        amount { rawValue currency displayValue }
        hourlyBudgetType
        hourlyBudgetMin { rawValue currency displayValue }
        hourlyBudgetMax { rawValue currency displayValue }
        skills { name prettyName }
        client {
          companyName
          totalHires
          totalPostedJobs
          totalReviews
          totalFeedback
          verificationStatus
          totalSpent { rawValue currency displayValue }
          location { city country timezone }
        }
      }
    }
  }
}`;

function isConnected() {
  return Boolean(store.secrets.upwork && store.secrets.upwork.refreshToken);
}

function newState() {
  return crypto.randomBytes(16).toString('hex');
}

function authorizeUrl(state) {
  const params = new URLSearchParams({
    response_type: 'code',
    client_id: config.upwork.clientId,
    redirect_uri: config.upwork.redirectUri,
    state,
  });
  return `${AUTH_URL}?${params}`;
}

async function tokenRequest(params) {
  const body = new URLSearchParams({
    ...params,
    client_id: config.upwork.clientId,
    client_secret: config.upwork.clientSecret,
  });
  const res = await fetch(TOKEN_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json' },
    body,
  });
  const text = await res.text();
  let data;
  try {
    data = JSON.parse(text);
  } catch {
    throw new Error(`Upwork token endpoint returned HTTP ${res.status}: ${text.slice(0, 200)}`);
  }
  if (!res.ok || data.error) {
    throw new Error(`Upwork token error: ${data.error_description || data.error || `HTTP ${res.status}`}`);
  }
  const prev = store.secrets.upwork || {};
  store.secrets.upwork = {
    accessToken: data.access_token,
    refreshToken: data.refresh_token || prev.refreshToken,
    expiresAt: Date.now() + (Number(data.expires_in) || 86400) * 1000,
    connectedAt: prev.connectedAt || new Date().toISOString(),
  };
  store.saveSecrets();
}

function exchangeCode(code) {
  return tokenRequest({ grant_type: 'authorization_code', code, redirect_uri: config.upwork.redirectUri });
}

function disconnect() {
  store.secrets.upwork = null;
  store.saveSecrets();
}

async function accessToken(forceRefresh) {
  const t = store.secrets.upwork;
  if (!t || !t.refreshToken) throw new Error('Upwork is not connected. Open Settings → Connect Upwork.');
  if (forceRefresh || !t.accessToken || Date.now() > t.expiresAt - 120000) {
    try {
      await tokenRequest({ grant_type: 'refresh_token', refresh_token: t.refreshToken });
    } catch (err) {
      if (/invalid_grant/i.test(err.message)) {
        disconnect();
        throw new Error('Upwork login expired. Open Settings → Connect Upwork again.');
      }
      throw err;
    }
  }
  return store.secrets.upwork.accessToken;
}

async function graphql(query, variables, retried) {
  const token = await accessToken(false);
  const res = await fetch(GRAPHQL_URL, {
    method: 'POST',
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json', Accept: 'application/json' },
    body: JSON.stringify({ query, variables }),
  });
  if (res.status === 401 && !retried) {
    await accessToken(true);
    return graphql(query, variables, true);
  }
  if (res.status === 429) throw new Error('Upwork rate limit reached; will retry next cycle.');
  const text = await res.text();
  let data;
  try {
    data = JSON.parse(text);
  } catch {
    throw new Error(`Upwork API returned HTTP ${res.status}: ${text.slice(0, 200)}`);
  }
  if (data.errors && data.errors.length) {
    throw new Error(`Upwork API: ${data.errors.map((e) => e.message).join('; ')}`);
  }
  return data.data;
}

function money(m) {
  if (!m) return null;
  const n = Number(m.rawValue);
  return Number.isFinite(n) && n > 0 ? n : null;
}

function normalize(node) {
  const c = node.client || {};
  const hourlyMin = money(node.hourlyBudgetMin);
  const hourlyMax = money(node.hourlyBudgetMax);
  const fixed = money(node.amount);
  const isHourly = hourlyMin != null || hourlyMax != null || /hourly/i.test(String(node.hourlyBudgetType || ''));
  const cipher = node.ciphertext || '';
  const level = String(node.experienceLevel || '').toUpperCase();
  return {
    id: String(node.id || cipher),
    source: 'upwork',
    title: node.title || '(untitled)',
    description: node.description || '',
    url: cipher ? `https://www.upwork.com/jobs/${cipher.startsWith('~') ? cipher : `~${cipher}`}` : null,
    postedAt: node.publishedDateTime || node.createdDateTime || new Date().toISOString(),
    type: isHourly ? 'HOURLY' : 'FIXED',
    fixedBudget: isHourly ? null : fixed,
    hourlyMin,
    hourlyMax,
    currency: (node.amount && node.amount.currency) || 'USD',
    experienceLevel: ['ENTRY', 'INTERMEDIATE', 'EXPERT'].find((l) => level.includes(l)) || null,
    duration: node.durationLabel || node.duration || null,
    engagement: node.engagement || null,
    category: [node.category, node.subcategory].filter(Boolean).join(' › ') || null,
    skills: (node.skills || []).map((s) => s.prettyName || s.name).filter(Boolean),
    proposals: Number.isFinite(Number(node.totalApplicants)) ? Number(node.totalApplicants) : null,
    client: {
      companyName: c.companyName || null,
      country: (c.location && c.location.country) || null,
      city: (c.location && c.location.city) || null,
      timezone: (c.location && c.location.timezone) || null,
      paymentVerified: String(c.verificationStatus || '').toUpperCase() === 'VERIFIED',
      totalSpent: money(c.totalSpent),
      totalHires: Number(c.totalHires) || 0,
      totalPostedJobs: Number(c.totalPostedJobs) || 0,
      rating: Number(c.totalFeedback) > 0 ? Number(c.totalFeedback) : null,
      reviews: Number(c.totalReviews) || 0,
    },
  };
}

async function search(keyword) {
  const data = await graphql(SEARCH_QUERY, {
    filter: { searchExpression_eq: keyword, pagination_eq: { after: '0', first: 50 } },
    searchType: 'USER_JOBS_SEARCH',
    sort: [{ field: 'RECENCY' }],
  });
  const edges = (data && data.marketplaceJobPostingsSearch && data.marketplaceJobPostingsSearch.edges) || [];
  return edges.map((e) => normalize(e.node)).filter((j) => j.id);
}

module.exports = { isConnected, newState, authorizeUrl, exchangeCode, disconnect, search };
