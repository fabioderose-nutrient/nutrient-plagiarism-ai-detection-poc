import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));

export const rootDir = path.resolve(here, "..");

export const config = {
  port: Number(process.env.API_PORT ?? 8787),
  openaiKey: (process.env.OPENAI_API_KEY ?? "").trim(),
  nutrientLicenseKey: (process.env.NUTRIENT_LICENSE_KEY ?? "").trim(),
  cacheDir: path.join(rootDir, ".cache"),
  models: {
    /** Samples continuations for the regeneration probe. Must accept `n` and `temperature`. */
    regen: process.env.OPENAI_REGEN_MODEL ?? "gpt-4.1-mini",
    /** Reads each passage against the style rubric and explains its verdict. */
    judge: process.env.OPENAI_JUDGE_MODEL ?? "gpt-6.2-sol",
    /** Finds candidate web sources for a passage. */
    search: process.env.OPENAI_SEARCH_MODEL ?? "gpt-4.1-mini",
    embed: process.env.OPENAI_EMBED_MODEL ?? "text-embedding-3-small",
  },
};
