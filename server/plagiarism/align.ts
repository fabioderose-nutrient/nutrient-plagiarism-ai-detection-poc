import { tokenize, type Token } from "../lib/text.ts";

/**
 * Word-level alignment between a passage and a candidate source. Shared runs
 * are found with an n-gram index, then neighbouring runs are merged so that a
 * swapped or dropped word does not break a copied sentence in two.
 */

export interface Span {
  /** Character range in the passage. */
  start: number;
  end: number;
  /** Character range in the source text. */
  sourceStart: number;
  sourceEnd: number;
  matchedWords: number;
}

export interface Alignment {
  /** Share of the passage words found in the source, 0 to 1. */
  coverage: number;
  matchedWords: number;
  longestRun: number;
  spans: Span[];
}

const SEED = 3;
const MIN_RUN = 4;
const MIN_CLUSTER = 8;

interface Run {
  a: number;
  b: number;
  length: number;
}

export function align(passage: string, source: string, sourceTokens?: Token[]): Alignment {
  const A = tokenize(passage);
  const B = sourceTokens ?? tokenize(source);
  const empty: Alignment = { coverage: 0, matchedWords: 0, longestRun: 0, spans: [] };
  if (A.length < SEED || B.length < SEED) return empty;

  const index = new Map<string, number[]>();
  for (let j = 0; j + SEED <= B.length; j++) {
    const key = `${B[j].norm} ${B[j + 1].norm} ${B[j + 2].norm}`;
    const positions = index.get(key);
    if (!positions) index.set(key, [j]);
    else if (positions.length < 40) positions.push(j);
  }

  const runs: Run[] = [];
  for (let i = 0; i + SEED <= A.length; ) {
    const positions = index.get(`${A[i].norm} ${A[i + 1].norm} ${A[i + 2].norm}`);
    let best: Run | null = null;
    for (const j of positions ?? []) {
      let length = SEED;
      while (i + length < A.length && j + length < B.length && A[i + length].norm === B[j + length].norm) length++;
      if (!best || length > best.length) best = { a: i, b: j, length };
    }
    if (best && best.length >= MIN_RUN) {
      runs.push(best);
      i += best.length;
    } else {
      i++;
    }
  }
  if (runs.length === 0) return empty;

  const clusters: Run[][] = [];
  for (const run of runs) {
    const cluster = clusters[clusters.length - 1];
    const last = cluster?.[cluster.length - 1];
    const gapA = last ? run.a - (last.a + last.length) : Infinity;
    const gapB = last ? run.b - (last.b + last.length) : Infinity;
    if (last && gapA <= 5 && gapB >= -1 && gapB <= 8) cluster.push(run);
    else clusters.push([run]);
  }

  const spans: Span[] = [];
  let matchedWords = 0;
  let longestRun = 0;
  for (const cluster of clusters) {
    const matched = cluster.reduce((sum, run) => sum + run.length, 0);
    const longest = Math.max(...cluster.map((run) => run.length));
    if (matched < MIN_CLUSTER || longest < 5) continue;
    const first = cluster[0];
    const last = cluster[cluster.length - 1];
    spans.push({
      start: A[first.a].start,
      end: A[last.a + last.length - 1].end,
      sourceStart: B[first.b].start,
      sourceEnd: B[last.b + last.length - 1].end,
      matchedWords: matched,
    });
    matchedWords += matched;
    longestRun = Math.max(longestRun, longest);
  }
  return { coverage: matchedWords / A.length, matchedWords, longestRun, spans };
}
