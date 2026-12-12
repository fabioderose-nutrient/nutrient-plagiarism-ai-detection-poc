import { createHash } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { config } from "../config.ts";

/**
 * Small content-addressed disk cache. Every paid API call and every fetched
 * web page goes through it, so analysing the same passage twice costs nothing.
 */
export async function cached<T>(namespace: string, key: unknown, produce: () => Promise<T>): Promise<T> {
  const hash = createHash("sha256").update(JSON.stringify(key)).digest("hex");
  const dir = path.join(config.cacheDir, namespace, hash.slice(0, 2));
  const file = path.join(dir, `${hash}.json`);
  try {
    return JSON.parse(await readFile(file, "utf8")) as T;
  } catch {
    // Cache miss: fall through and produce the value.
  }
  const value = await produce();
  // Failures (null) are not stored, so a transient error is retried next time.
  if (value === null || value === undefined) return value;
  await mkdir(dir, { recursive: true });
  await writeFile(file, JSON.stringify(value));
  return value;
}
