# Contributing

Thank you for contributing to `telegram-channel-forwarder`!

## Development Workflow

1. Fork the repository and create a feature branch from `main`.
2. Install dependencies:
   ```bash
   npm install
   ```
3. Run checks before opening a pull request:
   ```bash
   npm run typecheck
   npm run build
   npm test
   ```
4. Follow Conventional Commits (`feat(scope): ...`, `fix(scope): ...`, `docs: ...`).
5. Never commit `.env`, `.telegram-session`, `data/`, or `state/`.

## Pull Request Guidelines

- Keep PRs focused on one logical change.
- Add or update unit tests for behavior changes and bug fixes.
- Keep modules cohesive and under 300 lines per file.
- Include brief JSDoc comments on new public functions and types.
