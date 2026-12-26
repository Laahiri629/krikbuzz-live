# Krikbuzz Live

A real-time cricket match centre: live scoreboard, ball-by-ball feed with AI commentary, over predictions with a
leaderboard, moderated fan chat and "Ask the match". A built-in simulator keeps the `demo` match live forever.

## Run it

```bash
npm ci
npm run build
npm start            # http://localhost:3000
```

No database or API key is needed locally: without `DATABASE_URL` it uses PGlite (embedded Postgres, in memory;
set `PGLITE_DIR=.data` to keep data), and without an LLM key it uses template commentary and built-in question rules.
All settings are listed in `.env.example` (export them in your shell; the app does not read `.env` files itself).
For development run `npm run dev` and `npm run dev:web` in two terminals.

## Test it

```bash
npm test                                                  # unit, contract, AI-path tests
npm run loadtest -- https://your-app.onrender.com 50 30   # 50 clients for 30 seconds
docker compose up --build                                 # two instances + Redis + Postgres
```

## Features

| Area | What is there |
|---|---|
| Auth | bcrypt passwords, JWT bearer tokens, `fan` and `admin` roles checked on the server |
| Live feed | Sequenced, stored balls; scorecard computed from them |
| Realtime | WebSocket fan-out; replay from `since=<seq>` before live balls |
| Predictions | One per fan per over, locked when the over starts, 10 / 3 points, live leaderboard |
| Chat | 5 messages per 10 s (429), word list + LLM moderation (422) |
| AI | Grounded commentary, grounded Q&A with refusals, innings summary with 3 highlights |
| Extras | Redis scale-out, offline-capable PWA, voice questions, wicket push notifications |

## API

| Method and path | Auth | Notes |
|---|---|---|
| `GET /api/health` | | `{"status":"ok"}` |
| `POST /api/auth/signup`, `/login` | | `{token, user}` |
| `GET /api/matches`, `/api/matches/:id` | | list; full snapshot for one match |
| `GET /api/matches/:id/balls?since=<seq>` | | `{balls}` after `seq` |
| `POST /api/matches/:id/predictions` | fan | `{innings, over, bucket}`; 409 if locked or duplicate |
| `GET /api/matches/:id/leaderboard` | | `{leaderboard}` |
| `POST /api/matches/:id/chat` | fan | `{text}`; 422 blocked, 429 too fast |
| `POST /api/matches/:id/ask` | fan | `{question}` → `{answer}` |
| `POST /api/matches/:id/simulate` | admin | `{count}` balls, default 1 |
| `WS /ws?matchId=demo&since=<seq>` | | `ball`, `score`, `commentary`, `chat`, `leaderboard`, `summary`, `synced` |

### Conventions

- `over` is 1-based (over 1 is the first). Commentary shows cricket notation (`0.3`).
- The demo match restarts when it ends. `seq` keeps increasing; `game` tells matches apart.
- Only the next over that has not started can be predicted (`slot` in the match snapshot).
- A part-over that ends an innings is scored on the runs made. An over never bowled stays unscored.
- The newest ~5,000 balls are kept (`KEEP_BALLS`), so replay does not reach further back than that.

## Deploy (Render + Supabase, free tiers)

1. Supabase: create a project (Singapore). Connect → **Session pooler** → copy the URI and add `?sslmode=no-verify`.
2. Get a Gemini API key from Google AI Studio (a Groq key is an optional fallback).
3. Render: New → Blueprint → this repository. Fill in the variables it asks for.
   `npm run vapid` prints the two VAPID keys for notifications.
4. Free Render services sleep after 15 idle minutes, so add an uptime monitor that requests
   `/api/health` every 5 minutes.
5. Check the live link: `npm run loadtest -- https://<your-app>.onrender.com`.

See [ARCHITECTURE.md](ARCHITECTURE.md) for design decisions and limits.
