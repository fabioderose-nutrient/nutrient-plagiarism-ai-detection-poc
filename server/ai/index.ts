import { clamp, countWords, sigmoid } from "../lib/text.ts";
import { judgePassages } from "./judge.ts";
import { regenerationProbe } from "./regeneration.ts";
import { rewriteProbe } from "./rewrite.ts";
import { analyseStyle } from "./stylometry.ts";
import { bandFor, type AiVerdict, type PassageInput, type Signal } from "./types.ts";

/** Passages shorter than this are not scored: there is too little text to judge. */
export const MIN_WORDS = 25;

/**
 * Ensemble weights, calibrated on the benchmark built by `npm run eval`
 * (human passages from news, encyclopedia, fiction and essays against passages
 * written on the same topics by six OpenAI models, in English and French).
 * Each feature is centred on the value that separates the two classes, scaled
 * and clipped to [-2.5, 2.5] so that no single signal can decide alone.
 */
const WEIGHTS = { judge: 2.8, rewrite: 1.0, uniform: 0.2, generic: 0.7, regeneration: 0.3, tricolon: 0.3 };
/** Used when the judge call fails, so a verdict is still produced from the other signals. */
const FALLBACK = { bias: -0.41, rewrite: 0.96, uniform: 1.12, generic: 0.91, regeneration: 1.49, tricolon: 0.9 };

const clip = (value: number) => clamp(value, -2.5, 2.5);

export async function detectAi(passage: PassageInput, language: string): Promise<AiVerdict> {
  const words = countWords(passage.text);
  if (words < MIN_WORDS) {
    return {
      id: passage.id, probability: 0, band: "none", summary: "Too short to assess.", signals: [],
      components: { regeneration: null, rewrite: null, judge: null, style: 0 }, words, reliable: false,
    };
  }

  const style = analyseStyle(passage.text, language);
  const [judged, rewrite, regeneration] = await Promise.all([
    judgePassages([passage.text]).then((results) => results[0]).catch(() => null),
    rewriteProbe(passage.text).catch(() => null),
    regenerationProbe(passage.text, passage.context).catch(() => null),
  ]);

  const features = {
    judge: judged ? clip((judged.probability - 38) / 20) : 0,
    rewrite: rewrite ? clip((rewrite.kept - 0.93) / 0.05) : 0,
    uniform: style.features.burstiness !== undefined ? clip((0.45 - style.features.burstiness) / 0.2) : 0,
    generic: clip((5 - Math.min(style.features.specifics, 15)) / 5),
    regeneration: regeneration ? clip((regeneration.overlap - 0.025) / 0.02) : 0,
    tricolon: clip(Math.min(style.features.tricolon, 3) / 1.5),
  };
  const logit = judged
    ? WEIGHTS.judge * features.judge + WEIGHTS.rewrite * features.rewrite + WEIGHTS.uniform * features.uniform +
      WEIGHTS.generic * features.generic + WEIGHTS.regeneration * features.regeneration + WEIGHTS.tricolon * features.tricolon
    : FALLBACK.bias + FALLBACK.rewrite * features.rewrite + FALLBACK.uniform * features.uniform +
      FALLBACK.generic * features.generic + FALLBACK.regeneration * features.regeneration + FALLBACK.tricolon * features.tricolon;
  const probability = Math.round(sigmoid(logit) * 100);

  const signals: Signal[] = [...(judged?.signals ?? [])];
  if (rewrite) {
    const kept = Math.round(rewrite.kept * 100);
    if (rewrite.kept >= 0.945) {
      signals.push({
        id: "rewrite", label: "Barely changes when rewritten", direction: "ai", strength: clamp((rewrite.kept - 0.93) / 0.06, 0.2, 1), evidence: [],
        detail: `A copy-editing model kept ${kept}% of the wording. Text a model already "likes" comes back almost untouched; human drafts usually keep under 92%.`,
      });
    } else if (rewrite.kept <= 0.9) {
      signals.push({
        id: "rewrite", label: "Heavily changed when rewritten", direction: "human", strength: clamp((0.93 - rewrite.kept) / 0.1, 0.2, 1), evidence: [],
        detail: `A copy-editing model kept only ${kept}% of the wording, which is typical of human drafts.`,
      });
    }
  }
  if (regeneration && regeneration.overlap >= 0.045) {
    signals.push({
      id: "regeneration", label: "Predictable continuation", direction: "ai", strength: clamp(regeneration.overlap / 0.1, 0.2, 1), evidence: regeneration.shared,
      detail: `Given only the first half, ${regeneration.model} rewrote parts of the second half word for word in ${regeneration.samples} attempts.`,
    });
  }
  signals.push(...style.signals);

  const leaning = probability >= 50 ? "ai" : "human";
  signals.sort((a, b) => Number(b.direction === leaning) - Number(a.direction === leaning) || b.strength - a.strength);

  return {
    id: passage.id,
    probability,
    band: bandFor(probability),
    summary: judged?.summary ?? "Scored from statistical signals only: the rubric reading was unavailable.",
    signals,
    components: {
      regeneration: regeneration ? Number(regeneration.overlap.toFixed(3)) : null,
      rewrite: rewrite ? Number(rewrite.kept.toFixed(3)) : null,
      judge: judged?.probability ?? null,
      style: Number(style.score.toFixed(2)),
    },
    words,
    reliable: Boolean(judged) && words >= 40,
  };
}
