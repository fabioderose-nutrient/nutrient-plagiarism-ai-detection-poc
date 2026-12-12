import type { AiVerdict } from "../../../server/ai/types.ts";
import type { PlagiarismResult, SourceMatch } from "../../../server/plagiarism/index.ts";

export type { AiVerdict, PlagiarismResult, SourceMatch };
export type { Signal } from "../../../server/ai/types.ts";

export interface AppConfig {
  ready: boolean;
  licenseKey: string;
  models: Record<string, string>;
  samples: { name: string; url: string; group: string }[];
}

export interface AnalyzeOptions {
  ai: boolean;
  plagiarism: boolean;
  openWeb: boolean;
}

export interface WorkIdentity {
  title: string;
  author: string;
}

export interface UsageReport {
  calls: number;
  cachedCalls: number;
  inputTokens: number;
  outputTokens: number;
}

export type AnalyzeEvent =
  | { type: "start"; language: string; total: number }
  | { type: "passage"; id: string; ai: AiVerdict | null; plagiarism: PlagiarismResult | null; failures: string[] }
  | { type: "done"; usage: UsageReport };

export async function getConfig(): Promise<AppConfig> {
  const res = await fetch("/api/config");
  if (!res.ok) throw new Error(`The analysis server is not reachable (${res.status}).`);
  return res.json();
}

/** Posts the passages and reports each streamed result as soon as it arrives. */
export async function analyze(
  passages: { id: string; text: string; context?: string }[],
  options: AnalyzeOptions,
  work: WorkIdentity,
  onEvent: (event: AnalyzeEvent) => void,
  signal: AbortSignal,
): Promise<void> {
  const res = await fetch("/api/analyze", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ passages, options, work }),
    signal,
  });
  if (!res.ok || !res.body) {
    const detail = await res.json().catch(() => null);
    throw new Error(detail?.error ?? `Analysis failed (${res.status}).`);
  }
  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let pending = "";
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    pending += decoder.decode(value, { stream: true });
    const lines = pending.split("\n");
    pending = lines.pop() ?? "";
    for (const line of lines) if (line.trim()) onEvent(JSON.parse(line));
  }
  if (pending.trim()) onEvent(JSON.parse(pending));
}

/** Asks which of the already analysed source pages name the given work. No search and no model call. */
export async function checkWork(urls: string[], work: WorkIdentity): Promise<Record<string, boolean>> {
  const res = await fetch("/api/work-check", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ urls, work }),
  });
  if (!res.ok) throw new Error(`The source check failed (${res.status}).`);
  return (await res.json()).quotesWork;
}
