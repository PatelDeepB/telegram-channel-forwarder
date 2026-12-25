# Security Policy

## Sensitive Files

Never commit or share:
- `.env` (contains `TELEGRAM_API_ID` and `TELEGRAM_API_HASH`)
- `.telegram-session` or `*.session` (grants access to your Telegram account)
- `data/routes.json` (may contain private channel IDs)
- `state/` (contains forwarding checkpoints)

All of these paths are excluded by `.gitignore`.

## Dashboard Exposure

The local web dashboard binds to `127.0.0.1` by default so it is only reachable from your own machine. Do not expose the dashboard directly to the public internet without placing it behind authentication and HTTPS (for example, a reverse proxy or VPN).

## Reporting a Vulnerability

If you find a security issue, please open a private GitHub Security Advisory on this repository rather than posting sensitive details in a public issue.
