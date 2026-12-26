import { BUCKETS, computeScorecard, openSlot, overFinished, pointsFor } from './cricket.js';
import { httpError } from './errors.js';

export function createPredictions({ db, bus, store }) {
  const currentSlot = async (matchId) => openSlot(computeScorecard(await store.currentGame(matchId)));

  return {
    currentSlot,

    async predict(matchId, userId, { innings, over, bucket } = {}) {
      if (!Number.isInteger(innings) || !Number.isInteger(over) || !BUCKETS.includes(bucket)) {
        throw httpError(400, 'innings and over must be integers and bucket one of 0-5, 6-10, 11+');
      }
      // Same lock as the bowler, so an over cannot start between the check and the insert.
      return bus.withLock(matchId, async () => {
        await store.load(matchId);
        const slot = await currentSlot(matchId);
        if (slot.innings !== innings || slot.over !== over) {
          throw httpError(409, `Predictions are open only for innings ${slot.innings}, over ${slot.over}`, { open: slot });
        }
        const { rows } = await db.query(
          `INSERT INTO predictions (match_id, user_id, game, innings, over_no, bucket) VALUES ($1,$2,$3,$4,$5,$6)
           ON CONFLICT DO NOTHING RETURNING id`,
          [matchId, userId, slot.game, innings, over, bucket],
        );
        if (!rows.length) throw httpError(409, 'You have already predicted this over');
        return { id: rows[0].id, game: slot.game, innings, over, bucket };
      });
    },

    /** Scores every prediction whose over has finished. Safe to run more than once. */
    async settle(matchId, card) {
      const { rows } = await db.query(
        'SELECT id, innings, over_no, bucket FROM predictions WHERE match_id = $1 AND game = $2 AND points IS NULL',
        [matchId, card.game],
      );
      let settled = 0;
      for (const p of rows) {
        if (!overFinished(card, p.innings, p.over_no)) continue;
        const runs = card.innings[p.innings - 1].overRuns[p.over_no];
        if (runs === undefined) continue; // innings ended before this over: it stays unscored
        await db.query('UPDATE predictions SET actual_runs = $2, points = $3 WHERE id = $1 AND points IS NULL', [p.id, runs, pointsFor(p.bucket, runs)]);
        settled += 1;
      }
      return settled;
    },

    async leaderboard(matchId) {
      const { rows } = await db.query(
        `SELECT u.id AS "userId", u.name, coalesce(sum(p.points), 0)::int AS points,
                count(*) FILTER (WHERE p.points = 10)::int AS correct, count(*)::int AS predictions
         FROM predictions p JOIN users u ON u.id = p.user_id
         WHERE p.match_id = $1 GROUP BY u.id, u.name
         ORDER BY points DESC, correct DESC, u.id LIMIT 50`,
        [matchId],
      );
      return rows.map((row, i) => ({ rank: i + 1, ...row }));
    },

    async mine(matchId, userId) {
      const { rows } = await db.query(
        `SELECT game, innings, over_no AS over, bucket, actual_runs AS "actualRuns", points
         FROM predictions WHERE match_id = $1 AND user_id = $2 ORDER BY id DESC LIMIT 10`,
        [matchId, userId],
      );
      return rows;
    },
  };
}
