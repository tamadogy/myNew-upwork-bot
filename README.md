# Upwork Job Radar

A private dashboard that checks Upwork every minute for jobs matching your keywords, with:

- **Editable keywords**, added and removed right on the dashboard
- **Search bar**: all words must match, `-word` excludes a word, and `"quoted phrase"` matches a whole phrase
- **Filters**: job type, fixed budget, hourly rate, experience level, payment verified, client spend, hires, rating, proposals, posting age, countries (include or exclude), and excluded words
- **Job list** with budget, level, proposals, client country, payment status, client spend and rating
- **Job details** with the full description, client info (company, location, spend, hires, hire rate, rating) and an *Open on Upwork* button
- **Live updates**: the page refreshes on its own after each check
- **Telegram alerts** for every new job that passes your filters
- **Password login**, so only you can see it

Until Upwork is connected, it runs on **sample data** so everything can be tested. For real jobs you
can either read Upwork's **job-alert emails** (no API key needed — see below) or connect the
**official Upwork API** once your key is approved.

---

## Deploy for free: Render + MongoDB Atlas + UptimeRobot (no card)

Render's free web service sleeps after 15 minutes without visitors and wipes its disk on restart. So:
**MongoDB Atlas** (free M0) stores the data, and **UptimeRobot** (free) visits `/healthz` every 5 minutes to keep it awake.

### 1. MongoDB Atlas
1. Sign up at mongodb.com/atlas → create a **free M0** cluster.
2. **Database Access** → add a database user (username + password, letters and numbers only).
3. **Network Access** → Add IP Address → **Allow access from anywhere** (`0.0.0.0/0`). Render has no fixed IP.
4. **Connect → Drivers** → copy the connection string and put your DB user's password into it:
   `mongodb+srv://USER:PASSWORD@cluster0.xxxxx.mongodb.net/?retryWrites=true&w=majority`

### 2. Render
1. Sign up at render.com with GitHub → **New → Web Service** → pick `myNew-upwork-bot`.
2. Language **Node**, Build command `npm ci --omit=dev`, Start command `npm start`, Instance type **Free**.
3. **Environment variables:**

   | Variable | Value |
   |---|---|
   | `MONGODB_URI` | the Atlas connection string |
   | `DASHBOARD_USER` | your login name, e.g. `admin` |
   | `DASHBOARD_PASSWORD` | a long password, used only for this dashboard |
   | `TELEGRAM_BOT_TOKEN` | token from @BotFather (optional) |
   | `EMAIL_USER` / `EMAIL_PASSWORD` | inbox + Gmail App Password, for real jobs without an API key (see below) |
   | `UPWORK_CLIENT_ID` / `UPWORK_CLIENT_SECRET` | once your Upwork key is approved |

4. Click **Deploy**. Your address is shown at the top, e.g. `https://upwork-job-radar.onrender.com`.

### 3. UptimeRobot
Sign up at uptimerobot.com → **New monitor** → type **HTTP(s)**, URL `https://<your-render-address>/healthz`, interval **5 minutes**.

## Deploy on Railway (paid, $5/month)

1. **New service:** open your Railway project and choose **New → GitHub Repo → `myNew-upwork-bot`**.
2. **Variables** (Service → Variables):

   | Variable | Value |
   |---|---|
   | `DASHBOARD_USER` | your login name, e.g. `admin` |
   | `DASHBOARD_PASSWORD` | a long password, used only for this dashboard |
   | `SESSION_SECRET` | a long random string (64+ characters) |
   | `DATA_DIR` | `/data` |
   | `TELEGRAM_BOT_TOKEN` | token from @BotFather (optional) |
   | `UPWORK_CLIENT_ID` | from Upwork once your key is approved |
   | `UPWORK_CLIENT_SECRET` | from Upwork once your key is approved |

3. **Volume:** go to Service → Settings → Volumes, add a volume, and set its mount path to `/data`. This keeps your keywords, filters, Upwork login and Telegram link across redeploys.
4. **Domain:** go to Service → Settings → Networking → **Generate Domain**. Your dashboard address will be `https://<that-domain>`.
5. Open the domain and log in.

## Connect Telegram

1. In Telegram, message **@BotFather** → `/newbot` → copy the token into `TELEGRAM_BOT_TOKEN`, then redeploy.
2. Open the dashboard → **Settings → Telegram alerts** and follow the steps: open your bot and send it `/link CODE`.
3. Bot commands: `/status`, `/pause`, `/resume`, `/unlink`.

The first check for a newly added keyword stores the jobs already posted without alerting you, so you don't get 50 messages at once. After that, every new job that passes your filters is sent.

## Get real jobs without the API key: email alerts

Upwork's API key needs approval (days to weeks). Meanwhile, Upwork will **email you job alerts**
for your saved searches, and this bot can read those emails and show the jobs — no key, no login,
no scraping. This is the same approach paid tools use so they can say "no Upwork credentials needed".

### 1. Turn on Upwork job alerts
1. Log into Upwork and search for a keyword you want (e.g. `AI automation`).
2. Click **Save search** and enable **email notifications** (choose **Instant** if offered).
3. Repeat for each keyword. The alerts arrive at your Upwork account email.

### 2. Create a Gmail App Password (if alerts go to a Gmail inbox)
An App Password is a 16-character code just for this app — not your real Google password, and
revocable anytime.
1. Open https://myaccount.google.com/security and turn on **2-Step Verification**.
2. Open https://myaccount.google.com/apppasswords → name it `upwork bot` → **Create**.
3. Copy the 16-character code (looks like `abcd efgh ijkl mnop`).

### 3. Add it in Render → Environment
| Variable | Value |
|---|---|
| `EMAIL_USER` | the inbox address, e.g. `you@gmail.com` |
| `EMAIL_PASSWORD` | the 16-char App Password (no spaces needed, but spaces are fine) |

Save; Render redeploys. The badge switches from **SAMPLE DATA** to live email-sourced jobs.
For a non-Gmail inbox, also set `EMAIL_HOST` (and `EMAIL_PORT`/`EMAIL_SECURE` if needed).

**Note:** email alerts are as fast as Upwork sends them (often minutes), not every minute like the
API. The first check loads recent jobs without alerting; after that, each new job that passes your
filters is sent to Telegram.

## Connect Upwork (when the API key is approved)

1. In your Upwork API key settings, set the **callback URL** to `https://<your-domain>/callback`.
2. Add `UPWORK_CLIENT_ID` and `UPWORK_CLIENT_SECRET` to Railway Variables and redeploy.
3. Open the dashboard → **Settings → Connect Upwork** and approve access.
4. The badge switches from **SAMPLE DATA** to **LIVE**.

## Run locally

```bash
npm install
cp .env.example .env   # set DASHBOARD_PASSWORD
npm start              # http://localhost:3000
```

Don't run a local copy and the Railway copy with the **same Telegram token** at the same time. Telegram only allows one of them to receive messages.

## Project layout

```
src/server.js     web server, login, API, Upwork OAuth, live events
src/poller.js     checks Upwork every minute, stores jobs, sends alerts
src/upwork.js     official Upwork API (OAuth2 + GraphQL job search)
src/sample.js     sample jobs for testing
src/telegram.js   Telegram bot (alerts + /link, /status, /pause, /resume)
src/store.js      storage: MongoDB (MONGODB_URI) or JSON files in DATA_DIR
src/auth.js       password login + signed session cookie
public/           dashboard (HTML, CSS, JS); filters.js is shared with the server
```
