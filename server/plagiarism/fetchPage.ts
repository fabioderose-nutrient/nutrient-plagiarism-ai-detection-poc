import { isIP } from "node:net";
import { cached } from "../lib/cache.ts";

export interface Page {
  url: string;
  title: string;
  text: string;
}

const ENTITIES: Record<string, string> = {
  amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " ", rsquo: "’", lsquo: "‘", rdquo: "”", ldquo: "“",
  laquo: "«", raquo: "»", mdash: "—", ndash: "–", hellip: "…", eacute: "é", egrave: "è", ecirc: "ê", agrave: "à",
  acirc: "â", ccedil: "ç", ocirc: "ô", ucirc: "û", ugrave: "ù", icirc: "î", iuml: "ï", euml: "ë", oelig: "œ",
};

function decodeEntities(text: string): string {
  return text
    .replace(/&#x([0-9a-f]+);/gi, (_, hex) => String.fromCodePoint(parseInt(hex, 16)))
    .replace(/&#(\d+);/g, (_, code) => String.fromCodePoint(Number(code)))
    .replace(/&([a-z]+);/gi, (whole, name) => ENTITIES[name.toLowerCase()] ?? whole);
}

export function htmlToText(html: string): { title: string; text: string } {
  const title = decodeEntities(html.match(/<title[^>]*>([\s\S]*?)<\/title>/i)?.[1] ?? "").replace(/\s+/g, " ").trim();
  const body = html
    .replace(/<!--[\s\S]*?-->/g, " ")
    .replace(/<(script|style|noscript|svg|nav|footer|header|aside|form|template)[\s\S]*?<\/\1>/gi, " ")
    .replace(/<\/(p|div|li|h[1-6]|blockquote|tr|section|article|br)>|<br\s*\/?>/gi, "\n")
    .replace(/<sup[\s\S]*?<\/sup>/gi, "")
    .replace(/<[^>]+>/g, " ");
  const text = decodeEntities(body)
    // Wiki section links such as "[edit]" are page chrome, not content.
    .replace(/\[\s*(?:edit|modifier|modifier le code|editar|bearbeiten|modifica)(?:\s*\|[^\]]*)?\s*\]/gi, " ")
    .replace(/[ \t\r\f\v]+/g, " ")
    .replace(/ ([,.;:!?])/g, "$1")
    .replace(/\s*\n\s*/g, "\n")
    .trim();
  return { title, text };
}

/** Rejects anything that is not a public http(s) address, so search results cannot point the server at internal hosts. */
function isPublicUrl(raw: string): boolean {
  try {
    const url = new URL(raw);
    if (url.protocol !== "http:" && url.protocol !== "https:") return false;
    const host = url.hostname.toLowerCase();
    if (host === "localhost" || host.endsWith(".local") || host.endsWith(".internal")) return false;
    if (isIP(host)) return !/^(10\.|127\.|0\.|169\.254\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.|::1|f[cd]|fe80)/.test(host);
    return host.includes(".");
  } catch {
    return false;
  }
}

const AGENT = "Mozilla/5.0 (compatible; plagiarism-ai-detection-poc/0.1)";

export async function fetchPage(url: string): Promise<Page | null> {
  if (!isPublicUrl(url)) return null;
  return cached("page-v2", url, async () => {
    try {
      const res = await fetch(url, {
        headers: { "User-Agent": AGENT, Accept: "text/html,text/plain;q=0.9" },
        redirect: "follow",
        signal: AbortSignal.timeout(12_000),
      });
      const type = res.headers.get("content-type") ?? "";
      if (!res.ok || !/text\/(html|plain)|application\/xhtml/.test(type)) return null;
      const raw = (await res.text()).slice(0, 3_000_000);
      const { title, text } = type.includes("plain") ? { title: "", text: raw } : htmlToText(raw);
      return { url: res.url || url, title: title || new URL(url).hostname, text };
    } catch {
      return null;
    }
  });
}
