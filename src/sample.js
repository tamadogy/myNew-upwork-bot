// Realistic sample jobs so the dashboard and Telegram alerts can be tested
// before the Upwork API key is approved. A few new jobs appear every minute.
const crypto = require('crypto');

const TITLES = [
  'Experienced {kw} specialist needed for ongoing project',
  '{kw} expert needed — quick turnaround',
  'Long-term {kw} freelancer for growing startup',
  'Help needed with {kw} (urgent)',
  'Senior {kw} professional for agency clients',
  '{kw} for YouTube channel — weekly videos',
  'Looking for a reliable {kw} partner',
  'Fix and improve our existing {kw} work',
];

const INTROS = [
  'We are a small team looking for someone who can start this week.',
  'I run an online business and need help scaling our content.',
  'Our agency has more work than we can handle and we need an extra pair of hands.',
  'This is a short project with potential for a long-term relationship.',
];

const DETAILS = [
  'You will work directly with our project manager and deliver in milestones.',
  'Please include examples of similar work in your proposal.',
  'Clear communication and meeting deadlines are more important than the lowest price.',
  'We use Slack and Google Drive. Weekly check-in calls are expected.',
  'Bonus if you have experience with automation and AI tools.',
];

const COUNTRIES = [
  ['United States', 'New York'],
  ['United States', 'Austin'],
  ['United Kingdom', 'London'],
  ['Canada', 'Toronto'],
  ['Australia', 'Sydney'],
  ['Germany', 'Berlin'],
  ['Netherlands', 'Amsterdam'],
  ['United Arab Emirates', 'Dubai'],
  ['Singapore', 'Singapore'],
  ['India', 'Bengaluru'],
];

const EXTRA_SKILLS = ['Communication', 'Project Management', 'Automation', 'English', 'Content Creation', 'API', 'Design', 'Research'];
const DURATIONS = ['Less than 1 month', '1 to 3 months', '3 to 6 months', 'More than 6 months'];
const LEVELS = ['ENTRY', 'INTERMEDIATE', 'EXPERT'];
const COMPANIES = [null, 'Brightline Media', 'Northwind Labs', 'Atlas Digital', 'Kestrel Studio', null];

const pick = (arr) => arr[Math.floor(Math.random() * arr.length)];
const rand = (min, max) => Math.round(min + Math.random() * (max - min));
const titleCase = (s) => s.replace(/\b\w/g, (c) => c.toUpperCase());

function makeJob(keyword, postedAt) {
  const [country, city] = pick(COUNTRIES);
  const hourly = Math.random() < 0.5;
  const hourlyMin = rand(10, 45);
  const verified = Math.random() < 0.75;
  const hires = verified ? rand(0, 120) : rand(0, 3);
  const kw = titleCase(keyword);
  return {
    id: `sample-${crypto.randomBytes(6).toString('hex')}`,
    source: 'sample',
    title: pick(TITLES).replace('{kw}', kw),
    description: [
      pick(INTROS),
      `We need help with ${keyword}. The work includes planning, execution and a short handover at the end.`,
      pick(DETAILS),
      pick(DETAILS),
      'This is SAMPLE DATA generated for testing. Real jobs appear once Upwork is connected.',
    ].join('\n\n'),
    url: `https://www.upwork.com/nx/search/jobs/?q=${encodeURIComponent(keyword)}`,
    postedAt: new Date(postedAt).toISOString(),
    type: hourly ? 'HOURLY' : 'FIXED',
    fixedBudget: hourly ? null : pick([50, 100, 150, 250, 400, 500, 800, 1200, 2500, 5000]),
    hourlyMin: hourly ? hourlyMin : null,
    hourlyMax: hourly ? hourlyMin + rand(5, 40) : null,
    currency: 'USD',
    experienceLevel: pick(LEVELS),
    duration: pick(DURATIONS),
    engagement: hourly ? pick(['Less than 30 hrs/week', 'More than 30 hrs/week']) : null,
    category: 'Sample › Testing',
    skills: [kw, pick(EXTRA_SKILLS), pick(EXTRA_SKILLS)].filter((v, i, a) => a.indexOf(v) === i),
    proposals: pick([0, 2, 4, 8, 12, 18, 25, 40, 55]),
    client: {
      companyName: pick(COMPANIES),
      country,
      city,
      timezone: null,
      paymentVerified: verified,
      totalSpent: verified ? pick([0, 250, 1200, 5400, 18000, 72000, 250000]) : 0,
      totalHires: hires,
      totalPostedJobs: hires + rand(1, 25),
      rating: hires > 0 ? Math.round((3.8 + Math.random() * 1.2) * 10) / 10 : null,
      reviews: hires > 0 ? rand(1, hires) : 0,
    },
  };
}

const pools = new Map();

async function search(keyword) {
  const key = keyword.toLowerCase();
  const now = Date.now();
  let pool = pools.get(key);
  if (!pool) {
    pool = Array.from({ length: 12 }, () => makeJob(keyword, now - rand(5, 24 * 60) * 60000));
    pools.set(key, pool);
  } else if (Math.random() < 0.55) {
    const count = rand(1, 2);
    for (let i = 0; i < count; i++) pool.push(makeJob(keyword, now - rand(0, 50) * 1000));
  }
  pool.sort((a, b) => Date.parse(b.postedAt) - Date.parse(a.postedAt));
  pool.length = Math.min(pool.length, 50);
  return pool.map((j) => JSON.parse(JSON.stringify(j)));
}

module.exports = { search };
