import express from "express";
import { existsSync } from "node:fs";
import { readdir } from "node:fs/promises";
import path from "node:path";
import { detectAi } from "./ai/index.ts";
import type { AiVerdict } from "./ai/types.ts";
import { config, rootDir } from "./config.ts";
import { usage } from "./lib/openai.ts";
import { detectLanguage, mapLimit } from "./lib/text.ts";
import { detectPlagiarism, pagesNamingWork, type PlagiarismResult } from "./plagiarism/index.ts";

interface AnalyzeRequest {
  passages: { id: string; text: string; context?: string }[];
  options?: { ai?: boolean; plagiarism?: boolean; openWeb?: boolean };
  work?: { title?: string; author?: string };
}

const app = express();
app.use(express.json({ limit: "4mb" }));

const sampleDirs = [
  { dir: path.join(rootDir, "samples"), group: "Samples" },
  { dir: path.join(rootDir, "customer"), group: "Local files" },
];

app.get("/api/config", async (_req, res) => {
  const samples: { name: string; url: string; group: string }[] = [];
  for (const { dir, group } of sampleDirs) {
    const files = existsSync(dir) ? (await readdir(dir)).filter((file) => file.toLowerCase().endsWith(".pdf")).sort() : [];
    for (const file of files) samples.push({ name: file, url: `/files/${group === "Samples" ? "samples" : "local"}/${encodeURIComponent(file)}`, group });
  }
  res.json({ ready: Boolean(config.openaiKey), licenseKey: config.nutrientLicenseKey, models: config.models, samples });
});

app.use("/files/samples", express.static(sampleDirs[0].dir));
app.use("/files/local", express.static(sampleDirs[1].dir));

/**
 * Streams one JSON line per analysed passage, so the viewer can paint
 * highlights while the rest of the selection is still being processed.
 */
app.post("/api/analyze", async (req, res) => {
  const body = req.body as AnalyzeRequest;
  const passages = (body.passages ?? []).filter((passage) => passage && typeof passage.text === "string" && passage.id).slice(0, 400);
  const options = { ai: true, plagiarism: true, openWeb: true, ...body.options };
  if (!config.openaiKey) {
    res.status(503).json({ error: "OPENAI_API_KEY is not set on the server." });
    return;
  }

  res.setHeader("Content-Type", "application/x-ndjson; charset=utf-8");
  res.setHeader("Cache-Control", "no-cache");
  res.setHeader("X-Accel-Buffering", "no");
  const send = (event: unknown) => res.write(`${JSON.stringify(event)}\n`);
  let closed = false;
  res.on("close", () => (closed = true));

  const work = { title: String(body.work?.title ?? "").slice(0, 200), author: String(body.work?.author ?? "").slice(0, 120) };
  const before = { ...usage };
  const language = detectLanguage(passages.map((passage) => passage.text).join(" "));
  send({ type: "start", language, total: passages.length });

  await mapLimit(passages, 4, async (passage) => {
    if (closed) return;
    const failures: string[] = [];
    const [ai, plagiarism] = await Promise.all([
      options.ai
        ? detectAi(passage, language).catch((error: Error): AiVerdict | null => (failures.push(`AI detection: ${error.message}`), null))
        : null,
      options.plagiarism
        ? detectPlagiarism(passage.id, passage.text, language, { openWeb: options.openWeb, work }).catch(
            (error: Error): PlagiarismResult | null => (failures.push(`Source search: ${error.message}`), null),
          )
        : null,
    ]);
    send({ type: "passage", id: passage.id, ai, plagiarism, failures });
  });

  send({
    type: "done",
    usage: {
      calls: usage.calls - before.calls,
      cachedCalls: usage.cachedCalls - before.cachedCalls,
      inputTokens: usage.inputTokens - before.inputTokens,
      outputTokens: usage.outputTokens - before.outputTokens,
    },
  });
  res.end();
});

/**
 * Tells which of the given source pages name the work under review. Used when
 * the reviewer edits the title or the author after an analysis: the pages are
 * already cached, so the answer is immediate and free.
 */
app.post("/api/work-check", async (req, res) => {
  const urls = Array.isArray(req.body?.urls) ? req.body.urls.filter((url: unknown) => typeof url === "string") : [];
  const work = { title: String(req.body?.work?.title ?? "").slice(0, 200), author: String(req.body?.work?.author ?? "").slice(0, 120) };
  res.json({ quotesWork: await pagesNamingWork(urls, work) });
});

const dist = path.join(rootDir, "dist");
if (existsSync(dist)) {
  app.use(express.static(dist));
  app.get(/^(?!\/api\/|\/files\/).*/, (_req, res) => res.sendFile(path.join(dist, "index.html")));
}

app.listen(config.port, () => {
  console.log(`API ready on http://localhost:${config.port}${config.openaiKey ? "" : " (OPENAI_API_KEY missing: analysis disabled)"}`);
});
