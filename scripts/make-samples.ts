/**
 * Builds the demo PDFs in samples/ from scratch, together with a ground-truth
 * file that records where every paragraph came from. Sources are public:
 * Wikipedia and Wikisource text (CC BY-SA / public domain) and text generated
 * on purpose with OpenAI models.
 */
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { PDFDocument, StandardFonts, rgb, type PDFFont } from "pdf-lib";
import { rootDir } from "../server/config.ts";
import { cached } from "../server/lib/cache.ts";
import { chat } from "../server/lib/openai.ts";
import { countWords } from "../server/lib/text.ts";

type Origin = "ai" | "web-verbatim" | "web-edited" | "web-paraphrase" | "heading";

interface Block {
  origin: Origin;
  text: string;
  note: string;
  sourceUrl?: string;
}

const AGENT = "plagiarism-ai-detection-poc/0.1 (sample builder)";

async function getJson(url: string): Promise<any> {
  return cached("sample-http", url, async () => {
    for (let attempt = 0; attempt < 5; attempt++) {
      const res = await fetch(url, { headers: { "User-Agent": AGENT }, signal: AbortSignal.timeout(30_000) }).catch(() => null);
      if (res?.ok) return res.json();
      await new Promise((resolve) => setTimeout(resolve, 3000 * (attempt + 1)));
    }
    throw new Error(`Could not fetch ${url}`);
  });
}

async function wikipediaParagraphs(title: string, language = "en"): Promise<string[]> {
  const data = await getJson(
    `https://${language}.wikipedia.org/w/api.php?action=query&prop=extracts&explaintext=1&format=json&redirects=1&titles=${encodeURIComponent(title)}`,
  );
  const page: any = Object.values(data.query.pages)[0];
  return String(page.extract)
    .split(/\n+/)
    .map((paragraph) => paragraph.trim())
    .filter((paragraph) => countWords(paragraph) >= 80 && countWords(paragraph) <= 190 && !paragraph.startsWith("="));
}

async function wikisourceParagraphs(title: string, language: string): Promise<string[]> {
  const data = await getJson(`https://${language}.wikisource.org/w/api.php?action=parse&prop=text&format=json&page=${encodeURIComponent(title)}`);
  const html: string = data.parse.text["*"];
  return [...html.matchAll(/<p[^>]*>([\s\S]*?)<\/p>/g)]
    .map((match) =>
      match[1]
        .replace(/<sup[\s\S]*?<\/sup>/g, "")
        .replace(/<[^>]+>/g, "")
        .replace(/&#160;|&nbsp;/g, " ")
        .replace(/&amp;/g, "&")
        .replace(/&#\d+;|&[a-z]+;/g, " ")
        .replace(/\s+/g, " ")
        .trim(),
    )
    .filter((paragraph) => countWords(paragraph) >= 70 && countWords(paragraph) <= 200);
}

async function generate(model: string, prompt: string): Promise<string> {
  const [text] = await chat({ model, user: `${prompt}\n\nOutput only the text, with no title and no formatting.` });
  return text.trim();
}

const wikiUrl = (title: string, language = "en") => `https://${language}.wikipedia.org/wiki/${encodeURIComponent(title.replace(/ /g, "_"))}`;

/** Swaps a few words by hand-written rules, the way a student disguises a pasted paragraph. */
function lightlyEdit(text: string): string {
  const swaps: [RegExp, string][] = [
    [/\bbuilt\b/g, "constructed"], [/\bused\b/g, "employed"], [/\bmany\b/g, "numerous"], [/\bbecause\b/g, "since"],
    [/\bHowever\b/g, "Nevertheless"], [/\balso\b/g, "additionally"], [/\bbegan\b/g, "started"], [/\blarge\b/g, "big"],
    [/\bfirst\b/, "earliest"], [/\bshow\b/g, "display"], [/\bimportant\b/g, "significant"],
  ];
  return swaps.reduce((value, [pattern, replacement]) => value.replace(pattern, replacement), text);
}

function encodable(font: PDFFont, text: string): string {
  let out = "";
  for (const char of text.normalize("NFC").replace(/[   ]/g, " ").replace(/[′ʹ]/g, "'")) {
    try {
      font.encodeText(char);
      out += char;
    } catch {
      // Character outside the standard font: dropped.
    }
  }
  return out.replace(/ {2,}/g, " ");
}

async function writePdf(file: string, title: string, subtitle: string, blocks: Block[]): Promise<void> {
  const pdf = await PDFDocument.create();
  pdf.setTitle(title);
  const serif = await pdf.embedFont(StandardFonts.TimesRoman);
  const bold = await pdf.embedFont(StandardFonts.HelveticaBold);
  const sans = await pdf.embedFont(StandardFonts.Helvetica);
  const size = { width: 595.28, height: 841.89 };
  const margin = 68;
  const fontSize = 11.5;
  const leading = 16.5;
  let page = pdf.addPage([size.width, size.height]);
  let y = size.height - margin;

  const ensure = (needed: number) => {
    if (y - needed < margin) {
      page = pdf.addPage([size.width, size.height]);
      y = size.height - margin;
    }
  };

  page.drawText(encodable(bold, title), { x: margin, y: y - 18, size: 18, font: bold, color: rgb(0.1, 0.1, 0.12) });
  y -= 40;
  page.drawText(encodable(sans, subtitle), { x: margin, y, size: 9.5, font: sans, color: rgb(0.45, 0.45, 0.5) });
  y -= 30;

  for (const block of blocks) {
    if (block.origin === "heading") {
      ensure(48);
      y -= 8;
      page.drawText(encodable(bold, block.text), { x: margin, y, size: 12.5, font: bold, color: rgb(0.1, 0.1, 0.12) });
      y -= 22;
      continue;
    }
    const words = encodable(serif, block.text).split(/\s+/);
    const lines: string[] = [];
    let line = "";
    for (const word of words) {
      const candidate = line ? `${line} ${word}` : word;
      if (serif.widthOfTextAtSize(candidate, fontSize) > size.width - 2 * margin && line) {
        lines.push(line);
        line = word;
      } else {
        line = candidate;
      }
    }
    if (line) lines.push(line);
    ensure(Math.min(lines.length, 4) * leading);
    for (const text of lines) {
      ensure(leading);
      page.drawText(text, { x: margin, y, size: fontSize, font: serif, color: rgb(0.12, 0.12, 0.14) });
      y -= leading;
    }
    y -= 11;
  }
  await writeFile(file, await pdf.save());
}

async function buildEssay(): Promise<{ title: string; blocks: Block[] }> {
  const lighthouse = await wikipediaParagraphs("Lighthouse");
  const fresnel = await wikipediaParagraphs("Fresnel lens");
  const eddystone = await wikipediaParagraphs("Eddystone Lighthouse");
  const britannica = await wikisourceParagraphs("1911 Encyclopædia Britannica/Lighthouse", "en").catch(() => [] as string[]);
  const reworded = await generate(
    "gpt-4.1",
    `Reword the following paragraph sentence by sentence. Keep every fact and the order of ideas, but change the wording and sentence structure so that it does not look copied.\n\n${eddystone[1] ?? eddystone[0]}`,
  );
  const blocks: Block[] = [
    { origin: "ai", note: "Generated with gpt-4o", text: await generate("gpt-4o", "Write the opening paragraph (about 130 words) of a student essay on the history and importance of lighthouses.") },
    { origin: "heading", note: "", text: "1. How a lighthouse works" },
    { origin: "web-verbatim", note: "Copied word for word from Wikipedia, article Lighthouse", sourceUrl: wikiUrl("Lighthouse"), text: lighthouse[1] ?? lighthouse[0] },
    { origin: "web-verbatim", note: "Copied word for word from Wikipedia, article Fresnel lens", sourceUrl: wikiUrl("Fresnel lens"), text: fresnel[0] },
    { origin: "ai", note: "Generated with gpt-5.5", text: await generate("gpt-5.5", "Write one paragraph (about 140 words) for a student essay describing the daily life and duties of a lighthouse keeper in the nineteenth century.") },
    { origin: "heading", note: "", text: "2. Famous towers" },
    { origin: "web-edited", note: "Copied from Wikipedia, article Lighthouse, with a few words swapped", sourceUrl: wikiUrl("Lighthouse"), text: lightlyEdit(lighthouse[3] ?? lighthouse[2]) },
    { origin: "web-paraphrase", note: "Wikipedia paragraph on the Eddystone Lighthouse, reworded sentence by sentence with gpt-4.1", sourceUrl: wikiUrl("Eddystone Lighthouse"), text: reworded },
  ];
  if (britannica.length > 2) {
    blocks.push({
      origin: "web-verbatim", note: "Copied word for word from the 1911 Encyclopaedia Britannica (public domain, human-written)",
      sourceUrl: "https://en.wikisource.org/wiki/1911_Encyclop%C3%A6dia_Britannica/Lighthouse", text: britannica[2],
    });
  }
  blocks.push(
    { origin: "heading", note: "", text: "3. Conclusion" },
    { origin: "ai", note: "Generated with gpt-6.2-sol", text: await generate("gpt-6.2-sol", "Write the concluding paragraph (about 120 words) of a student essay on why lighthouses still matter in the age of satellite navigation.") },
  );
  return { title: "Lighthouses: Engineering at the Edge of the Sea", blocks };
}

async function buildStory(): Promise<{ title: string; blocks: Block[] }> {
  const story = await generate(
    "gpt-5.5",
    "Write a literary short story of about 650 words, in the first person, about a night ferry crossing during which the narrator decides to leave their home town for good. Use six paragraphs separated by blank lines.",
  );
  return {
    title: "The Night Ferry",
    blocks: story.split(/\n\s*\n/).map((text) => ({ origin: "ai" as const, note: "Generated with gpt-5.5", text: text.replace(/\s+/g, " ").trim() })).filter((block) => block.text),
  };
}

async function buildClassic(): Promise<{ title: string; blocks: Block[] }> {
  const title = "Bel-Ami/Édition Ollendorff, 1901/Première Partie/I";
  const paragraphs = (await wikisourceParagraphs(title, "fr")).slice(1, 8);
  return {
    title: "Excerpt from a French novel of 1885",
    blocks: paragraphs.map((text) => ({
      origin: "web-verbatim" as const,
      note: "Human-written, public domain (Maupassant, Bel-Ami, 1885), copied from Wikisource",
      sourceUrl: `https://fr.wikisource.org/wiki/${encodeURIComponent(title.replace(/ /g, "_"))}`,
      text,
    })),
  };
}

const outDir = path.join(rootDir, "samples");
await mkdir(outDir, { recursive: true });
const documents = [
  { file: "01-student-essay-mixed-sources.pdf", subtitle: "Synthetic sample: AI-written paragraphs mixed with copied and reworded web text", build: buildEssay },
  { file: "02-short-story-ai-generated.pdf", subtitle: "Synthetic sample: entirely machine-written", build: buildStory },
  { file: "03-classic-novel-human-written.pdf", subtitle: "Synthetic sample: human-written public domain text that is available online", build: buildClassic },
];
const truth: Record<string, { title: string; paragraphs: Block[] }> = {};
for (const document of documents) {
  const { title, blocks } = await document.build();
  await writePdf(path.join(outDir, document.file), title, document.subtitle, blocks);
  truth[document.file] = { title, paragraphs: blocks.filter((block) => block.origin !== "heading") };
  console.log(`${document.file}: ${blocks.length} blocks, ${blocks.reduce((sum, block) => sum + countWords(block.text), 0)} words`);
}
await writeFile(path.join(outDir, "ground-truth.json"), JSON.stringify(truth, null, 2));
