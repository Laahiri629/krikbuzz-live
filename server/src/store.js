// Read/write access to balls, with the current game kept in memory so the scoreboard
// does not hit the database for every request.
const toBall = (row) => ({
  type: 'ball',
  matchId: row.match_id,
  seq: row.seq,
  ...row.data,
  commentary: row.commentary,
  commentarySource: row.commentary_source,
});

export function createStore(db) {
  const cache = new Map(); // matchId -> balls of the latest game

  async function load(matchId) {
    const { rows } = await db.query(
      `SELECT * FROM balls WHERE match_id = $1
         AND game = (SELECT max(game) FROM balls WHERE match_id = $1) ORDER BY seq`,
      [matchId],
    );
    const balls = rows.map(toBall);
    cache.set(matchId, balls);
    return balls;
  }

  return {
    load,

    async currentGame(matchId) {
      return cache.get(matchId) ?? load(matchId);
    },

    /** Applies an event from the bus to the cache; reloads if anything was missed. */
    async remember(event) {
      const balls = cache.get(event.matchId);
      if (!balls) return;
      if (event.type === 'ball') {
        const last = balls.at(-1);
        if (last && event.seq <= last.seq) return;
        if (!last || event.seq !== last.seq + 1) await load(event.matchId);
        else if (event.game !== last.game) cache.set(event.matchId, [event]);
        else balls.push(event);
      } else if (event.type === 'commentary') {
        const ball = balls.find((b) => b.seq === event.seq);
        if (ball) Object.assign(ball, { commentary: event.text, commentarySource: event.source });
      }
    },

    async lastSeq(matchId) {
      const { rows } = await db.query('SELECT coalesce(max(seq), 0)::int AS seq FROM balls WHERE match_id = $1', [matchId]);
      return rows[0].seq;
    },

    async append(matchId, ball, commentary, source) {
      const seq = (await this.lastSeq(matchId)) + 1;
      const data = { ...ball, ts: Date.now() };
      await db.query(
        'INSERT INTO balls (match_id, seq, game, data, commentary, commentary_source) VALUES ($1,$2,$3,$4,$5,$6)',
        [matchId, seq, ball.game, JSON.stringify(data), commentary, source],
      );
      return { type: 'ball', matchId, seq, ...data, commentary, commentarySource: source };
    },

    async since(matchId, seq) {
      const { rows } = await db.query('SELECT * FROM balls WHERE match_id = $1 AND seq > $2 ORDER BY seq', [matchId, seq]);
      return rows.map(toBall);
    },

    setCommentary: (matchId, seq, text, source) =>
      db.query('UPDATE balls SET commentary = $3, commentary_source = $4 WHERE match_id = $1 AND seq = $2', [matchId, seq, text, source]),

    prune: (matchId, keep) =>
      db.query('DELETE FROM balls WHERE match_id = $1 AND seq <= (SELECT max(seq) FROM balls WHERE match_id = $1) - $2', [matchId, keep]),
  };
}
