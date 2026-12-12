import { config } from "../config.ts";
import { cached } from "./cache.ts";

export class OpenAIError extends Error {}

export interface Usage {
  calls: number;
  cachedCalls: number;
  inputTokens: number;
  outputTokens: number;
}

/** Token usage of the current process, reported to the UI after each run. */
export const usage: Usage = { calls: 0, cachedCalls: 0, inputTokens: 0, outputTokens: 0 };

async function post(pathname: string, payload: unknown): Promise<any> {
  if (!config.openaiKey) throw new OpenAIError("OPENAI_API_KEY is not set");
  const body = { ...(payload as Record<string, unknown>) };
  let lastError = "";
  for (let attempt = 0; attempt < 6; attempt++) {
    const res = await fetch(`https://api.openai.com/v1/${pathname}`, {
      method: "POST",
      headers: { Authorization: `Bearer ${config.openaiKey}`, "Content-Type": "application/json" },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(120_000),
    }).catch((error: Error) => ({ ok: false, status: 0, text: async () => error.message }) as unknown as Response);
    if (res.ok) return res.json();
    lastError = `${res.status} ${(await res.text()).slice(0, 300)}`;
    // Newer models reject some sampling parameters: drop the offending one and retry.
    const unsupported = lastError.match(/Unsupported (?:parameter|value): '([a-z_]+)'/)?.[1];
    if (res.status === 400 && unsupported && unsupported in body) {
      delete body[unsupported];
      continue;
    }
    if (res.status !== 0 && res.status !== 429 && res.status < 500) break;
    await new Promise((resolve) => setTimeout(resolve, 800 * 2 ** attempt));
  }
  throw new OpenAIError(`OpenAI ${pathname} failed: ${lastError}`);
}

async function tracked(namespace: string, pathname: string, body: unknown): Promise<any> {
  let fresh = false;
  const data = await cached(namespace, { pathname, body }, async () => {
    fresh = true;
    return post(pathname, body);
  });
  if (fresh) {
    usage.calls++;
    usage.inputTokens += data.usage?.prompt_tokens ?? data.usage?.input_tokens ?? 0;
    usage.outputTokens += data.usage?.completion_tokens ?? data.usage?.output_tokens ?? 0;
  } else {
    usage.cachedCalls++;
  }
  return data;
}

export interface ChatOptions {
  model: string;
  system?: string;
  user: string;
  temperature?: number;
  n?: number;
  maxTokens?: number;
  jsonSchema?: { name: string; schema: unknown };
  /** Changing the salt forces a fresh sample for an otherwise identical request. */
  salt?: string;
}

/** Returns one string per requested choice. */
export async function chat(options: ChatOptions): Promise<string[]> {
  const body: Record<string, unknown> = {
    model: options.model,
    messages: [
      ...(options.system ? [{ role: "system", content: options.system }] : []),
      { role: "user", content: options.user },
    ],
  };
  if (options.temperature !== undefined) body.temperature = options.temperature;
  if (options.n && options.n > 1) body.n = options.n;
  if (options.maxTokens) body.max_completion_tokens = options.maxTokens;
  if (options.jsonSchema) {
    body.response_format = {
      type: "json_schema",
      json_schema: { name: options.jsonSchema.name, strict: true, schema: options.jsonSchema.schema },
    };
  }
  if (options.salt) body.user = options.salt;
  const data = await tracked("chat", "chat/completions", body);
  return (data.choices ?? []).map((choice: any) => String(choice.message?.content ?? ""));
}

export async function embed(model: string, inputs: string[]): Promise<number[][]> {
  if (inputs.length === 0) return [];
  const data = await tracked("embed", "embeddings", { model, input: inputs });
  return data.data.map((row: any) => row.embedding as number[]);
}

export interface WebSearchResult {
  text: string;
  urls: string[];
}

/** Runs the hosted web search tool and returns the answer text plus every cited URL. */
export async function webSearch(model: string, prompt: string): Promise<WebSearchResult> {
  const data = await tracked("search", "responses", { model, tools: [{ type: "web_search" }], input: prompt });
  let text = "";
  const urls = new Set<string>();
  for (const item of data.output ?? []) {
    if (item.type !== "message") continue;
    for (const part of item.content ?? []) {
      text += part.text ?? "";
      for (const annotation of part.annotations ?? []) if (annotation.url) urls.add(annotation.url);
    }
  }
  for (const match of text.matchAll(/https?:\/\/[^\s)\]"'<>]+/g)) urls.add(match[0].replace(/[.,;]+$/, ""));
  return { text, urls: [...urls] };
}
