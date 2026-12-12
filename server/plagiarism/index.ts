import { config } from "../config.ts";
import { embed } from "../lib/openai.ts";
import { countWords, mapLimit, splitSentences, tokenize, truncate, type Token } from "../lib/text.ts";
import { align, type Alignment } from "./align.ts";
import { fetchPage, type Page } from "./fetchPage.ts";
import { searchOpenWeb, searchWikimedia, wikimediaPaused, type Candidate } from "./search.ts";

export interface Excerpt {
  /** Original text of the source around the match. */
  text: string;
  /** Character range of the matched part inside `text`. */
  markStart: number;
  markEnd: number;
}

export interface SourceMatch {
  url: string;
  title: string;
  domain: string;
  provider: string;
  kind: "verbatim" | "near" | "partial" | "paraphrase";
  /** Share of the passage found in this source, 0 to 100. */
  similarity: number;
  matchedWords: number;
  /**
   * True when the page names the title or the author of the work under review:
   * an excerpt, a review or a reading site that quotes the document, rather
   * than a text it was copied from.
   */
  quotesWork: boolean;
  /** Character ranges of the passage that match this source. */
  spans: { start: number; end: number }[];
  excerpts: Excerpt[];
}

export interface PlagiarismResult {
  id: string;
  words: number;
  /** Share of the passage found in the best source that does not quote the work itself, 0 to 100. */
  score: number;
  coveredWords: number;
  /** Every matching page, best first. Those with `quotesWork` are left out of the score. */
  sources: SourceMatch[];
  /** Number of candidate pages that were downloaded and compared. */
  checked: number;
  /** Lookups that could not run, e.g. a provider that was rate limiting. */
  skipped: string[];
}

export const MIN_WORDS = 12;

interface Loaded {
  candidate: Candidate;
  page: Page;
  tokens: Token[];
  quotesWork: boolean;
}

export interface Work {
  title?: string;
  author?: string;
}

const foldPhrase = (text: string | undefined) => tokenize(text ?? "").map((token) => token.norm);

/**
 * Phrases that identify the work under review: its title and its author's
 * full name. One-word values are kept only when long enough to be distinctive.
 */
export function workPhrases(work: Work | undefined): string[] {
  const phrases: string[] = [];
  const title = foldPhrase(work?.title);
  if (title.length >= 2 || (title.length === 1 && title[0].length >= 7)) phrases.push(` ${title.join(" ")} `);
  const author = foldPhrase(work?.author);
  if (author.length >= 2) phrases.push(` ${author.join(" ")} `);
  return phrases;
}

export function namesWork(page: Page, tokens: Token[], phrases: string[]): boolean {
  if (phrases.length === 0) return false;
  const title = ` ${foldPhrase(page.title).join(" ")} `;
  const body = ` ${tokens.slice(0, 60_000).map((token) => token.norm).join(" ")} `;
  return phrases.some((phrase) => title.includes(phrase) || body.includes(phrase));
}

/** Re-checks already downloaded pages against a new title or author, without any search or model call. */
export async function pagesNamingWork(urls: string[], work: Work): Promise<Record<string, boolean>> {
  const phrases = workPhrases(work);
  const entries = await mapLimit(urls.slice(0, 200), 6, async (url) => {
    const page = phrases.length ? await fetchPage(url) : null;
    return [url, page ? namesWork(page, tokenize(page.text), phrases) : false] as const;
  });
  return Object.fromEntries(entries);
}

function excerptFor(source: string, start: number, end: number): Excerpt {
  let from = start;
  for (let i = start - 1; i >= Math.max(0, start - 160); i--) {
    if (/[.!?\n]/.test(source[i])) break;
    from = i;
  }
  let to = end;
  for (let i = end; i < Math.min(source.length, end + 160); i++) {
    to = i + 1;
    if (/[.!?\n]/.test(source[i])) break;
  }
  const lead = source.slice(from, start).replace(/^\s+/, "");
  const match = source.slice(start, end);
  const tail = source.slice(end, to).replace(/\s+$/, "");
  return { text: lead + match + tail, markStart: lead.length, markEnd: lead.length + match.length };
}

function domainOf(url: string): string {
  try {
    return new URL(url).hostname.replace(/^www\./, "");
  } catch {
    return url;
  }
}

function lexicalMatch(loaded: Loaded, alignment: Alignment): SourceMatch {
  return {
    url: loaded.page.url,
    title: truncate(loaded.page.title, 110),
    domain: domainOf(loaded.page.url),
    provider: loaded.candidate.provider,
    quotesWork: loaded.quotesWork,
    kind: alignment.coverage >= 0.75 ? "verbatim" : alignment.coverage >= 0.35 ? "near" : "partial",
    similarity: Math.round(alignment.coverage * 100),
    matchedWords: alignment.matchedWords,
    spans: alignment.spans.map((span) => ({ start: span.start, end: span.end })),
    excerpts: alignment.spans.slice(0, 3).map((span) => excerptFor(loaded.page.text, span.sourceStart, span.sourceEnd)),
  };
}

const cosine = (a: number[], b: number[]) => {
  let dot = 0;
  let normA = 0;
  let normB = 0;
  for (let i = 0; i < a.length; i++) {
    dot += a[i] * b[i];
    normA += a[i] * a[i];
    normB += b[i] * b[i];
  }
  return dot / (Math.sqrt(normA * normB) || 1);
};

const contentWords = (text: string) => new Set(tokenize(text).map((token) => token.norm).filter((word) => word.length >= 5));

/**
 * Reworded copies share few exact word runs, so they are matched by meaning:
 * each sentence of the passage is compared with the source sentences that
 * share vocabulary with it, using multilingual embeddings.
 */
async function semanticMatch(text: string, loaded: Loaded): Promise<SourceMatch | null> {
  const sentences = splitSentences(text).filter((sentence) => sentence.words >= 7);
  if (sentences.length === 0) return null;
  const sourceSentences = splitSentences(loaded.page.text.slice(0, 400_000)).filter((sentence) => sentence.words >= 6 && sentence.words <= 90);
  const sourceWords = sourceSentences.map((sentence) => contentWords(sentence.text));

  const shortlist = new Map<number, true>();
  const perSentence: number[][] = sentences.map((sentence) => {
    const wanted = contentWords(sentence.text);
    if (wanted.size < 3) return [];
    const ranked = sourceWords
      .map((words, index) => ({ index, shared: [...wanted].filter((word) => words.has(word)).length / wanted.size }))
      .filter((entry) => entry.shared >= 0.3)
      .sort((a, b) => b.shared - a.shared)
      .slice(0, 3)
      .map((entry) => entry.index);
    for (const index of ranked) shortlist.set(index, true);
    return ranked;
  });
  const sourceIndexes = [...shortlist.keys()].slice(0, 40);
  if (sourceIndexes.length === 0) return null;

  const vectors = await embed(config.models.embed, [
    ...sentences.map((sentence) => sentence.text),
    ...sourceIndexes.map((index) => sourceSentences[index].text),
  ]);
  const sourceVector = new Map(sourceIndexes.map((index, position) => [index, vectors[sentences.length + position]]));

  const pairs: { sentence: number; source: number; score: number }[] = [];
  sentences.forEach((_, position) => {
    let best = { source: -1, score: 0 };
    for (const index of perSentence[position]) {
      const vector = sourceVector.get(index);
      if (!vector) continue;
      const score = cosine(vectors[position], vector);
      if (score > best.score) best = { source: index, score };
    }
    if (best.score >= 0.75) pairs.push({ sentence: position, ...best });
  });
  const covered = pairs.reduce((sum, pair) => sum + sentences[pair.sentence].words, 0);
  const total = countWords(text);
  // One similar sentence is a shared topic, not a reworded copy: most of the passage has to line up.
  if (pairs.length === 0 || covered / total < 0.5 || (pairs.length < 2 && sentences.length > 2)) return null;

  return {
    url: loaded.page.url,
    title: truncate(loaded.page.title, 110),
    domain: domainOf(loaded.page.url),
    provider: loaded.candidate.provider,
    quotesWork: loaded.quotesWork,
    kind: "paraphrase",
    similarity: Math.round((covered / total) * 100),
    matchedWords: covered,
    spans: pairs.map((pair) => ({ start: sentences[pair.sentence].start, end: sentences[pair.sentence].end })),
    excerpts: pairs.slice(0, 3).map((pair) => {
      const sentence = sourceSentences[pair.source];
      return { text: sentence.text, markStart: 0, markEnd: sentence.text.length };
    }),
  };
}

async function load(candidates: Candidate[], phrases: string[]): Promise<Loaded[]> {
  const unique = [...new Map(candidates.map((candidate) => [candidate.url.replace(/#.*$/, ""), candidate])).values()].slice(0, 8);
  const pages = await mapLimit(unique, 4, async (candidate) => {
    const page = await fetchPage(candidate.url);
    if (!page || page.text.length <= 200) return null;
    const tokens = tokenize(page.text);
    return { candidate, page, tokens, quotesWork: namesWork(page, tokens, phrases) };
  });
  return pages.filter((entry): entry is Loaded => entry !== null);
}

async function compare(text: string, loaded: Loaded[]): Promise<SourceMatch[]> {
  const matches: SourceMatch[] = [];
  const weak: Loaded[] = [];
  for (const entry of loaded) {
    const alignment = align(text, entry.page.text, entry.tokens);
    const strong = alignment.matchedWords >= 8 && (alignment.coverage >= 0.15 || alignment.longestRun >= 10);
    if (strong) matches.push(lexicalMatch(entry, alignment));
    if (alignment.coverage < 0.3) weak.push(entry);
  }
  if (!matches.some((match) => match.similarity >= 50) && countWords(text) >= 30) {
    const reworded = await mapLimit(weak.slice(0, 3), 3, (entry) => semanticMatch(text, entry).catch(() => null));
    for (const match of reworded) {
      if (match && !matches.some((existing) => existing.url === match.url && existing.similarity >= match.similarity)) matches.push(match);
    }
  }
  return matches;
}

export interface PlagiarismOptions {
  /** When false, only the free Wikipedia and Wikisource lookups run. */
  openWeb: boolean;
  /** Title and author of the work under review, used to tell its own online excerpts from real sources. */
  work?: Work;
}

export async function detectPlagiarism(id: string, text: string, language: string, options: PlagiarismOptions): Promise<PlagiarismResult> {
  const words = countWords(text);
  const result: PlagiarismResult = { id, words, score: 0, coveredWords: 0, sources: [], checked: 0, skipped: [] };
  const phrases = workPhrases(options.work);
  if (words < MIN_WORDS) return result;

  const seen = new Set<string>();
  const run = async (candidates: Candidate[]) => {
    const fresh = candidates.filter((candidate) => !seen.has(candidate.url));
    for (const candidate of fresh) seen.add(candidate.url);
    const loaded = await load(fresh, phrases);
    result.checked += loaded.length;
    for (const match of await compare(text, loaded)) {
      const existing = result.sources.findIndex((source) => source.url === match.url);
      if (existing < 0) result.sources.push(match);
      else if (match.similarity > result.sources[existing].similarity) result.sources[existing] = match;
    }
  };

  await run(await searchWikimedia(text, language).catch(() => []));
  if (wikimediaPaused()) result.skipped.push("Wikipedia and Wikisource (rate limited)");
  // The paid open-web lookup is skipped once a free source already explains most of the passage.
  if (options.openWeb && !result.sources.some((source) => source.similarity >= 70 && !source.quotesWork)) {
    await run(await searchOpenWeb(text));
  }

  result.sources.sort((a, b) => b.similarity - a.similarity);
  result.sources = result.sources.slice(0, 6);
  const best = result.sources.find((source) => !source.quotesWork);
  if (best) {
    result.score = best.similarity;
    result.coveredWords = Math.min(words, best.matchedWords);
  }
  return result;
}
