// Generates the next delivery from the balls bowled so far. It keeps no state of its own,
// so the server can restart (or another instance can take over) and carry on mid-over.
import { TEAMS, computeScorecard } from './cricket.js';

function pick(random, weighted) {
  let roll = random() * weighted.reduce((sum, [, weight]) => sum + weight, 0);
  for (const [value, weight] of weighted) {
    roll -= weight;
    if (roll < 0) return value;
  }
  return weighted.at(-1)[0];
}

const OUTCOMES = [
  ['0', 32], ['1', 34], ['2', 8], ['3', 1], ['4', 11], ['6', 5],
  ['wicket', 5], ['wide', 3], ['noball', 0.7], ['legbye', 1.5], ['bye', 0.5],
];

/** Returns the next ball without seq/timestamp. Starts a new game when the last one ended. */
export function nextBall(gameBalls, game, random = Math.random) {
  let balls = gameBalls;
  let card = computeScorecard(balls, game);
  if (card.status === 'complete') {
    balls = [];
    card = computeScorecard(balls, game + 1);
  }

  let inn = card.innings.at(-1);
  const inningsNo = !inn ? 1 : inn.complete ? inn.number + 1 : inn.number;
  if (inn?.number !== inningsNo) inn = null;

  const batting = TEAMS[inningsNo - 1];
  const bowling = TEAMS[2 - inningsNo];
  const legalBalls = inn?.legalBalls ?? 0;
  const over = Math.floor(legalBalls / 6) + 1;
  const crease = inn?.crease ?? { striker: batting.players[0], nonStriker: batting.players[1] };

  const ball = {
    game: card.game,
    innings: inningsNo,
    over,
    ball: (legalBalls % 6) + 1,
    battingTeam: batting.name,
    bowlingTeam: bowling.name,
    striker: crease.striker,
    nonStriker: crease.nonStriker,
    bowler: bowling.players[6 + ((over - 1) % 5)],
    runsBat: 0,
    extras: 0,
    extraType: null,
    legal: true,
    wicket: null,
  };

  const outcome = pick(random, OUTCOMES);
  if (outcome === 'wide' || outcome === 'noball') {
    ball.extraType = outcome;
    ball.extras = 1;
    ball.legal = false;
    if (outcome === 'noball') ball.runsBat = pick(random, [[0, 5], [1, 3], [4, 1]]);
  } else if (outcome === 'bye' || outcome === 'legbye') {
    ball.extraType = outcome;
    ball.extras = 1;
  } else if (outcome === 'wicket') {
    const kind = pick(random, [['caught', 55], ['bowled', 22], ['lbw', 13], ['run out', 10]]);
    const fielder = kind === 'caught' || kind === 'run out' ? bowling.players[Math.floor(random() * 6)] : null;
    ball.wicket = { kind, player: ball.striker, fielder };
  } else {
    ball.runsBat = Number(outcome);
  }
  ball.runs = ball.runsBat + ball.extras;
  return ball;
}
