import type { AiVerdict, PlagiarismResult, SourceMatch } from "./api.ts";
import type { Passage } from "./passages.ts";

/** A passage and its results as received from the server. */
export interface RawRow {
  passage: Passage;
  status: "pending" | "done";
  ai: AiVerdict | null;
  copy: PlagiarismResult | null;
  failures: string[];
}

/** Sources of a passage split into those that count as copied and those set aside. */
export interface ResolvedCopy extends PlagiarismResult {
  ignored: SourceMatch[];
}

export interface Row extends Omit<RawRow, "copy"> {
  copy: ResolvedCopy | null;
}

export type Kind = "ai" | "copy" | "quoted";
export type Band = AiVerdict["band"];

/** Reviewer decisions per source domain. They win over the automatic "names this work" rule. */
export type Overrides = Record<string, "count" | "ignore">;

export const isIgnored = (source: SourceMatch, overrides: Overrides) =>
  (overrides[source.domain] ?? (source.quotesWork ? "ignore" : "count")) === "ignore";

export function resolveCopy(copy: PlagiarismResult | null, overrides: Overrides): ResolvedCopy | null {
  if (!copy) return null;
  const sources = copy.sources.filter((source) => !isIgnored(source, overrides));
  const ignored = copy.sources.filter((source) => isIgnored(source, overrides));
  const best = sources[0];
  return { ...copy, sources, ignored, score: best?.similarity ?? 0, coveredWords: best ? Math.min(copy.words, best.matchedWords) : 0 };
}

export const BANDS: Record<Exclude<Band, "none">, { label: string; range: string; css: string; soft: string; rgb: [number, number, number] }> = {
  certain: { label: "Certain", range: "90% and above", css: "#d93036", soft: "#fde8e8", rgb: [255, 122, 122] },
  likely: { label: "Likely", range: "60 to 90%", css: "#e8660c", soft: "#fdebdc", rgb: [255, 170, 84] },
  possible: { label: "Possible", range: "30 to 60%", css: "#b8860b", soft: "#fdf5cf", rgb: [255, 230, 84] },
};

export const COPY = { label: "Copied", css: "#7c3aed", soft: "#efe7fe", rgb: [199, 160, 255] as [number, number, number] };

export function bandOf(probability: number): Band {
  if (probability >= 90) return "certain";
  if (probability >= 60) return "likely";
  if (probability >= 30) return "possible";
  return "none";
}

export const isScoredForAi = (row: Row) => row.status === "done" && row.ai !== null && row.ai.words >= 25;
export const isFlaggedAi = (row: Row) => isScoredForAi(row) && row.ai!.band !== "none";
export const isCopied = (row: Row) => row.status === "done" && (row.copy?.sources.length ?? 0) > 0;
export const isQuoted = (row: Row) => row.status === "done" && (row.copy?.ignored.length ?? 0) > 0;

/** Word-weighted mean of the passage probabilities, 0 to 100. */
export function aiScore(rows: Row[]): number | null {
  const scored = rows.filter(isScoredForAi);
  const words = scored.reduce((sum, row) => sum + row.passage.words, 0);
  if (words === 0) return null;
  return Math.round(scored.reduce((sum, row) => sum + row.ai!.probability * row.passage.words, 0) / words);
}

/** Share of the analysed words that were found in an online source, 0 to 100. */
export function copyScore(rows: Row[]): number | null {
  const checked = rows.filter((row) => row.status === "done" && row.copy !== null);
  const words = checked.reduce((sum, row) => sum + row.passage.words, 0);
  if (words === 0) return null;
  const covered = checked.reduce((sum, row) => sum + Math.min(row.passage.words, Math.round((row.copy!.score / 100) * row.passage.words)), 0);
  return Math.round((covered / words) * 100);
}

export function parsePages(input: string, pageCount: number): number[] | null {
  const pages = new Set<number>();
  for (const part of input.split(/[,;\s]+/).filter(Boolean)) {
    const match = part.match(/^(\d+)(?:\s*[-–]\s*(\d+))?$/);
    if (!match) return null;
    const from = Number(match[1]);
    const to = match[2] ? Number(match[2]) : from;
    if (from < 1 || to < from || to > pageCount) return null;
    for (let page = from; page <= to; page++) pages.add(page - 1);
  }
  return [...pages].sort((a, b) => a - b);
}

export function formatPages(pages: number[]): string {
  const sorted = [...pages].sort((a, b) => a - b);
  const parts: string[] = [];
  for (let i = 0; i < sorted.length; i++) {
    let j = i;
    while (j + 1 < sorted.length && sorted[j + 1] === sorted[j] + 1) j++;
    parts.push(i === j ? `${sorted[i] + 1}` : `${sorted[i] + 1}-${sorted[j] + 1}`);
    i = j;
  }
  return parts.join(", ");
}

export const KIND_LABEL: Record<string, string> = {
  verbatim: "Word-for-word copy",
  near: "Close copy",
  partial: "Partial match",
  paraphrase: "Reworded copy",
};
