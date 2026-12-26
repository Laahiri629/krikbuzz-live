// The heart of the live match: bowl, persist, broadcast. Slow work (AI, push, summaries)
// happens after the broadcast and is never awaited by it.
import { computeScorecard, openSlot, overFinished } from './cricket.js';
import { nextBall } from './simulator.js';
import { templateLine } from './commentary.js';
import { inningsSummary } from './summary.js';

export function createEngine({ db, bus, store, predictions, commentator, push, llm, config }) {
  let timer = null;
  let stopped = true;

  async function summarise(matchId, game, inn) {
    const data = await inningsSummary(llm, inn);
    const { rows } = await db.query(
      'INSERT INTO summaries (match_id, game, innings, data) VALUES ($1,$2,$3,$4) ON CONFLICT DO NOTHING RETURNING game',
      [matchId, game, inn.number, JSON.stringify(data)],
    );
    if (rows.length) await bus.publish({ type: 'summary', matchId, game, innings: inn.number, ...data });
  }

  async function bowl(matchId = 'demo') {
    const { ball, card } = await bus.withLock(matchId, async () => {
      // The cache is updated from the bus; re-read if another instance got ahead of it.
      let balls = await store.currentGame(matchId);
      if ((balls.at(-1)?.seq ?? 0) !== (await store.lastSeq(matchId))) balls = await store.load(matchId);
      const draft = nextBall(balls, balls.at(-1)?.game ?? 1);
      const ball = await store.append(matchId, draft, templateLine(draft), 'auto');
      await store.remember(ball);
      return { ball, card: computeScorecard(await store.currentGame(matchId)) };
    });
    await bus.publish(ball);
    // Scoreboard is pushed too, so phones never have to poll for it.
    await bus.publish({ type: 'score', matchId, seq: ball.seq, scorecard: card, slot: openSlot(card) });

    commentator.add(ball);
    if (ball.wicket) push.wicket(ball).catch((err) => console.error('push:', err.message));
    if (overFinished(card, ball.innings, ball.over)) {
      if (await predictions.settle(matchId, card)) {
        await bus.publish({ type: 'leaderboard', matchId, leaderboard: await predictions.leaderboard(matchId) });
      }
    }
    const inn = card.innings[ball.innings - 1];
    if (inn.complete) summarise(matchId, card.game, inn).catch((err) => console.error('summary:', err.message));
    if (card.status === 'complete') await store.prune(matchId, config.keepBalls);
    return ball;
  }

  // Fixed cadence: the next tick is scheduled from when this one started.
  async function tick() {
    const started = Date.now();
    try {
      if (await bus.isLeader()) await bowl('demo');
    } catch (err) {
      console.error('simulator:', err.message);
    }
    if (!stopped) timer = setTimeout(tick, Math.max(0, config.ballIntervalMs - (Date.now() - started)));
  }

  return {
    bowl,
    async start() {
      // Settle anything left unscored by a restart.
      const balls = await store.load('demo');
      if (balls.length) await predictions.settle('demo', computeScorecard(balls));
      stopped = false;
      tick();
    },
    stop() {
      stopped = true;
      clearTimeout(timer);
    },
  };
}
