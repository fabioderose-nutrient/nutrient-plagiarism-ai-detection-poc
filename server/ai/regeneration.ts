import { config } from "../config.ts";
import { chat } from "../lib/openai.ts";
import { clamp, mean, tokenize } from "../lib/text.ts";

/**
 * Regeneration probe (black-box, zero-shot, after the DNA-GPT method).
 *
 * The passage is cut in two. A language model is asked several times to write
 * the second half given the first. A machine-written passage sits on a path the
 * model takes easily, so its own continuations share far more word sequences
 * with the real second half than they do for human writing.
 */

export interface RegenerationResult {
  /** Mean weighted n-gram overlap between sampled continuations and the real text, 0 to 1. */
  overlap: number;
  best: number;
  /** Word sequences the model reproduced without having seen them. */
  shared: string[];
  samples: number;
  model: string;
}

const SAMPLES = 5;

function ngrams(tokens: string[], size: number): Map<string, number> {
  const grams = new Map<string, number>();
  for (let i = 0; i + size <= tokens.length; i++) grams.set(tokens.slice(i, i + size).join(" "), i);
  return grams;
}

function overlapScore(truth: string[], candidate: string[]): number {
  let score = 0;
  let total = 0;
  for (const [size, weight] of [[1, 0.5], [2, 1], [3, 2], [4, 3]] as const) {
    const reference = ngrams(truth, size);
    if (reference.size === 0) continue;
    const produced = ngrams(candidate, size);
    let hits = 0;
    for (const gram of reference.keys()) if (produced.has(gram)) hits++;
    score += weight * (hits / reference.size);
    total += weight;
  }
  return total ? score / total : 0;
}

function sharedPhrases(text: string, truthStart: number, candidates: string[][]): string[] {
  const tokens = tokenize(text).slice(truthStart);
  const found: { phrase: string; length: number }[] = [];
  for (let size = 7; size >= 3; size--) {
    const produced = new Set<string>();
    for (const candidate of candidates) for (const gram of ngrams(candidate, size).keys()) produced.add(gram);
    for (let i = 0; i + size <= tokens.length; i++) {
      const gram = tokens.slice(i, i + size).map((token) => token.norm).join(" ");
      if (!produced.has(gram)) continue;
      const phrase = text.slice(tokens[i].start, tokens[i + size - 1].end).replace(/\s+/g, " ");
      if (!found.some((entry) => entry.phrase.includes(phrase))) found.push({ phrase, length: size });
    }
    if (found.length >= 4) break;
  }
  return found.slice(0, 4).map((entry) => entry.phrase);
}

export async function regenerationProbe(text: string, context = ""): Promise<RegenerationResult | null> {
  const tokens = tokenize(text);
  if (tokens.length < 45) return null;
  const cut = clamp(Math.round(tokens.length * 0.5), 25, tokens.length - 20);
  const prefix = text.slice(0, tokens[cut].start).trimEnd();
  const truth = tokens.slice(cut, cut + 90).map((token) => token.norm);
  const lead = context ? `${context.slice(-600).trim()}\n\n` : "";

  const continuations = await chat({
    model: config.models.regen,
    system:
      "You continue texts. Write what comes next, in the same language, voice, tense and register as the text. " +
      `Write about ${truth.length} words. Output only the continuation, never repeat or comment on the given text.`,
    user: `${lead}${prefix}`,
    temperature: 0.8,
    n: SAMPLES,
    maxTokens: Math.round(truth.length * 2.6) + 40,
  });

  const candidates = continuations.map((continuation) => tokenize(continuation).map((token) => token.norm)).filter((tokens) => tokens.length > 5);
  if (candidates.length === 0) return null;
  const scores = candidates.map((candidate) => overlapScore(truth, candidate.slice(0, truth.length + 15)));
  return {
    overlap: mean(scores),
    best: Math.max(...scores),
    shared: sharedPhrases(text, cut, candidates),
    samples: candidates.length,
    model: config.models.regen,
  };
}
