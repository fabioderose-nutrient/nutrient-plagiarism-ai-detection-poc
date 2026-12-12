import { config } from "../config.ts";
import { cached } from "../lib/cache.ts";
import { webSearch } from "../lib/openai.ts";
import { tokenize, truncate } from "../lib/text.ts";

export interface Candidate {
  url: string;
  provider: string;
}

const AGENT = "plagiarism-ai-detection-poc/0.1";

/** Wikimedia asks clients to stay sequential: all calls share one paced queue. */
let wikiQueue: Promise<unknown> = Promise.resolve();
/** Set when Wikimedia answers 429: lookups are skipped until then instead of stalling the analysis. */
let wikiPausedUntil = 0;

export const wikimediaPaused = () => Date.now() < wikiPausedUntil;

function wikiGet(url: string): Promise<any> {
  return cached("wiki", url, () => {
    const task = wikiQueue.then(async () => {
      if (wikimediaPaused()) return null;
      const res = await fetch(url, { headers: { "User-Agent": AGENT }, signal: AbortSignal.timeout(15_000) }).catch(() => null);
      if (res?.ok) return res.json();
      if (res?.status === 429) wikiPausedUntil = Date.now() + (Number(res.headers.get("retry-after")) || 60) * 1000;
      return null;
    });
    wikiQueue = task.then(() => new Promise((resolve) => setTimeout(resolve, 400)), () => undefined);
    return task;
  });
}

/**
 * Picks short, distinctive word sequences to use as exact-phrase queries:
 * one from each half of the passage, never crossing a sentence boundary.
 */
export function fingerprints(text: string, size = 8): string[] {
  const tokens = tokenize(text);
  const scored: { phrase: string; score: number; position: number }[] = [];
  for (let i = 0; i + size <= tokens.length; i++) {
    const phrase = text.slice(tokens[i].start, tokens[i + size - 1].end);
    if (/[.;:!?()«»"“”—–\n\[\]]/.test(phrase)) continue;
    const score = tokens.slice(i, i + size).reduce((sum, token) => sum + Math.min(token.norm.length, 10), 0);
    scored.push({ phrase: phrase.replace(/\s+/g, " "), score, position: i / tokens.length });
  }
  const pick = (from: number, to: number) => scored.filter((entry) => entry.position >= from && entry.position < to).sort((a, b) => b.score - a.score)[0];
  return [pick(0, 0.5), pick(0.5, 1.01)].filter(Boolean).map((entry) => entry.phrase);
}

async function wikiSearch(project: "wikipedia" | "wikisource", language: string, query: string): Promise<Candidate[]> {
  const host = `${language}.${project}.org`;
  const data = await wikiGet(
    `https://${host}/w/api.php?action=query&list=search&srlimit=3&format=json&srsearch=${encodeURIComponent(query)}`,
  );
  return (data?.query?.search ?? []).map((hit: any) => ({
    url: `https://${host}/wiki/${encodeURIComponent(String(hit.title).replace(/ /g, "_"))}`,
    provider: project === "wikipedia" ? "Wikipedia" : "Wikisource",
  }));
}

/** Names and figures of the passage, used to find the article a reworded passage was built from. */
export function keywords(text: string, limit = 6): string[] {
  const picked: string[] = [];
  for (const match of text.matchAll(/(?<![.!?…]\s|^)\b(\p{Lu}[\p{L}'’-]{3,})/gu)) {
    if (!picked.includes(match[1])) picked.push(match[1]);
  }
  if (picked.length < 3) {
    const long = tokenize(text).map((token) => text.slice(token.start, token.end)).filter((word) => word.length >= 8);
    for (const word of long.sort((a, b) => b.length - a.length)) if (!picked.includes(word)) picked.push(word);
  }
  return picked.slice(0, limit);
}

/**
 * Free lookups on Wikipedia and Wikisource in the passage language:
 * exact phrases for copied text, plus a keyword query for reworded text.
 */
export async function searchWikimedia(text: string, language: string): Promise<Candidate[]> {
  const lang = ["en", "fr", "es", "de", "it", "pt"].includes(language) ? language : "en";
  const phrases = fingerprints(text);
  if (phrases.length === 0) return [];
  // Both phrases go in one query per project to keep the request count low.
  const query = phrases.map((phrase) => `"${phrase}"`).join(" OR ");
  const terms = keywords(text);
  const [articles, books, topical] = await Promise.all([
    wikiSearch("wikipedia", lang, query),
    wikiSearch("wikisource", lang, query),
    terms.length >= 3 ? wikiSearch("wikipedia", lang, terms.join(" ")).then((hits) => hits.slice(0, 2)) : Promise.resolve([]),
  ]);
  return [...articles, ...books, ...topical];
}

/** Open-web lookup through the hosted search tool. One call per passage. */
export async function searchOpenWeb(text: string): Promise<Candidate[]> {
  const prompt =
    "Find web pages that contain the passage below, either word for word or closely reworded. " +
    "Run exact-phrase searches on its most distinctive sentences. " +
    "Reply with a JSON array of at most 5 URLs of pages that really contain this text, most likely original first. Reply [] if you find none.\n\n" +
    `Passage:\n"""${truncate(text, 1100)}"""`;
  const result = await webSearch(config.models.search, prompt).catch(() => ({ text: "", urls: [] as string[] }));
  return result.urls.slice(0, 6).map((url) => ({ url: url.replace(/[?&]utm_source=openai$/, ""), provider: "Web search" }));
}
