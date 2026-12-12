import { config } from "../config.ts";
import { chat } from "../lib/openai.ts";
import { tokenize } from "../lib/text.ts";

/**
 * Rewrite probe (after the Raidar method). A language model asked to polish a
 * text changes little when the text already reads the way the model writes,
 * and changes a lot when a human wrote it.
 */

export interface RewriteResult {
  /** Share of the original word sequence that survived the rewrite, 0 to 1. */
  kept: number;
  model: string;
}

/** Longest common subsequence length over word tokens. */
function lcs(a: string[], b: string[]): number {
  let previous = new Array<number>(b.length + 1).fill(0);
  for (let i = 1; i <= a.length; i++) {
    const current = new Array<number>(b.length + 1).fill(0);
    for (let j = 1; j <= b.length; j++) {
      current[j] = a[i - 1] === b[j - 1] ? previous[j - 1] + 1 : Math.max(previous[j], current[j - 1]);
    }
    previous = current;
  }
  return previous[b.length];
}

export async function rewriteProbe(text: string): Promise<RewriteResult | null> {
  const original = tokenize(text).map((token) => token.norm);
  if (original.length < 40) return null;
  const [revised] = await chat({
    model: config.models.regen,
    system:
      "You are a copy editor. Revise the text so it reads as well as possible while keeping its meaning, language and length. " +
      "Change only what improves it. Output only the revised text.",
    user: text,
    temperature: 0,
    maxTokens: Math.round(original.length * 2.8) + 60,
  });
  const rewritten = tokenize(revised ?? "").map((token) => token.norm);
  if (rewritten.length < original.length * 0.4) return null;
  const common = lcs(original.slice(0, 400), rewritten.slice(0, 440));
  return { kept: common / Math.max(Math.min(original.length, 400), Math.min(rewritten.length, 440)), model: config.models.regen };
}
