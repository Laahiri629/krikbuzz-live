// Innings summary: code picks three highlights from the data; an LLM may only rephrase them.
import { parseJson } from './llm.js';

export function highlights(inn) {
  const bat = [...inn.batters].sort((a, b) => b.runs - a.runs)[0];
  const bowl = [...inn.bowlers].sort((a, b) => b.wickets - a.wickets || a.runs - b.runs)[0];
  const [over, runs] = Object.entries(inn.overRuns).sort((a, b) => b[1] - a[1])[0];
  return [
    `${bat.name} top-scored with ${bat.runs} from ${bat.balls} balls.`,
    `${bowl.name} was the pick of the bowlers with ${bowl.wickets} for ${bowl.runs}.`,
    `The biggest over was over ${over}, worth ${runs} runs.`,
  ];
}

const numbers = (text) => text.match(/\d+(\.\d+)?/g) || [];

const SYSTEM = `Rewrite a cricket innings summary with energy. Keep every name and number exactly; add no new facts.
Reply with only JSON: {"summary": "one sentence", "highlights": ["...", "...", "..."]}`;

export async function inningsSummary(llm, inn) {
  const base = {
    summary: `${inn.battingTeam} finished on ${inn.runs}/${inn.wickets} in ${inn.overs} overs.`,
    highlights: highlights(inn),
    source: 'auto',
  };
  if (!llm.enabled) return base;
  const reply = parseJson(await llm.complete(SYSTEM, JSON.stringify(base), { timeoutMs: 8000 }));
  if (typeof reply?.summary !== 'string' || reply.highlights?.length !== 3) return base;
  const allowed = new Set(numbers(JSON.stringify(base)));
  const invented = numbers([reply.summary, ...reply.highlights].join(' ')).some((n) => !allowed.has(n));
  return invented ? base : { summary: reply.summary, highlights: reply.highlights.map(String), source: 'ai' };
}
