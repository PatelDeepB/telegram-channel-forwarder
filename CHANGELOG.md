# Changelog

All notable files and changes in this project are tracked here.

## 2026-12-25 - Initial Userbot Forwarder

- Created `package.json`, `tsconfig.json`, `tsconfig.test.json`, `.gitignore`, and `.env.example`.
- Replaced deprecated `telegram` (GramJS) with actively maintained `teleproto` (`^1.237.1`) and upgraded `zod` to `^4.6.7` so `npm audit --omit=dev` reports 0 vulnerabilities.
- Added `src/errors.ts` with typed domain error classes.
- Added `src/types.ts` with strict domain types, branded `MessageId`, and `ForwardGateway` interface.
- Added `src/logger.ts` with structured JSON logging and sensitive key redaction.
- Added `src/config.ts` with Zod boundary validation and native `.env` loading.
- Added `src/flood-wait.ts` with Telegram `FloodWait` extraction and bounded retries.
- Added `src/checkpoint-store.ts` with atomic JSON checkpoint persistence.
- Added `src/session-store.ts` for local `.telegram-session` storage.
- Added `src/message-filter.ts` for service, content-protection, and media filtering.
- Added `src/album-grouper.ts` for grouping Telegram media albums (up to 10 items per batch).
- Added `src/message-forwarder.ts` for history backfill, live album buffering, deduplication, dry-run mode, and serialized sends.
- Added `src/telegram-gateway.ts` implementing `ForwardGateway` via `teleproto` with server-side forwarding/copying and `noforwards` detection.
- Added `src/auth-prompt.ts` (`npm run login`), `src/list-chats.ts` (`npm run list-chats`), and `src/index.ts` (`npm start`) entrypoints.
- Added unit tests under `tests/` (`config`, `album-grouper`, `checkpoint-store`, `flood-wait`, `message-filter`, `message-forwarder`).
- Added `README.md` with setup instructions, required credentials, and `.env` reference.
- Fixed Zod v4 `.default()` typed output values in `src/config.ts` and async `onError` return type in `src/auth-prompt.ts`.
- Extracted `splitTrailingAlbum` and `AlbumDebounceBuffer` into `src/album-grouper.ts` and deferred live messages during backfill in `src/message-forwarder.ts` to eliminate a backfill/live checkpoint race condition.
- Moved `partitionEligibleMessages` into `src/message-filter.ts` so every source file remains under 300 lines.
- Extracted pure mapping helpers into `src/telegram-mappers.ts`, added `fetchLatestMessages` to `src/telegram-gateway.ts`, and added `src/test-forward.ts` (`npm run test-forward -- [count] [--dry-run]`) with unit tests in `tests/test-forward-args.test.ts`.
- Fixed `TARGET_CHAT=@me` to `TARGET_CHAT=me` in `.env` so Saved Messages resolves correctly in MTProto.

## 2026-12-25 - Phase 1: Reliability, Multi-Route Engine, and Open-Source Essentials

- Added `src/routes-store.ts` and `routes.example.json` supporting multiple forwarding routes with Zod v4 validation and atomic persistence.
- Upgraded `src/message-filter.ts` and `src/telegram-mappers.ts` with granular media-type detection (`photo`, `video`, `document`, `audio`, `voice`, `animation`, `sticker`), include/exclude keywords, `includeText`, and `skipForwarded`.
- Added `packForwardChunks` to `src/album-grouper.ts` for bulk backfill batching, plus an `onError` callback on `AlbumDebounceBuffer`.
- Hardened `src/checkpoint-store.ts` with `sourceChat`/`targetChat` bindings to prevent reusing stale cursors across different chat pairs.
- Upgraded `src/message-forwarder.ts` to retry `FloodWait` on `fetchHistoryBatch`, expose `pause`/`resume`/`getStatus`, and handle per-route stats.
- Added `createSharedRouteGateway` to `src/telegram-gateway.ts` so multiple routes share one MTProto connection, and updated `src/index.ts`.
- Added `redactSensitiveFields` export and `onEntry` listener hook to `src/logger.ts`.
- Added `LICENSE` (MIT), `CONTRIBUTING.md`, `SECURITY.md`, `.github/workflows/ci.yml`, issue templates, and updated `.gitignore`.
- Expanded unit tests (`logger`, `routes-store`, `telegram-mappers`, `album-grouper`, `checkpoint-store`, `message-filter`, `message-forwarder`).

## 2026-12-25 - Phase 2: Local Web Dashboard, In-Browser Login, Demo Mode, and Docker

- Added `src/env-writer.ts` for safe atomic `.env` updates preserving comments.
- Added `src/log-buffer.ts` storing bounded redacted log entries for the UI viewer.
- Added `src/auth-session-service.ts` providing in-browser Telegram API credential saving, OTP + 2FA login, chat listing, and logout.
- Added `src/demo-provider.ts` with isolated public-channel demo data (`@telegram`, `@durov`, `@BotFather`, `me`) for `npm run dashboard:demo`.
- Added `src/route-manager.ts` coordinating multi-route CRUD, start/stop/pause/resume, checkpoint reset, and one-click last-N smoke tests.
- Added `src/dashboard-http.ts` and `src/dashboard-server.ts` exposing `/health`, `/api/v1/*`, CSRF origin checks, security headers, and static asset serving.
- Built responsive dashboard UI under `public/` (`index.html`, `styles.css`, `app.js`) with zero external runtime dependencies.
- Added `Dockerfile`, `docker-compose.yml`, `.dockerignore`, and unit tests (`tests/env-writer.test.ts`, `tests/dashboard-http.test.ts`).

## 2026-12-25 - Phase 3: Public Demo GIF and Complete Open-Source README

- Recorded `docs/demo/dashboard-demo.gif` and `docs/demo/dashboard-overview.png` using `npm run dashboard:demo` with public channels only (`@telegram`, `@durov`, `@opensource_demo`, `me`).
- Rewrote `README.md` with embedded demo GIF, non-tech Dashboard setup guide, CLI mode, Docker guide, Mermaid architecture diagram, rate-limit table, and troubleshooting FAQ.

## 2026-12-25 - Fix Live Listener Peer Filtering and Upgrade Test Studio

- Fixed live message forwarding in `src/telegram-gateway.ts` by passing canonical string peer IDs via `resolveEventChatId` (`src/telegram-mappers.ts`) instead of raw `Api.Channel`/`Api.Chat` objects (which `teleproto`'s `EventBuilder` turned into `"[object Object]"`).
- Ensured `createAuthorizedClient` calls `client.getMe()` so headless CLI sessions always register for Telegram updates.
- Upgraded `src/route-tester.ts`, `src/route-manager.ts`, and `src/dashboard-http.ts` with diagnostic message preview items, explicit `dryRun` override, live counter updates after real test sends, and `POST /api/v1/routes/:id/ping`.
- Added the Test Studio modal (`public/test-modal.js`, `public/index.html`, `public/styles.css`, `public/app.js`) with count picker, Preview (Dry Run), Forward Now, and Ping Target buttons, plus prominent `DRY RUN (no sends)` badges and visible card errors.
- Changed new-route modal default in `public/modal.js` from `isDryRun: true` to `isDryRun: false` so newly created routes actually forward when started.
- Added regression tests in `tests/telegram-mappers.test.ts` and `tests/dashboard-http.test.ts`.
