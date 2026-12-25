# Telegram Channel Forwarder (Userbot)

An MTProto userbot built with TypeScript and `teleproto` that forwards or copies **new** and **existing** messages (text, images, videos, files, and media albums) from any Telegram channel or group you have joined to another channel, group, or bot, even without admin access in the source chat.

## What You Need Before Running

1. **A Telegram user account** that has joined the source channel/group (a separate account is recommended so your main account stays safe from rate limits).
2. **`TELEGRAM_API_ID` and `TELEGRAM_API_HASH`:**
   - Sign in at https://my.telegram.org
   - Open **API development tools** and create an app (any name/short name).
   - Copy the numeric `App api_id` and the `App api_hash` string.
3. **Target destination access:**
   - **Another channel/group:** Join it and make sure your account has permission to post there.
   - **Another bot:** Open the bot in Telegram once and click **Start** so your account can send messages to it.
   - **Saved Messages:** Use `"me"` as `TARGET_CHAT`.
4. **Node.js 22+** (already installed here: Node.js 24).

## Quick Setup

1. Install dependencies and build:
   ```bash
   npm install
   npm run build
   ```
2. Create your `.env` file from the template:
   ```powershell
   Copy-Item .env.example .env
   ```
3. Fill in `TELEGRAM_API_ID` and `TELEGRAM_API_HASH` inside `.env`.
4. Log in once to save your local session in `.telegram-session`:
   ```bash
   npm run login
   ```
   Enter your phone number (with country code), the OTP code Telegram sends you, and your 2FA password if enabled.
5. List your joined chats to grab exact numeric IDs or `@usernames`:
   ```bash
   npm run list-chats
   ```
6. Update `SOURCE_CHAT` and `TARGET_CHAT` in `.env`, then test safely with `DRY_RUN=true`:
   ```bash
   npm start
   ```
7. When the logs look right, set `DRY_RUN=false` and run `npm start` again.

## Key `.env` Options

| Variable | Default | Purpose |
| --- | --- | --- |
| `FORWARD_MODE` | `forward` | `forward` keeps the "Forwarded from" header; `copy` sends cleanly without it (`dropAuthor: true`). |
| `MESSAGE_FILTER` | `all` | `all` forwards text and media; `media_only` forwards only photos, videos, files, audio, and voice notes. |
| `BACKFILL_EXISTING` | `false` | Set `true` to forward existing message history (oldest to newest) before staying live. |
| `BACKFILL_START_MESSAGE_ID` | `0` | Start backfill after this message ID (`0` starts from beginning or saved checkpoint). |
| `BACKFILL_LIMIT` | `0` | Maximum messages to backfill per run (`0` means no limit). |
| `FORWARD_DELAY_MS` | `1500` | Delay between forwarded batches to reduce Telegram rate-limit hits. |
| `ALBUM_WAIT_MS` | `1200` | Brief debounce window so live media albums stay grouped. |
| `CHECKPOINT_FILE` | `state/checkpoint.json` | Saves the last processed message ID atomically so restarts never duplicate messages. |
| `DRY_RUN` | `false` | Logs matching batches without actually sending anything. |

## Scripts

- `npm run build` compiles TypeScript to `dist/`.
- `npm run typecheck` checks strict TypeScript types.
- `npm test` runs unit tests with Node's built-in test runner.
- `npm run login` creates and saves your Telegram session locally.
- `npm run list-chats` prints all joined chats with their IDs and usernames.
- `npm run test-forward -- 2` forwards the latest 2 matching messages without modifying `state/checkpoint.json` (append `--dry-run` to preview first).
- `npm start` runs optional backfill and then listens continuously for new messages.

## Safety Notes

- Never commit or share `.env`, `.telegram-session`, or `state/`. All three are listed in `.gitignore`.
- The forwarder honors Telegram's content protection (`noforwards`) and logs a warning instead of attempting to bypass restrictions.
- For large history backfills, keep `FORWARD_DELAY_MS` at `1500` ms or higher. Telegram `FloodWait` responses are retried automatically up to the safety cap.
