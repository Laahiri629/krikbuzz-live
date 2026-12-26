// One line of commentary per ball. A template line is saved with the ball immediately, so the
// feed never waits. While fans are watching, an LLM rewrites lines in small batches; a line is
// accepted only if it claims nothing that is not in that ball's data.
import { TEAMS, overLabel } from './cricket.js';
import { parseJson } from './llm.js';

export function templateLine(b) {
  const who = `${b.bowler} to ${b.striker}`;
  if (b.wicket) {
    const fielder = b.wicket.fielder ? ` (${b.wicket.fielder})` : '';
    return `OUT! ${who}, ${b.wicket.player} is ${b.wicket.kind}${fielder}.`;
  }
  if (b.extraType === 'wide') return `${who}, wide. One extra to ${b.battingTeam}.`;
  if (b.extraType === 'noball') return `${who}, no ball, ${b.runs} added.`;
  if (b.extraType) return `${who}, ${b.runs} ${b.extraType === 'bye' ? 'bye' : 'leg bye'}.`;
  if (b.runsBat === 6) return `SIX! ${who}, all the way over the rope.`;
  if (b.runsBat === 4) return `FOUR! ${who}, finds the boundary.`;
  if (b.runsBat === 0) return `${who}, no run.`;
  return `${who}, ${b.runsBat} run${b.runsBat > 1 ? 's' : ''}.`;
}

const facts = (b) => ({
  seq: b.seq,
  over: overLabel(b),
  bowler: b.bowler,
  batter: b.striker,
  runsOffBat: b.runsBat,
  totalRuns: b.runs,
  extra: b.extraType,
  wicket: b.wicket,
});

const NUMBER_WORDS = ['zero', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten', 'fifty', 'hundred', 'century'];

/** Rejects a line that mentions a number, event or player the ball data does not support. */
export function isGrounded(line, b) {
  if (typeof line !== 'string' || line.length < 5 || line.length > 200 || line.includes('\n')) return false;
  const text = line.toLowerCase();
  const allowed = new Set([String(b.runs), String(b.runsBat), ...overLabel(b).split('.'), overLabel(b)]);
  if ((text.match(/\d+(\.\d+)?/g) || []).some((n) => !allowed.has(n))) return false;
  if (NUMBER_WORDS.some((word, value) => new RegExp(`\\b${word}\\b`).test(text) && !allowed.has(String(value)) && !(word === 'one' && b.extras === 1))) return false;
  if (!b.wicket && /\b(out|wicket|bowled|caught|lbw|dismissed|departs)\b/.test(text)) return false;
  if (b.runsBat !== 4 && /\b(four|boundary)\b/.test(text)) return false;
  if (b.runsBat !== 6 && /\b(six|maximum)\b/.test(text)) return false;
  const involved = [b.bowler, b.striker, b.nonStriker, b.wicket?.fielder, b.wicket?.player].filter(Boolean).join(' ').toLowerCase();
  const strangers = TEAMS.flatMap((t) => t.players).flatMap((p) => p.toLowerCase().split(' ')).filter((part) => !involved.includes(part));
  return !strangers.some((part) => new RegExp(`\\b${part}\\b`).test(text));
}

const SYSTEM = `You write live cricket commentary. For each delivery write ONE short lively line (max 20 words).
Use only the facts given. Do not mention scores, totals, records, shot types, field positions or any number that is not in that delivery.
Reply with only JSON: [{"seq": number, "line": string}]`;

export function createCommentator({ llm, store, config, publish, hasViewers }) {
  let queue = [];
  let busy = false;
  let day = '';
  let used = 0;

  async function flush() {
    const batch = queue.splice(0, queue.length).slice(-config.commentaryBatch * 2);
    busy = true;
    try {
      used += 1;
      const reply = parseJson(await llm.complete(SYSTEM, JSON.stringify(batch.map(facts)), { timeoutMs: 8000, maxTokens: 1200 }));
      for (const item of Array.isArray(reply) ? reply : []) {
        const ball = batch.find((b) => b.seq === item.seq);
        if (!ball || !isGrounded(item.line, ball)) continue;
        await store.setCommentary(ball.matchId, ball.seq, item.line, 'ai');
        await publish({ type: 'commentary', matchId: ball.matchId, seq: ball.seq, text: item.line, source: 'ai' });
      }
    } catch (err) {
      console.error('commentary:', err.message);
    } finally {
      busy = false;
    }
  }

  return {
    /** Fire and forget: called after a ball has already been broadcast. */
    add(ball) {
      // Spend free-tier quota only when someone can see the result.
      if (!llm.enabled || !hasViewers(ball.matchId)) return;
      const today = new Date().toISOString().slice(0, 10);
      if (today !== day) [day, used] = [today, 0];
      if (used >= config.commentaryDailyBudget) return;
      queue.push(ball);
      if (queue.length >= config.commentaryBatch && !busy) flush();
    },
  };
}
