export interface Token {
  /** Lower-cased, accent-stripped form used for matching. */
  norm: string;
  /** Character offsets in the original string. */
  start: number;
  end: number;
}

export function fold(value: string): string {
  return value.toLowerCase().normalize("NFKD").replace(/\p{M}/gu, "");
}

export function tokenize(text: string): Token[] {
  const tokens: Token[] = [];
  const pattern = /[\p{L}\p{N}]+/gu;
  let match: RegExpExecArray | null;
  while ((match = pattern.exec(text))) {
    tokens.push({ norm: fold(match[0]), start: match.index, end: match.index + match[0].length });
  }
  return tokens;
}

export function countWords(text: string): number {
  return (text.match(/[\p{L}\p{N}]+(?:['’-][\p{L}\p{N}]+)*/gu) ?? []).length;
}

export interface Sentence {
  text: string;
  start: number;
  end: number;
  words: number;
}

const ABBREVIATIONS = /(?:\b(?:M|MM|Mr|Mrs|Ms|Dr|Pr|Prof|St|Ste|Mme|Mlle|vs|etc|cf|p|pp|vol|no|No|fig|Fig|e\.g|i\.e|U\.S|a\.m|p\.m)\.)$/;

/** Splits into sentences. Line breaks always end a sentence, so headings never merge with the text below them. */
export function splitSentences(text: string): Sentence[] {
  const sentences: Sentence[] = [];
  for (const line of text.matchAll(/[^\n]+/g)) {
    for (const sentence of splitLine(line[0])) {
      sentences.push({ ...sentence, start: sentence.start + line.index, end: sentence.end + line.index });
    }
  }
  return sentences;
}

function splitLine(text: string): Sentence[] {
  const sentences: Sentence[] = [];
  const pattern = /[^.!?…]+(?:[.!?…]+["»”’)\]]*|$)/gu;
  let match: RegExpExecArray | null;
  let pendingStart = -1;
  while ((match = pattern.exec(text))) {
    if (match[0].length === 0) {
      pattern.lastIndex++;
      continue;
    }
    const start = pendingStart >= 0 ? pendingStart : match.index;
    const end = match.index + match[0].length;
    const chunk = text.slice(start, end);
    const next = text.slice(end).match(/^\s*(\S)/)?.[1] ?? "";
    const continues = ABBREVIATIONS.test(chunk.trimEnd()) || (next !== "" && /[\p{Ll}\p{N},;:]/u.test(next));
    if (continues && end < text.length) {
      pendingStart = start;
      continue;
    }
    pendingStart = -1;
    const trimmed = chunk.trim();
    if (trimmed) {
      const offset = start + chunk.indexOf(trimmed);
      sentences.push({ text: trimmed, start: offset, end: offset + trimmed.length, words: countWords(trimmed) });
    }
  }
  return sentences.filter((sentence) => sentence.words > 0);
}

const STOPWORDS: Record<string, string[]> = {
  en: ["the", "and", "of", "to", "in", "is", "that", "it", "was", "for", "with", "as", "on", "but", "not", "this", "had", "they", "from", "have"],
  fr: ["le", "la", "les", "de", "des", "et", "un", "une", "est", "que", "qui", "dans", "pour", "pas", "je", "il", "elle", "au", "ce", "sur", "du", "ne"],
  es: ["el", "la", "los", "las", "de", "y", "que", "en", "un", "una", "es", "por", "con", "para", "no", "se", "su", "lo", "como", "pero"],
  de: ["der", "die", "das", "und", "ist", "nicht", "ein", "eine", "zu", "mit", "auf", "den", "von", "sich", "dem", "ich", "es", "auch", "wie", "aber"],
  it: ["il", "lo", "la", "di", "che", "e", "un", "una", "per", "non", "con", "sono", "del", "della", "le", "gli", "ma", "come", "nel", "anche"],
  pt: ["o", "a", "os", "as", "de", "que", "e", "um", "uma", "para", "com", "nao", "em", "do", "da", "se", "por", "mais", "como", "mas"],
};

export type Language = keyof typeof STOPWORDS | "unknown";

export function detectLanguage(text: string): string {
  const counts = new Map<string, number>();
  for (const token of tokenize(text.slice(0, 6000))) counts.set(token.norm, (counts.get(token.norm) ?? 0) + 1);
  let best = "unknown";
  let bestScore = 0;
  for (const [language, words] of Object.entries(STOPWORDS)) {
    const score = words.reduce((sum, word) => sum + (counts.get(word) ?? 0), 0);
    if (score > bestScore) {
      best = language;
      bestScore = score;
    }
  }
  return bestScore >= 3 ? best : "unknown";
}

export function mean(values: number[]): number {
  return values.length ? values.reduce((sum, value) => sum + value, 0) / values.length : 0;
}

export function stdev(values: number[]): number {
  if (values.length < 2) return 0;
  const average = mean(values);
  return Math.sqrt(mean(values.map((value) => (value - average) ** 2)));
}

export const clamp = (value: number, low: number, high: number) => Math.min(high, Math.max(low, value));

export const sigmoid = (value: number) => 1 / (1 + Math.exp(-value));

export function truncate(text: string, max: number): string {
  const clean = text.replace(/\s+/g, " ").trim();
  return clean.length <= max ? clean : `${clean.slice(0, max - 1).trimEnd()}…`;
}

export async function mapLimit<T, R>(items: T[], limit: number, task: (item: T, index: number) => Promise<R>): Promise<R[]> {
  const results = new Array<R>(items.length);
  let cursor = 0;
  const workers = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (cursor < items.length) {
      const index = cursor++;
      results[index] = await task(items[index], index);
    }
  });
  await Promise.all(workers);
  return results;
}
