# Telegram Forwarder Studio

[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](LICENSE)
[![Node.js](https://img.shields.io/badge/Node.js-22%2B-339933.svg)](https://nodejs.org)
[![TypeScript](https://img.shields.io/badge/TypeScript-5.8-3178C6.svg)](https://www.typescriptlang.org)

An open-source Telegram channel and group forwarder with a **no-code local Web Dashboard**, **multi-route rules**, **granular media/keyword filters**, **history backfill**, and **safe rate-limit protection**.

Built with TypeScript, [`teleproto`](https://www.npmjs.com/package/teleproto) (the actively maintained MTProto client successor to GramJS), and [`zod`](https://zod.dev) with **zero extra runtime dependencies**.

![Telegram Forwarder Studio Demo (Public Channels Sandbox)](docs/demo/dashboard-demo.gif)

> **Demo note:** The animation above runs in isolated **Public Channel Demo** mode (`npm run dashboard:demo`) using only public example channels (`@telegram`, `@durov`). No real Telegram account or private channel is connected.

---

## Features

- **No-Code Web Dashboard (`127.0.0.1:4040`):**
  - Enter API credentials, complete Telegram OTP + optional 2FA login right in your browser, and browse joined chats with an autocomplete picker.
  - Create, edit, enable, pause, resume, stop, reset, and delete forwarding routes with zero `.env` editing.
  - One-click **Test Last 2** smoke test button and **Live Activity Log** with automatic secret redaction.
- **No Source Admin Required:** Uses MTProto (your joined user account), so you can forward new or existing posts from channels/groups you have joined (as long as the channel allows forwarding).
- **Multi-Route Engine:** Run multiple source-to-target rules in parallel over a single Telegram connection.
- **Forward or Clean Copy:** Keep the "Forwarded from" header (`forward`) or send cleanly without it (`copy`).
- **Granular Filters:** Toggle plain text, filter by media type (`photo`, `video`, `document`, `audio`, `voice`, `animation`, `sticker`), include/exclude keywords, and skip already-forwarded posts.
- **History Backfill + Albums + Batch Packing:** Walks history oldest-to-newest, keeps media albums (up to 10 items) intact, and packs consecutive single messages into fewer API calls.
- **Rate-Limit & Crash Safety:** Built-in pacing delay, bounded `FloodWait` retry on both history fetch and forwarding, atomic checkpoints bound to source/target chats, and graceful shutdown.
- **Docker Ready:** Multi-stage `Dockerfile` and `docker-compose.yml` with `/health` check and non-root runtime user.

---

## Try the Dashboard in 10 Seconds (No Credentials Needed)

```bash
git clone https://github.com/PatelDeepB/telegram-channel-forwarder.git
cd telegram-channel-forwarder
npm install
npm run build
npm run dashboard:demo
```

Open **http://127.0.0.1:4040** to explore the full Dashboard with safe public-channel sample data.

---

## Easy Setup Guide (Non-Tech Users, Web Dashboard)

### Prerequisites
- Install **Node.js 22 or newer** from [https://nodejs.org](https://nodejs.org).
- Have a Telegram account that has already joined the channel or group you want to forward from. (Using a dedicated secondary account is recommended.)

### Step 1: Get Your Free Telegram API Keys
1. Open [https://my.telegram.org](https://my.telegram.org) and sign in with your Telegram phone number.
2. Click **API development tools**.
3. Create an app (any title and short name work).
4. Copy the numeric **App api_id** and the **App api_hash** string.

### Step 2: Launch the Dashboard
```bash
npm install
npm run build
npm run dashboard
```
Open **http://127.0.0.1:4040** in your browser.

### Step 3: Connect Telegram in the Browser
1. Under **Step 1: API Credentials**, paste your `API ID` and `API Hash`, then click **Save API Keys**.
2. Under **Step 2: Sign In With Telegram**, enter your phone number with country code (for example `+15551234567`) and click **Send Login Code**.
3. Enter the OTP code Telegram sends you (and your 2FA password if prompted), then click **Verify & Connect**.
4. Click **Refresh Chats** to load your joined channels, groups, bots, and **Saved Messages (`me`)**.

### Step 4: Create and Test Your First Route
1. Click **+ New Route**.
2. Pick a **Source Channel or Group** and a **Target** (`me` sends to your Saved Messages; for another bot, open that bot in Telegram once and click **Start** first).
3. Keep **Dry Run (preview only)** checked for your first check, or uncheck it to send for real.
4. Click **Save Route**, then click **Test Last 2** to smoke-test the last 2 matching messages safely without altering checkpoints.
5. When everything looks good, click **Start**.

---

## Alternative: CLI / Headless Mode

If you prefer running without the browser Dashboard:

1. Copy `.env.example` to `.env` (or `routes.example.json` to `data/routes.json` for multiple routes):
   ```powershell
   Copy-Item .env.example .env
   ```
2. Fill in `TELEGRAM_API_ID` and `TELEGRAM_API_HASH` inside `.env`.
3. Log in once:
   ```bash
   npm run login
   ```
4. List your joined chats to find exact IDs or `@usernames`:
   ```bash
   npm run list-chats
   ```
5. Smoke-test the latest 2 messages (does not modify `state/checkpoint.json`):
   ```bash
   npm run test-forward -- 2 --dry-run
   npm run test-forward -- 2
   ```
6. Start continuous forwarding:
   ```bash
   npm start
   ```

---

## Docker Self-Hosting

```bash
docker compose up -d --build
```
The dashboard listens on `http://127.0.0.1:4040` by default, stores sessions and routes in `./data`, stores checkpoints in `./state`, and exposes `/health` for monitoring.

---

## Architecture

```mermaid
flowchart LR
  UI["Web Dashboard (public/)"] --> HTTP["dashboard-http.ts (/api/v1/* + /health)"]
  HTTP --> RM["RouteManager (src/route-manager.ts)"]
  CLI["Headless CLI (src/index.ts)"] --> MF["MessageForwarder (src/message-forwarder.ts)"]
  RM --> MF
  MF --> Filter["Filters & Album Grouper"]
  MF --> CP["Atomic Checkpoint Store"]
  MF --> GW["TeleprotoForwardGateway"]
  GW --> TG["Telegram MTProto API"]
```

---

## Rate Limits & Account Safety

Telegram does not publish exact fixed MTProto limits for user accounts. Limits are dynamic based on account age, volume, and destination type.

| Scenario | Recommended Delay (`FORWARD_DELAY_MS`) | Recommended `BACKFILL_LIMIT` |
| --- | --- | --- |
| Live watching only | `1500` ms | `0` |
| Backfill 100 to 500 messages | `2000` to `3000` ms | `200` |
| Backfill 1,000+ messages | `3000` to `5000` ms | `300` to `500` per run |

- Forwarding happens **server-side** (videos are not downloaded and re-uploaded on your machine).
- When Telegram returns `FLOOD_WAIT_X`, this tool pauses `X + 1` seconds and retries automatically (up to 5 attempts, safety cap of 600 seconds).
- If a channel enables **Restrict saving content (`noforwards`)**, Telegram blocks forwarding at the server level; this project logs a warning and skips instead of trying to bypass restrictions.

---

## Troubleshooting & FAQ

- **How do I forward to Saved Messages?** Use `me` (without `@`). `@me` is invalid.
- **Why can I not see a private channel by username?** Private channels do not have public usernames. Click **Refresh Chats** in the Dashboard or run `npm run list-chats` and use the numeric ID (for example `-1001234567890`).
- **Can I forward to another bot?** Yes, because MTProto runs as a user account. Open the target bot once in Telegram and click **Start** first.
- **Checkpoint mismatch error after changing chats?** Delete that route's file under `state/` or click **Reset** on the route card in the Dashboard.
- **GitHub Actions CI template?** A ready-to-use workflow is located at [docs/ci-workflow.example.yml](docs/ci-workflow.example.yml); copy it to `.github/workflows/ci.yml` to enable automated checks.

---

## Scripts

| Command | Description |
| --- | --- |
| `npm run dashboard` | Start local Web Dashboard on `http://127.0.0.1:4040` |
| `npm run dashboard:demo` | Launch isolated public-channel demo sandbox (no login required) |
| `npm run login` | Interactive CLI login saving `.telegram-session` |
| `npm run list-chats` | Print joined channels, groups, bots, and numeric IDs |
| `npm run test-forward -- 2` | Smoke-test the latest 2 messages without touching checkpoints |
| `npm start` | Run headless forwarder (`data/routes.json` or `.env`) |
| `npm run typecheck` | Run strict TypeScript type checking |
| `npm run build` | Compile TypeScript into `dist/` |
| `npm test` | Run unit tests via Node's built-in test runner |

---

## Responsible Use & Security

- Read [SECURITY.md](SECURITY.md) before deploying or exposing any port. Never commit `.env`, `.telegram-session`, `data/`, or `state/`.
- Respect Telegram's Terms of Service, copyright, and channel owner settings (`noforwards`). Only forward content you have permission to redistribute or archive for personal use.

## Contributing & License

Contributions are welcome! See [CONTRIBUTING.md](CONTRIBUTING.md). Licensed under the [MIT License](LICENSE).
