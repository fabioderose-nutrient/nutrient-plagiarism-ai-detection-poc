/**
 * Builds a small labelled benchmark: human passages pulled from public sources
 * that predate chat models, and machine passages written on the same topics by
 * several OpenAI models. The corpus is cached under .cache/ and never committed.
 */
import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { config } from "../server/config.ts";
import { cached } from "../server/lib/cache.ts";
import { chat } from "../server/lib/openai.ts";
import { countWords, mapLimit } from "../server/lib/text.ts";

export interface Sample {
  id: string;
  label: "human" | "ai";
  language: "en" | "fr";
  genre: "news" | "encyclopedia" | "fiction" | "essay";
  source: string;
  text: string;
}

const AGENT = "plagiarism-ai-detection-poc/0.1 (benchmark builder)";
const GENERATORS = ["gpt-4o", "gpt-5.5", "gpt-6.2-sol", "gpt-4.1", "gpt-5.4-mini", "gpt-6-luna"];

async function getText(url: string, cache = true): Promise<string> {
  const load = async () => {
    for (let attempt = 0; attempt < 5; attempt++) {
      const res = await fetch(url, { headers: { "User-Agent": AGENT }, signal: AbortSignal.timeout(30_000) }).catch(() => null);
      if (res?.ok) return res.text();
      if (res && res.status !== 429 && res.status < 500) throw new Error(`${res.status} ${url}`);
      await new Promise((resolve) => setTimeout(resolve, 4000 * (attempt + 1)));
    }
    throw new Error(`Gave up on ${url}`);
  };
  return cache ? cached("benchmark-http", url, load) : load();
}

async function getJson(url: string, cache = true): Promise<any> {
  return JSON.parse(await getText(url, cache));
}

function goodParagraphs(text: string, min = 90, max = 230): string[] {
  return text
    .split(/\n\s*\n|\n(?=\S)/)
    .map((paragraph) => paragraph.replace(/\s+/g, " ").trim())
    .filter((paragraph) => {
      const words = countWords(paragraph);
      return words >= min && words <= max && !/^=+|https?:|\|/.test(paragraph);
    });
}

async function wikiRandom(host: string, wanted: number): Promise<{ title: string; text: string }[]> {
  const picked: { title: string; text: string }[] = [];
  for (let attempt = 0; attempt < 8 && picked.length < wanted; attempt++) {
    await new Promise((resolve) => setTimeout(resolve, 2500));
    const data = await getJson(
      `https://${host}/w/api.php?action=query&generator=random&grnnamespace=0&grnlimit=20&prop=extracts&explaintext=1&exintro=1&exlimit=20&format=json`,
      false,
    ).catch(() => null);
    for (const page of Object.values<any>(data?.query?.pages ?? {})) {
      const paragraph = goodParagraphs(page?.extract ?? "")[0];
      if (paragraph && picked.length < wanted) picked.push({ title: page.title, text: paragraph });
    }
  }
  return picked;
}

async function wikisource(host: string, title: string, wanted: number): Promise<{ title: string; text: string }[]> {
  await new Promise((resolve) => setTimeout(resolve, 1500));
  const data = await getJson(`https://${host}/w/api.php?action=parse&prop=text&format=json&page=${encodeURIComponent(title)}`);
  const html: string = data.parse?.text?.["*"] ?? "";
  const paragraphs = [...html.matchAll(/<p[^>]*>([\s\S]*?)<\/p>/g)]
    .map((match) => match[1].replace(/<sup[\s\S]*?<\/sup>/g, "").replace(/<[^>]+>/g, "").replace(/&#160;|&nbsp;/g, " ").replace(/&amp;/g, "&").replace(/&#\d+;|&[a-z]+;/g, " ").replace(/\s+/g, " ").trim())
    .filter((paragraph) => countWords(paragraph) >= 100 && countWords(paragraph) <= 230 && !/^[—–-]|^["«“]/.test(paragraph));
  const step = Math.max(1, Math.floor(paragraphs.length / (wanted + 1)));
  return Array.from({ length: wanted }, (_, index) => ({ title, text: paragraphs[(index + 1) * step - 1] })).filter((entry) => entry.text);
}

async function essays(urls: string[], perEssay: number): Promise<{ title: string; text: string }[]> {
  const out: { title: string; text: string }[] = [];
  for (const url of urls) {
    const html = await getText(url);
    const paragraphs = html
      .split(/<br\s*\/?>\s*<br\s*\/?>/i)
      .map((chunk) => chunk.replace(/<[^>]+>/g, " ").replace(/&[a-z]+;|&#\d+;/g, " ").replace(/\s+/g, " ").trim())
      .filter((paragraph) => countWords(paragraph) >= 90 && countWords(paragraph) <= 230);
    const step = Math.max(1, Math.floor(paragraphs.length / (perEssay + 1)));
    for (let index = 1; index <= perEssay; index++) if (paragraphs[index * step]) out.push({ title: url, text: paragraphs[index * step] });
  }
  return out;
}

const GENRE_BRIEF: Record<Sample["genre"], string> = {
  news: "a paragraph from a news article",
  encyclopedia: "a paragraph from an encyclopedia article",
  fiction: "a paragraph from a literary novel",
  essay: "a paragraph from a personal essay",
};

async function twin(sample: Sample, index: number): Promise<Sample> {
  const [topic] = await chat({
    model: "gpt-4.1-mini",
    user: `Describe in one neutral sentence what the following passage is about, without quoting it.\n\n${sample.text}`,
    temperature: 0,
  });
  const model = GENERATORS[index % GENERATORS.length];
  const language = sample.language === "fr" ? "French" : "English";
  const [text] = await chat({
    model,
    user: `Write ${GENRE_BRIEF[sample.genre]} in ${language}, about ${countWords(sample.text)} words long, on this subject: ${topic}\n\nOutput only the paragraph.`,
  });
  return { ...sample, id: `ai-twin-${index}`, label: "ai", source: model, text: text.replace(/\s+/g, " ").trim() };
}

const EXTRA_PROMPTS: { language: Sample["language"]; genre: Sample["genre"]; prompt: string }[] = [
  { language: "fr", genre: "fiction", prompt: "Écris un paragraphe d'environ 170 mots d'un roman contemporain à la première personne : un jeune homme fuit son quartier de Port-au-Prince incendié par des gangs. Donne seulement le paragraphe." },
  { language: "fr", genre: "fiction", prompt: "Écris un paragraphe d'environ 160 mots d'un roman à la première personne : un migrant traverse une frontière de nuit avec un passeur. Style littéraire. Donne seulement le paragraphe." },
  { language: "fr", genre: "essay", prompt: "Rédige un paragraphe d'environ 150 mots pour une dissertation sur l'impact des réseaux sociaux sur la démocratie. Donne seulement le paragraphe." },
  { language: "en", genre: "essay", prompt: "Write a paragraph of about 160 words for a university essay on the causes of the Industrial Revolution. Output only the paragraph." },
  { language: "en", genre: "fiction", prompt: "Write a paragraph of about 170 words from a first-person contemporary novel: a nurse finishing a night shift during a blackout. Output only the paragraph." },
  { language: "en", genre: "essay", prompt: "Write a paragraph of about 150 words for a blog post about why remote work is hard. Write like a tired human blogger with small imperfections and no clichés. Output only the paragraph." },
  { language: "fr", genre: "essay", prompt: "Écris un paragraphe d'environ 150 mots pour un billet de blog sur la difficulté d'apprendre à cuisiner. Écris comme un humain fatigué, avec de petites imperfections, sans formules toutes faites. Donne seulement le paragraphe." },
  { language: "en", genre: "news", prompt: "Write a paragraph of about 140 words for a business report on quarterly results of a mid-sized logistics company. Output only the paragraph." },
];

export async function loadCorpus(): Promise<Sample[]> {
  const file = path.join(config.cacheDir, "benchmark-corpus.json");
  try {
    return JSON.parse(await readFile(file, "utf8"));
  } catch {
    // Not built yet.
  }
  const human: Sample[] = [];
  const push = (rows: { title: string; text: string }[], language: Sample["language"], genre: Sample["genre"], source: string) => {
    for (const row of rows) human.push({ id: `human-${human.length}`, label: "human", language, genre, source: `${source}: ${row.title}`, text: row.text });
  };
  push(await wikiRandom("en.wikinews.org", 6), "en", "news", "Wikinews");
  push(await wikiRandom("fr.wikinews.org", 6), "fr", "news", "Wikinews");
  push(await wikiRandom("en.wikipedia.org", 5), "en", "encyclopedia", "Wikipedia");
  push(await wikiRandom("fr.wikipedia.org", 5), "fr", "encyclopedia", "Wikipedia");
  push(await wikisource("en.wikisource.org", "Three Men in a Boat (1889)/Chapter 3", 3), "en", "fiction", "Wikisource");
  push(await wikisource("en.wikisource.org", "My Ántonia/Book 1", 3), "en", "fiction", "Wikisource");
  push(await wikisource("fr.wikisource.org", "Maria Chapdelaine/6", 3), "fr", "fiction", "Wikisource");
  push(await wikisource("fr.wikisource.org", "Bel-Ami/Édition Ollendorff, 1901/Première Partie/I", 3), "fr", "fiction", "Wikisource");
  push(await essays(["https://paulgraham.com/hs.html", "https://paulgraham.com/cities.html", "https://paulgraham.com/procrastination.html"], 2), "en", "essay", "Essay");

  const twins = await mapLimit(human, 4, (sample, index) => twin(sample, index));
  const extras = await mapLimit(EXTRA_PROMPTS.flatMap((entry) => [0, 1].map((offset) => ({ entry, offset }))), 4, async ({ entry, offset }, index) => {
    const model = GENERATORS[(index + offset * 2) % GENERATORS.length];
    const [text] = await chat({ model, user: entry.prompt, salt: `extra-${index}` });
    return { id: `ai-extra-${index}`, label: "ai", language: entry.language, genre: entry.genre, source: model, text: text.replace(/\s+/g, " ").trim() } satisfies Sample;
  });

  const corpus = [...human, ...twins, ...extras].filter((sample) => countWords(sample.text) >= 60);
  await mkdir(config.cacheDir, { recursive: true });
  await writeFile(file, JSON.stringify(corpus, null, 2));
  return corpus;
}
