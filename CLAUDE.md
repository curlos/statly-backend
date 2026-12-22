# Statly (backend)

The API for Statly, an analytics app for your completed tasks and focus sessions. Express, Mongoose (MongoDB) and TypeScript. The website is in the `statly` repo.

- `src/routes/`: the endpoints; `src/controllers/` and `src/services/`: their logic
- `src/models/`: the Mongoose models. Every record belongs to a user: always filter by `userId`
- `src/utils/sync/`: syncing from other apps; `src/utils/import/`: importing backups
- `src/middleware/`: login check, owner-only routes, uploads

Commands: `npm run dev:local` (port 8888, local MongoDB), `npm run check` (Prettier, ESLint, types), `npm test` (Node's test runner; one file: `TS_NODE_TRANSPILE_ONLY=true node -r ts-node/register --test <file>`), `npm run build`. Tests end in `.test.ts`, or `.db.test.ts` when they need a database.

## Branches
- `main` is the live site: every push to it goes online. Never commit, merge or push to it.
- `develop` is the next version of Statly. Work is done on a branch started from `develop` and merged back into it.

## How to work here
1. Read the relevant files first, then show a short plan with a todo list. Wait for approval before changing code.
2. Keep every change as small and simple as possible, and reuse the patterns and utilities that already exist.
3. Give each function, route or larger block a one-line comment that says what it does. No long explanations.
4. New behavior gets tests, next to the existing ones, including error and edge cases.
5. While working, run only the tests for what changed. Before a commit, run `npm run check`, `npm test` and `npm run build`.
6. Never use the live database for development or tests: use a local MongoDB.
7. Never commit keys, tokens, `.env` files or anyone's personal data.
8. Only add fonts, icons and images that are free to use on a website, and note where they came from.
9. At the end, summarize what changed, what was tested and what wasn't.
