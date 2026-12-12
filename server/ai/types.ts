export interface Signal {
  /** Stable identifier, e.g. "regeneration" or "style:antithesis". */
  id: string;
  /** Short name shown in the UI. */
  label: string;
  /** One-sentence explanation a reviewer can verify. */
  detail: string;
  direction: "ai" | "human";
  /** 0 to 1, how strongly this signal points in its direction. */
  strength: number;
  /** Quotes from the passage that triggered the signal. */
  evidence: string[];
}

export interface PassageInput {
  id: string;
  text: string;
  /** Text that precedes the passage, used as context by the regeneration probe. */
  context?: string;
}

export interface AiVerdict {
  id: string;
  /** 0 to 100. */
  probability: number;
  band: "certain" | "likely" | "possible" | "none";
  summary: string;
  signals: Signal[];
  components: {
    regeneration: number | null;
    rewrite: number | null;
    judge: number | null;
    style: number;
  };
  words: number;
  /** False when the passage is too short for a reliable verdict. */
  reliable: boolean;
}

export function bandFor(probability: number): AiVerdict["band"] {
  if (probability >= 90) return "certain";
  if (probability >= 60) return "likely";
  if (probability >= 30) return "possible";
  return "none";
}
