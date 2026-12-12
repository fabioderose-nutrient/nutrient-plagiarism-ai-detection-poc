/**
 * End-to-end check of both detectors, without the viewer.
 *
 *   npm run eval              sample PDFs: every paragraph against samples/ground-truth.json
 *   npm run eval -- --benchmark   adds the human vs machine benchmark (96 passages, downloads public text)
 */
import { readFile } from "node:fs/promises";
import path from "node:path";
import { detectAi } from "../server/ai/index.ts";
import { rootDir } from "../server/config.ts";
import { usage } from "../server/lib/openai.ts";
import { detectLanguage, mapLimit, truncate } from "../server/lib/text.ts";
import { detectPlagiarism } from "../server/plagiarism/index.ts";
import { loadCorpus } from "./corpus.ts";

interface Truth {
  title: string;
  paragraphs: { origin: "ai" | "web-verbatim" | "web-edited" | "web-paraphrase"; text: string; note: string; sourceUrl?: string }[];
}

const pad = (value: string | number, width: number) => String(value).padEnd(width).slice(0, width);
let failures = 0;

async function samples() {
  const truth: Record<string, Truth> = JSON.parse(await readFile(path.join(rootDir, "samples", "ground-truth.json"), "utf8"));
  for (const [file, document] of Object.entries(truth)) {
    const language = detectLanguage(document.paragraphs.map((paragraph) => paragraph.text).join(" "));
    console.log(`\n${file} (${language})`);
    console.log(`  ${pad("origin", 15)} ${pad("AI", 5)} ${pad("copied", 7)} ${pad("match", 11)} ${pad("source", 24)} check  text`);
    const rows = await mapLimit(document.paragraphs, 4, async (paragraph, index) => {
      const id = `${file}-${index}`;
      const [ai, copy] = await Promise.all([detectAi({ id, text: paragraph.text }, language), detectPlagiarism(id, paragraph.text, language, { openWeb: true })]);
      const best = copy.sources[0];
      // Public text lives on many mirrors, so any source that really contains the passage counts.
      const ok =
        paragraph.origin === "ai" ? ai.probability >= 60 && copy.score < 20
        : paragraph.origin === "web-verbatim" ? copy.score >= 70 && ai.probability < 30
        : paragraph.origin === "web-edited" ? copy.score >= 50
        : copy.score >= 40;
      return { paragraph, ai, copy, best, ok };
    });
    for (const { paragraph, ai, copy, best, ok } of rows) {
      if (!ok) failures++;
      console.log(
        `  ${pad(paragraph.origin, 15)} ${pad(`${ai.probability}%`, 5)} ${pad(`${copy.score}%`, 7)} ${pad(best?.kind ?? "-", 11)} ${pad(best?.domain ?? "-", 24)} ${ok ? "ok    " : "FAIL  "} ${truncate(paragraph.text, 50)}`,
      );
    }
  }
}

async function benchmark() {
  const corpus = await loadCorpus();
  const verdicts = await mapLimit(corpus, 6, (sample) => detectAi({ id: sample.id, text: sample.text }, sample.language));
  const human = verdicts.filter((_, index) => corpus[index].label === "human").map((verdict) => verdict.probability);
  const machine = verdicts.filter((_, index) => corpus[index].label === "ai").map((verdict) => verdict.probability);
  let wins = 0;
  for (const a of machine) for (const h of human) wins += a > h ? 1 : a === h ? 0.5 : 0;
  const count = (values: number[], low: number, high: number) => values.filter((value) => value >= low && value < high).length;
  console.log(`\nBenchmark: ${human.length} human passages, ${machine.length} machine passages`);
  console.log(`  AUC ${(wins / (machine.length * human.length)).toFixed(3)}`);
  console.log(`  ${pad("", 9)} ${pad("<30%", 7)} ${pad("30-60%", 7)} ${pad("60-90%", 7)} >=90%`);
  for (const [name, values] of [["human", human], ["machine", machine]] as const) {
    console.log(`  ${pad(name, 9)} ${pad(count(values, 0, 30), 7)} ${pad(count(values, 30, 60), 7)} ${pad(count(values, 60, 90), 7)} ${count(values, 90, 101)}`);
  }
}

await samples();
if (process.argv.includes("--benchmark")) await benchmark();
console.log(`\nOpenAI usage: ${usage.calls} calls (${usage.cachedCalls} served from cache), ${usage.inputTokens} input and ${usage.outputTokens} output tokens`);
console.log(failures ? `${failures} paragraph(s) did not match the ground truth` : "All sample paragraphs match the ground truth");
