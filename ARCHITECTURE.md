# Architecture

```mermaid
flowchart LR
  Sim[Simulator] --> Engine
  Admin -->|simulate| Engine
  Engine -->|1. store| DB[(Postgres)]
  Engine -->|2. publish| Bus{{memory or Redis pub/sub}}
  Bus --> Hub[WebSocket hub] -->|3. fan out| Fans[Phones]
  Engine -. after broadcast .-> AI[LLM: commentary, summary]
  Fans -->|REST| API[Express API] --> DB
  API -. moderate / route a question .-> AI
```

One Node process serves the API, the WebSocket hub, the simulator and the built React app.

## Key decisions

**Balls are the only source of truth.** The scorecard, strike rotation, open prediction slot and every answer are
computed from the stored balls (`cricket.js`). There are no running totals that could drift. The simulator is
stateless for the same reason: a restart continues mid-over.

**Store, then broadcast.** A ball gets its `seq` and is saved before anyone sees it, so any ball a client has
received can also be replayed.

**Reconnect without gaps** (`hub.js`): join the room but queue live messages; read balls after `since`; send them;
flush the queue, skipping balls already sent. The client remembers its last `seq`, ignores anything older, and
reconnects with exponential backoff plus jitter.

**Prediction locking.** Bowling and predicting take the same per-match lock, so an over cannot start between the
"is it open?" check and the insert. A unique constraint stops double predictions even under concurrent requests.

## How the AI is kept from inventing numbers

- **Ask the match:** the LLM never writes the answer. Built-in rules handle common questions; otherwise the LLM may
  only pick one of a fixed list of queries. Code computes the figures and words the reply. A player or over number the
  fan did not type is rejected. Anything else is refused.
- **Commentary:** a template line is saved with the ball. The LLM sees only that ball's facts, and a line is dropped
  if it has an unsupported number, a false wicket/four/six, or the name of an uninvolved player.
- **Summaries:** code chooses the highlights. A rewrite that adds any new number is dropped.

These checks are filters, not proofs: a commentary line could still contain an unsupported descriptive claim
(for example a shot type), and the LLM router could pick the wrong query. The answer always names what it measured.

## Failure behaviour

| Failure | Result |
|---|---|
| LLM slow, down or out of quota | Providers are tried in turn, then template commentary, rule-based answers, word-list moderation |
| Client network drops | Replay from last `seq` |
| Server restarts | Match resumes from the database; unsettled predictions are scored |
| One of several instances dies | Another takes the simulator lease within 8 s |

## Quota

Free LLM tiers allow only hundreds of requests a day, fewer than one per ball. So lines are generated in batches
of 5, only while someone is watching, with a daily budget that leaves room for questions and moderation.
When the quota runs out, lines are templates and are not labelled "AI".

## What breaks first at 100,000 fans

1. **Fan-out bandwidth and CPU on one event loop.** Each ball sends a ball message and a full scorecard (several KB)
   to every socket: hundreds of MB per ball, every 2.5 s. Fix: send only the changes to the scorecard, serialise once
   (already done), enable compression where it pays off, and run many hub instances behind a load balancer. Redis
   pub/sub is already in place.
2. **Reconnect storms.** After a deploy, every client replays and loads a snapshot, each hitting Postgres. Fix: keep
   the last few hundred balls and the snapshot in Redis or memory, and keep the jittered backoff.
3. **Chat fan-out** grows with fans × messages. Fix: batch messages, sample them, or split fans into chat rooms.
4. **Database connections and predictions** at each over boundary, and the per-match lock that serialises them with
   bowling. Fix: check the slot with a version number instead of a lock, buffer writes in a queue, and keep the
   leaderboard in a Redis sorted set.

## Other limits and next steps

- One demo match is configured; the data model and routes are already keyed by match id.
- The token is kept in `localStorage` (simple for bearer auth; an XSS would expose it). Next: short-lived tokens and refresh.
- `sslmode=no-verify` encrypts the database connection without verifying the certificate. Next: pin the provider's CA.
- Notifications are sent in one batch from the app process. Next: a queue and worker.
