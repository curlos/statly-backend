# Statly Backend

The Express API behind [Statly](https://github.com/curlos/statly), a web app that works alongside TickTick, turning your focus and task history into searchable records, detailed stats, medals and daily goal rings.

[Frontend repo](https://github.com/curlos/statly) · [Live demo](https://statly-pi.vercel.app/demo) · [Case study](https://www.carlosdmartinez.com/projects/statly)

## What it does

- **TickTick sync:** pulls focus records, tasks and projects from TickTick's unofficial web API using the user's session cookie, which is stored with AES-256-GCM encryption and never sent back to the browser. Each sync updates records that are already saved instead of adding them again, so syncing as often as you like never saves the same session twice, and a lock stops two syncs from running at once.
- **Stats in the database:** totals, breakdowns, rankings, streaks and heatmap data computed with MongoDB aggregation pipelines, with filtering and pagination done in the query.
- **Emotion tagging:** sends focus notes in batches to a Python service ([emotion-analyzer](https://huggingface.co/spaces/curlos/emotion-analyzer), FastAPI + a Hugging Face model) and stores the emotion on each record.
- **Accounts and guest mode:** JWT authentication, bcrypt password hashing and account deletion. Guest tokens are read-only, and the demo data's dates are shifted to stay current inside a MongoDB transaction, so several guests arriving at once can't corrupt it.

57 REST endpoints across focus records, tasks, projects, stats, streaks, sync, import, settings and users.

## Technical challenges

**From 13 seconds to under 1 second.** Records moved from one JSON document per type (8.7 MB for tasks, over half of MongoDB's 16 MB limit) to one document per record, indexed by user and date, with filtering, pagination and totals done in the database.

**A day with different hours in production.** The same day showed 9h05m locally and 7h17m in production, because the server runs in UTC. Every day boundary is now computed in the user's time zone, and sessions that cross midnight are split between the two days inside the MongoDB aggregation pipeline.

**Accounts can't touch each other's data.** A second account's import silently took over the first account's records, because upserts matched on TickTick ID alone. Records are now unique per user ID plus TickTick ID, and schema middleware rejects any find or update query that's missing a user ID.

## How it's built

- **API:** Node.js, Express, TypeScript, JWT auth
- **Database:** MongoDB Atlas
- **Images:** Cloudinary
- **Testing:** 80+ tests with Node's built-in test runner, against a real MongoDB replica set

The API runs as a serverless function on Vercel.
