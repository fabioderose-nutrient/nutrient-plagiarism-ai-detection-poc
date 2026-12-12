import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { AiCard, CopyCard, QuotedCard } from "./components/Cards.tsx";
import { PagePicker } from "./components/PagePicker.tsx";
import { analyze, checkWork, getConfig, type AnalyzeOptions, type AppConfig, type PlagiarismResult, type UsageReport } from "./lib/api.ts";
import {
  BANDS, COPY, KIND_LABEL, aiScore, bandOf, copyScore, formatPages, isCopied, isFlaggedAi, isQuoted, isScoredForAi, parsePages, resolveCopy,
  type Kind, type Overrides, type RawRow, type Row,
} from "./lib/model.ts";
import type { Passage } from "./lib/passages.ts";
import {
  clearFocus, exportAnnotated, focusPassage, goToPage, loadViewer, paintPassage, readPassages, removeAnnotations, type Viewer,
} from "./lib/viewer.ts";

interface Active {
  id: string;
  kind: Kind;
}

interface Layout {
  /** Panel width when it sits beside the document. */
  width: number;
  /** Panel height when the window is narrow and it sits under the document. */
  height: number;
  side: "left" | "right";
  collapsed: boolean;
}

const LARGE_RUN_PAGES = 10;
/** Paragraphs sent per request. Small batches keep progress visible and let a long run be stopped cleanly. */
const BATCH_SIZE = 24;
/** Rough token use per paragraph, measured on the samples, shown before a large run. */
const TOKENS_PER_PARAGRAPH = { openWeb: 6000, local: 1500 };
const DEFAULT_LAYOUT: Layout = { width: 430, height: 400, side: "right", collapsed: false };
const LAYOUT_KEY = "originality-check.layout";
const MIN_PANEL = 320;
const MIN_VIEWER = 360;

const clamp = (value: number, low: number, high: number) => Math.min(Math.max(value, low), Math.max(low, high));

function loadLayout(): Layout {
  try {
    return { ...DEFAULT_LAYOUT, ...JSON.parse(window.localStorage.getItem(LAYOUT_KEY) ?? "{}") };
  } catch {
    return DEFAULT_LAYOUT;
  }
}

function useMediaQuery(query: string): boolean {
  const [matches, setMatches] = useState(() => window.matchMedia(query).matches);
  useEffect(() => {
    const list = window.matchMedia(query);
    const update = () => setMatches(list.matches);
    list.addEventListener("change", update);
    return () => list.removeEventListener("change", update);
  }, [query]);
  return matches;
}

/**
 * Reads the title and author stored in the PDF. They identify the work being
 * checked, so that web pages which merely quote it are not counted as sources.
 * Short or file-like values are dropped: a generic title would hide real sources.
 */
async function readMetadata(bytes: ArrayBuffer): Promise<{ title: string; author: string }> {
  try {
    const { PDFDocument } = await import("pdf-lib");
    const pdf = await PDFDocument.load(bytes, { ignoreEncryption: true, updateMetadata: false });
    const words = (value: string) => value.split(/\s+/).filter(Boolean).length;
    const title = (pdf.getTitle() ?? "").trim();
    const author = (pdf.getAuthor() ?? "").trim();
    return {
      title: words(title) >= 3 && !/\.(pdf|docx?)$|^untitled|^microsoft word/i.test(title) ? title : "",
      author: words(author) >= 2 && words(author) <= 5 ? author : "",
    };
  } catch {
    return { title: "", author: "" };
  }
}

function Ring({ value, color, label, caption }: { value: number | null; color: string; label: string; caption: string }) {
  const radius = 34;
  const length = 2 * Math.PI * radius;
  return (
    <div className="ring">
      <svg viewBox="0 0 84 84" width="68" height="68">
        <circle cx="42" cy="42" r={radius} fill="none" stroke="#ebe9f1" strokeWidth="8" />
        {value !== null && (
          <circle
            cx="42" cy="42" r={radius} fill="none" stroke={color} strokeWidth="8" strokeLinecap="round"
            strokeDasharray={`${(value / 100) * length} ${length}`} transform="rotate(-90 42 42)"
          />
        )}
        <text x="42" y="47" textAnchor="middle" fontSize="19" fontWeight="700" fill="#1f1b2e">{value === null ? "–" : `${value}%`}</text>
      </svg>
      <div>
        <strong>{label}</strong>
        <span>{caption}</span>
      </div>
    </div>
  );
}

interface ResizerProps {
  stacked: boolean;
  onMove: (clientX: number, clientY: number) => void;
  onNudge: (direction: -1 | 1) => void;
  onReset: () => void;
}

/** Drag handle between the document and the panel. Also works with the arrow keys. */
function Resizer({ stacked, onMove, onNudge, onReset }: ResizerProps) {
  const dragging = useRef(false);
  const stop = (event: React.PointerEvent<HTMLDivElement>) => {
    dragging.current = false;
    if (event.currentTarget.hasPointerCapture(event.pointerId)) event.currentTarget.releasePointerCapture(event.pointerId);
    document.body.classList.remove("is-resizing");
  };
  return (
    <div
      className={`resizer${stacked ? " stacked" : ""}`}
      role="separator"
      aria-orientation={stacked ? "horizontal" : "vertical"}
      aria-label="Resize the analysis panel"
      tabIndex={0}
      title="Drag to resize. Double-click to reset."
      onPointerDown={(event) => {
        dragging.current = true;
        event.currentTarget.setPointerCapture(event.pointerId);
        document.body.classList.add("is-resizing");
      }}
      onPointerMove={(event) => dragging.current && onMove(event.clientX, event.clientY)}
      onPointerUp={stop}
      onPointerCancel={stop}
      onDoubleClick={onReset}
      onKeyDown={(event) => {
        if (event.key === "ArrowLeft" || event.key === "ArrowUp") onNudge(-1);
        if (event.key === "ArrowRight" || event.key === "ArrowDown") onNudge(1);
      }}
    />
  );
}

const aiColor = (value: number | null) => {
  const band = value === null ? "none" : bandOf(value);
  return band === "none" ? "#2f9e6e" : BANDS[band].css;
};

export function App() {
  const container = useRef<HTMLDivElement>(null);
  const viewer = useRef<Viewer>(null);
  const annotationIds = useRef(new Map<string, string[]>());
  const passageCache = useRef(new Map<number, Passage[]>());
  const abort = useRef<AbortController | null>(null);
  const fileInput = useRef<HTMLInputElement>(null);
  const titleInput = useRef<HTMLInputElement>(null);
  const rowsRef = useRef(new Map<string, RawRow>());
  const overridesRef = useRef<Overrides>({});
  const paintQueue = useRef<Promise<unknown>>(Promise.resolve());

  const [config, setConfig] = useState<AppConfig | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [documentName, setDocumentName] = useState("");
  const [pageCount, setPageCount] = useState(0);
  const [currentPage, setCurrentPage] = useState(0);
  const [pagesText, setPagesText] = useState("");
  const [options, setOptions] = useState<AnalyzeOptions>({ ai: true, plagiarism: true, openWeb: true });
  const [optionsOpen, setOptionsOpen] = useState(true);
  const [workTitle, setWorkTitle] = useState("");
  const [workAuthor, setWorkAuthor] = useState("");
  const [rows, setRows] = useState<Map<string, RawRow>>(new Map());
  const [overrides, setOverrides] = useState<Overrides>({});
  const [running, setRunning] = useState<{ done: number; total: number } | null>(null);
  const [usage, setUsage] = useState<UsageReport | null>(null);
  const [tab, setTab] = useState<"ai" | "copy">("ai");
  const [showAll, setShowAll] = useState(false);
  /** False: the lists follow the page shown in the viewer. True: they cover every analysed page. */
  const [wholeDocument, setWholeDocument] = useState(false);
  const pageStrip = useRef<HTMLDivElement>(null);
  const [active, setActive] = useState<Active | null>(null);
  const [picker, setPicker] = useState(false);
  const [ready, setReady] = useState(false);
  const [layout, setLayout] = useState<Layout>(loadLayout);
  const stacked = useMediaQuery("(max-width: 860px)");

  rowsRef.current = rows;
  overridesRef.current = overrides;

  useEffect(() => {
    try {
      window.localStorage.setItem(LAYOUT_KEY, JSON.stringify(layout));
    } catch {
      // Storage is a convenience only.
    }
  }, [layout]);

  const selectedPages = useMemo(() => (pageCount ? parsePages(pagesText, pageCount) : null), [pagesText, pageCount]);

  /** Annotation changes run one after the other, so a repaint never races with results still streaming in. */
  const enqueue = useCallback((task: () => Promise<unknown>) => {
    paintQueue.current = paintQueue.current.then(task, task);
    return paintQueue.current;
  }, []);

  const paintRow = useCallback((instance: Viewer, row: RawRow) =>
    enqueue(async () => {
      await removeAnnotations(instance, annotationIds.current.get(row.passage.id) ?? []);
      annotationIds.current.set(row.passage.id, await paintPassage(instance, row.passage, row.ai, resolveCopy(row.copy, overridesRef.current)));
    }), [enqueue]);

  const repaintAll = useCallback(() => {
    const instance = viewer.current;
    if (!instance) return;
    for (const row of rowsRef.current.values()) if (row.status === "done") void paintRow(instance, row);
  }, [paintRow]);

  const openDocument = useCallback(async (name: string, input: string | ArrayBuffer, licenseKey: string) => {
    if (!container.current) return;
    abort.current?.abort();
    setReady(false);
    setError(null);
    setRows(new Map());
    rowsRef.current = new Map();
    setOverrides({});
    setActive(null);
    setUsage(null);
    setOptionsOpen(true);
    annotationIds.current.clear();
    passageCache.current.clear();
    setWorkTitle("");
    setWorkAuthor("");
    try {
      const source = typeof input === "string" ? await fetch(input).then((res) => res.arrayBuffer()) : input;
      void readMetadata(source.slice(0)).then((work) => {
        setWorkTitle(work.title);
        setWorkAuthor(work.author);
      });
      const instance = await loadViewer(container.current, source, licenseKey, {
        onPageChange: setCurrentPage,
        onPick: (id, kind) => {
          setTab(kind === "ai" ? "ai" : "copy");
          setActive({ id, kind });
        },
        onPickPages: () => setPicker(true),
      });
      viewer.current = instance;
      setCurrentPage(0);
      setDocumentName(name);
      setPageCount(instance.totalPageCount);
      // Short documents are analysed in full by default; long ones start with the first page only.
      setPagesText(instance.totalPageCount <= 3 ? formatPages(Array.from({ length: instance.totalPageCount }, (_, index) => index)) : "1");
      setReady(true);
    } catch (cause) {
      setError(`The document could not be opened: ${(cause as Error).message}`);
    }
  }, []);

  useEffect(() => {
    getConfig()
      .then((loaded) => {
        setConfig(loaded);
        const first = loaded.samples[0];
        if (first) void openDocument(first.name, first.url, loaded.licenseKey);
      })
      .catch((cause: Error) => setError(cause.message));
  }, [openDocument]);

  const run = useCallback(async (pages: number[]) => {
    const instance = viewer.current;
    if (!instance || pages.length === 0 || abort.current?.signal.aborted === false) return;
    const controller = new AbortController();
    abort.current = controller;
    setError(null);
    setUsage(null);
    setActive(null);
    clearFocus(instance);
    setRunning({ done: 0, total: 0 });
    try {
      const passages: Passage[] = [];
      for (const pageIndex of pages) {
        if (!passageCache.current.has(pageIndex)) passageCache.current.set(pageIndex, await readPassages(instance, pageIndex));
        passages.push(...passageCache.current.get(pageIndex)!);
      }
      if (passages.length === 0) {
        setError("No text was found on the selected pages. Scanned pages need OCR first.");
        return;
      }
      if (pages.length > LARGE_RUN_PAGES) {
        const searches = options.plagiarism && options.openWeb ? passages.length : 0;
        const tokens = passages.length * (searches ? TOKENS_PER_PARAGRAPH.openWeb : TOKENS_PER_PARAGRAPH.local);
        const proceed = window.confirm(
          `Analyse ${pages.length} pages (${passages.length} paragraphs)?\n\n` +
            `Estimated use if nothing is cached yet: about ${(tokens / 1e6).toFixed(1)} million tokens` +
            `${searches ? ` and ${searches} web searches` : ""}, and roughly ${Math.max(1, Math.round(passages.length / 30))} minutes.\n` +
            "Paragraphs analysed before are answered from the cache at no cost. You can stop at any time and keep what is done.",
        );
        if (!proceed) return;
      }
      // A page that is analysed again replaces its earlier results.
      const stale = [...annotationIds.current.entries()].filter(([id]) => pages.some((pageIndex) => id.startsWith(`p${pageIndex}-`)));
      await enqueue(() => removeAnnotations(instance, stale.flatMap(([, ids]) => ids)));
      for (const [id] of stale) annotationIds.current.delete(id);
      setRows((current) => {
        const next = new Map([...current].filter(([, row]) => !pages.includes(row.passage.pageIndex)));
        for (const passage of passages) next.set(passage.id, { passage, status: "pending", ai: null, copy: null, failures: [] });
        return next;
      });
      setRunning({ done: 0, total: passages.length });
      setOptionsOpen(false);
      // Show the first page being analysed, so the results that come in are the ones on screen.
      setWholeDocument(false);
      if (!pages.includes(instance.viewState.currentPageIndex)) goToPage(instance, pages[0]);
      const byId = new Map(passages.map((passage) => [passage.id, passage]));
      const total: UsageReport = { calls: 0, cachedCalls: 0, inputTokens: 0, outputTokens: 0 };
      for (let start = 0; start < passages.length && !controller.signal.aborted; start += BATCH_SIZE) {
        await analyze(
          passages.slice(start, start + BATCH_SIZE).map(({ id, text, context }) => ({ id, text, context })),
          options,
          { title: workTitle.trim(), author: workAuthor.trim() },
          (event) => {
            if (event.type === "passage") {
              const passage = byId.get(event.id);
              if (!passage) return;
              const row: RawRow = { passage, status: "done", ai: event.ai, copy: event.plagiarism, failures: event.failures };
              setRows((current) => new Map(current).set(event.id, row));
              setRunning((state) => state && { ...state, done: state.done + 1 });
              void paintRow(instance, row);
            } else if (event.type === "done") {
              total.calls += event.usage.calls;
              total.cachedCalls += event.usage.cachedCalls;
              total.inputTokens += event.usage.inputTokens;
              total.outputTokens += event.usage.outputTokens;
            }
          },
          controller.signal,
        );
      }
      setUsage(total);
    } catch (cause) {
      if (!controller.signal.aborted) setError((cause as Error).message);
    } finally {
      // Paragraphs that were still waiting when the run stopped are dropped, so nothing stays "pending" forever.
      setRows((current) => new Map([...current].filter(([, row]) => row.status === "done")));
      setRunning(null);
      if (abort.current === controller) abort.current = null;
    }
  }, [options, workTitle, workAuthor, enqueue, paintRow]);

  // Editing the title or the author after an analysis re-sorts the sources already found, with no new search.
  useEffect(() => {
    if (rowsRef.current.size === 0) return;
    const timer = window.setTimeout(async () => {
      const urls = [...new Set([...rowsRef.current.values()].flatMap((row) => row.copy?.sources.map((source) => source.url) ?? []))];
      if (urls.length === 0) return;
      const flags = await checkWork(urls, { title: workTitle.trim(), author: workAuthor.trim() }).catch(() => null);
      if (!flags) return;
      const next = new Map<string, RawRow>();
      for (const [id, row] of rowsRef.current) {
        const copy: PlagiarismResult | null = row.copy && {
          ...row.copy,
          sources: row.copy.sources.map((source) => ({ ...source, quotesWork: flags[source.url] ?? source.quotesWork })),
        };
        next.set(id, { ...row, copy });
      }
      rowsRef.current = next;
      setRows(next);
      setActive(null);
      repaintAll();
    }, 700);
    return () => window.clearTimeout(timer);
  }, [workTitle, workAuthor, repaintAll]);

  const decide = (domain: string, decision: "count" | "ignore") => {
    const next = { ...overridesRef.current, [domain]: decision };
    overridesRef.current = next;
    setOverrides(next);
    setActive(null);
    repaintAll();
  };

  const allRows: Row[] = useMemo(
    () =>
      [...rows.values()]
        .sort((a, b) => a.passage.pageIndex - b.passage.pageIndex || a.passage.number - b.passage.number)
        .map((row) => ({ ...row, copy: resolveCopy(row.copy, overrides) })),
    [rows, overrides],
  );
  const analysedPages = useMemo(() => [...new Set(allRows.map((row) => row.passage.pageIndex))], [allRows]);
  const pageScores = useMemo(
    () =>
      analysedPages.map((pageIndex) => {
        const pageRows = allRows.filter((row) => row.passage.pageIndex === pageIndex);
        return { pageIndex, ai: aiScore(pageRows), copy: copyScore(pageRows), paragraphs: pageRows.length };
      }),
    [allRows, analysedPages],
  );
  const documentAi = aiScore(allRows);
  const documentCopy = copyScore(allRows);
  const documentFlagged = allRows.filter(isFlaggedAi).length;
  const documentScored = allRows.filter(isScoredForAi).length;
  const documentCopied = allRows.filter(isCopied).length;

  // The lists show one page at a time and follow the viewer, unless the reviewer asks for the whole document.
  const pageAnalysed = analysedPages.includes(currentPage);
  const scopeRows = useMemo(() => (wholeDocument ? allRows : allRows.filter((row) => row.passage.pageIndex === currentPage)), [allRows, wholeDocument, currentPage]);
  const aiRows = useMemo(() => scopeRows.filter(isScoredForAi), [scopeRows]);
  const flagged = useMemo(() => scopeRows.filter(isFlaggedAi), [scopeRows]);
  const copied = useMemo(() => scopeRows.filter(isCopied), [scopeRows]);
  const quoted = useMemo(() => scopeRows.filter((row) => isQuoted(row) && !isCopied(row)), [scopeRows]);
  const scopeScore = pageScores.find((entry) => entry.pageIndex === currentPage);
  const failures = allRows.flatMap((row) => row.failures);
  const skipped = [...new Set(allRows.flatMap((row) => row.copy?.skipped ?? []))];
  const pendingCount = scopeRows.filter((row) => row.status === "pending").length;
  const checked = allRows.filter((row) => row.status === "done" && row.copy !== null).length;
  const hasWork = Boolean(workTitle.trim() || workAuthor.trim());
  // A document found almost entirely online is usually a published work: ask for its title instead of calling it copied.
  const looksPublished = !hasWork && checked >= 3 && allRows.filter((row) => isCopied(row) && row.copy!.score >= 70).length >= Math.max(3, checked * 0.5);

  // Keep the chip of the page in view visible in the page strip.
  useEffect(() => {
    pageStrip.current?.querySelector(".page-chip.is-current")?.scrollIntoView({ block: "nearest", inline: "nearest" });
  }, [currentPage, analysedPages.length]);

  const showPage = (pageIndex: number) => {
    setWholeDocument(false);
    if (viewer.current) goToPage(viewer.current, pageIndex);
  };
  const stepPage = (direction: -1 | 1) => {
    const sorted = [...analysedPages].sort((a, b) => a - b);
    const target = direction === 1 ? sorted.find((pageIndex) => pageIndex > currentPage) : [...sorted].reverse().find((pageIndex) => pageIndex < currentPage);
    if (target !== undefined) showPage(target);
  };

  // Selecting a finding, from the list or from a highlight, frames it in the page and pins a note next to it.
  useEffect(() => {
    const instance = viewer.current;
    if (!instance) return;
    const row = active ? allRows.find((entry) => entry.passage.id === active.id) : null;
    if (!row || !active) {
      clearFocus(instance);
      return;
    }
    const close = () => setActive(null);
    const source = active.kind === "copy" ? row.copy?.sources[0] : active.kind === "quoted" ? row.copy?.ignored[0] : undefined;
    if (source && active.kind === "copy") {
      focusPassage(instance, row.passage, {
        color: COPY.css,
        title: `${KIND_LABEL[source.kind]} · ${source.similarity}%`,
        body: `Found online at ${source.domain}.`,
        source: { label: source.title, url: source.url, original: source.excerpts[0]?.text ?? "" },
      }, close);
    } else if (source) {
      focusPassage(instance, row.passage, {
        color: "#8b85a3",
        title: "Quoted online · not counted",
        body: `The same text is at ${source.domain}. ${overrides[source.domain] === "ignore" ? "You set this source aside." : "That page names the work being checked."}`,
        source: { label: source.title, url: source.url, original: source.excerpts[0]?.text ?? "" },
      }, close);
    } else if (row.ai) {
      const band = row.ai.band === "none" ? null : BANDS[row.ai.band];
      focusPassage(instance, row.passage, {
        color: band?.css ?? "#2f9e6e",
        title: `AI-generated · ${row.ai.probability}% · ${band ? band.label : "Likely human"}`,
        body: row.ai.summary,
      }, close);
    }
    // Rows are read at selection time on purpose: new results must not move the focus.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [active]);

  const clearResults = async () => {
    const instance = viewer.current;
    if (!instance) return;
    await enqueue(() => removeAnnotations(instance, [...annotationIds.current.values()].flat()));
    annotationIds.current.clear();
    clearFocus(instance);
    rowsRef.current = new Map();
    setRows(new Map());
    setOverrides({});
    setActive(null);
    setUsage(null);
  };

  const onFile = async (file: File | undefined) => {
    if (!file || !config) return;
    void openDocument(file.name, await file.arrayBuffer(), config.licenseKey);
  };

  const editWork = () => {
    setOptionsOpen(true);
    window.setTimeout(() => titleInput.current?.focus(), 50);
  };

  const resizeTo = (clientX: number, clientY: number) =>
    setLayout((current) =>
      stacked
        ? { ...current, height: clamp(window.innerHeight - clientY, 200, window.innerHeight - 260) }
        : { ...current, width: clamp(current.side === "right" ? window.innerWidth - clientX : clientX, MIN_PANEL, window.innerWidth - MIN_VIEWER) },
    );
  const nudge = (direction: -1 | 1) =>
    setLayout((current) => {
      const grow = stacked || current.side === "right" ? -direction : direction;
      return stacked
        ? { ...current, height: clamp(current.height + grow * 24, 200, window.innerHeight - 260) }
        : { ...current, width: clamp(current.width + grow * 24, MIN_PANEL, window.innerWidth - MIN_VIEWER) };
    });

  const canAnalyse = ready && Boolean(config?.ready) && (options.ai || options.plagiarism) && !running;
  const list = tab === "ai" ? (showAll ? aiRows : flagged) : copied;
  const checksSummary = [
    options.ai && "AI writing",
    options.plagiarism && `Copied content (${options.openWeb ? "whole web" : "Wikipedia only"})`,
  ].filter(Boolean).join(" · ") || "Nothing selected";

  return (
    <div className="app">
      <header className="topbar">
        <div className="brand">
          <span className="logo">✓</span>
          <div>
            <strong>Originality Check</strong>
            <span>AI-writing and plagiarism detection</span>
          </div>
        </div>
        <div className="document-name" title={documentName}>{documentName}</div>
        <div className="spacer" />
        {config && config.samples.length > 0 && (
          <select
            className="select"
            value=""
            aria-label="Open a sample document"
            onChange={(event) => {
              const sample = config.samples.find((entry) => entry.url === event.target.value);
              if (sample) void openDocument(sample.name, sample.url, config.licenseKey);
            }}
          >
            <option value="" disabled>Open a sample…</option>
            {[...new Set(config.samples.map((sample) => sample.group))].map((group) => (
              <optgroup key={group} label={group}>
                {config.samples.filter((sample) => sample.group === group).map((sample) => <option key={sample.url} value={sample.url}>{sample.name}</option>)}
              </optgroup>
            ))}
          </select>
        )}
        <button className="button" onClick={() => fileInput.current?.click()}>Open PDF</button>
        <input ref={fileInput} type="file" accept="application/pdf" hidden onChange={(event) => void onFile(event.target.files?.[0])} />
        <button className="button" disabled={!ready || allRows.length === 0} onClick={() => void exportAnnotated(viewer.current, documentName, analysedPages)}>
          Export<span className="wide-only"> annotated PDF</span>
        </button>
      </header>

      <main className={`${stacked ? "stacked" : ""}${!stacked && layout.side === "left" ? " panel-left" : ""}`}>
        <section className="viewer">
          <div ref={container} className="viewer-host" />
          {layout.collapsed && (
            <button className={`panel-tab ${stacked ? "bottom" : layout.side}`} onClick={() => setLayout({ ...layout, collapsed: false })}>
              Show analysis{allRows.length > 0 && documentAi !== null ? ` · AI ${documentAi}%` : ""}
            </button>
          )}
        </section>

        {!layout.collapsed && (
          <Resizer stacked={stacked} onMove={resizeTo} onNudge={nudge} onReset={() => setLayout({ ...layout, width: DEFAULT_LAYOUT.width, height: DEFAULT_LAYOUT.height })} />
        )}

        {!layout.collapsed && (
          <aside className="panel" style={stacked ? { height: layout.height } : { width: layout.width }}>
            <div className="panel-head">
              <strong>Analysis</strong>
              <div className="spacer" />
              {!stacked && (
                <button className="icon-button small" title="Move the panel to the other side" aria-label="Move the panel to the other side" onClick={() => setLayout({ ...layout, side: layout.side === "right" ? "left" : "right" })}>
                  ⇄
                </button>
              )}
              <button className="icon-button small" title="Hide the panel" aria-label="Hide the panel" onClick={() => setLayout({ ...layout, collapsed: true })}>
                ×
              </button>
            </div>

            <div className="run">
              <div className="run-row">
                <label htmlFor="pages">Pages to analyse</label>
                <span className="muted">{pageCount ? `of ${pageCount}` : ""}</span>
              </div>
              <input
                id="pages" className={`input${selectedPages === null && pagesText ? " is-invalid" : ""}`} value={pagesText} placeholder="e.g. 10-12, 15" disabled={!ready}
                onChange={(event) => setPagesText(event.target.value)}
                onKeyDown={(event) => event.key === "Enter" && canAnalyse && selectedPages?.length && void run(selectedPages)}
              />
              <p className="hint">Type a range, or choose pages from thumbnails with <b>Select pages to analyse…</b> in the viewer toolbar.</p>

              <button className="disclosure" aria-expanded={optionsOpen} onClick={() => setOptionsOpen(!optionsOpen)}>
                <span className="chevron">{optionsOpen ? "▾" : "▸"}</span>
                <span className="disclosure-title">Options</span>
                {!optionsOpen && <span className="disclosure-summary">{checksSummary}{hasWork ? ` · Work: ${workTitle.trim() || workAuthor.trim()}` : ""}</span>}
              </button>

              {optionsOpen && (
                <div className="options">
                  <div className="option-group">
                    <span className="option-label">Checks</span>
                    <div className="chips-row">
                      <label className={`check-chip${options.ai ? " is-on" : ""}`}>
                        <input type="checkbox" checked={options.ai} onChange={(event) => setOptions({ ...options, ai: event.target.checked })} /> AI writing
                      </label>
                      <label className={`check-chip${options.plagiarism ? " is-on" : ""}`}>
                        <input type="checkbox" checked={options.plagiarism} onChange={(event) => setOptions({ ...options, plagiarism: event.target.checked })} /> Copied content
                      </label>
                    </div>
                  </div>

                  {options.plagiarism && (
                    <div className="option-group">
                      <span className="option-label">Where to look for sources</span>
                      <div className="segmented" role="radiogroup" aria-label="Where to look for sources">
                        <button role="radio" aria-checked={options.openWeb} className={options.openWeb ? "is-on" : ""} onClick={() => setOptions({ ...options, openWeb: true })}>Whole web</button>
                        <button role="radio" aria-checked={!options.openWeb} className={!options.openWeb ? "is-on" : ""} onClick={() => setOptions({ ...options, openWeb: false })}>Wikipedia only</button>
                      </div>
                      <p className="hint">
                        {options.openWeb
                          ? "Wikipedia and Wikisource first, then one web search per paragraph. Finds most sources, uses the most tokens."
                          : "Wikipedia and Wikisource only. Free and fast, but misses everything published elsewhere."}
                      </p>
                    </div>
                  )}

                  {options.plagiarism && (
                    <div className="option-group">
                      <span className="option-label">Work being checked <i>optional</i></span>
                      <div className="pair">
                        <input ref={titleInput} className="input" value={workTitle} placeholder="Title" aria-label="Title of the work" onChange={(event) => setWorkTitle(event.target.value)} />
                        <input className="input" value={workAuthor} placeholder="Author" aria-label="Author of the work" onChange={(event) => setWorkAuthor(event.target.value)} />
                      </div>
                      <p className="hint">
                        For a published book or article. Pages that name this title or author (excerpts, reviews, reading sites) are listed as quotes of the work instead of
                        being counted as copied. Filled in from the PDF when it has them.
                      </p>
                    </div>
                  )}
                </div>
              )}

              {running ? (
                <div className="progress">
                  <div className="progress-track"><div className="progress-fill" style={{ width: `${running.total ? (running.done / running.total) * 100 : 0}%` }} /></div>
                  <span>{running.done} of {running.total} paragraphs</span>
                  <button className="button small ghost" onClick={() => abort.current?.abort()}>Stop</button>
                </div>
              ) : (
                <div className="run-row">
                  <button className="button primary grow" disabled={!canAnalyse || !selectedPages?.length} onClick={() => selectedPages && void run(selectedPages)}>
                    Analyse {selectedPages?.length ? `${selectedPages.length} page${selectedPages.length === 1 ? "" : "s"}` : "pages"}
                  </button>
                  {pageCount > 1 && selectedPages?.length !== pageCount && (
                    <button
                      className="button" disabled={!canAnalyse} title={`Analyse all ${pageCount} pages in one go`}
                      onClick={() => {
                        const every = Array.from({ length: pageCount }, (_, index) => index);
                        setPagesText(formatPages(every));
                        void run(every);
                      }}
                    >
                      Whole document
                    </button>
                  )}
                </div>
              )}
              {config && !config.ready && <p className="notice">Set OPENAI_API_KEY in the .env file and restart the server to enable analysis.</p>}
              {error && <p className="notice error">{error}</p>}
              {failures.length > 0 && <p className="notice error">{failures.length} check{failures.length === 1 ? "" : "s"} failed: {failures[0]}</p>}
              {skipped.length > 0 && !running && (
                <p className="notice">Skipped for some paragraphs: {skipped.join(", ")}. {options.openWeb ? "The web search still ran." : "Switch to Whole web or try again in a minute."}</p>
              )}
              {usage && !running && (
                <p className="muted usage">
                  Last run: {usage.calls} API call{usage.calls === 1 ? "" : "s"}{usage.cachedCalls ? `, ${usage.cachedCalls} answered from cache` : ""}, {(usage.inputTokens + usage.outputTokens).toLocaleString("en-US")} tokens
                </p>
              )}
            </div>

            {allRows.length > 0 && (
              <div className="scores">
                <div className="scores-title">
                  <strong>Document score</strong>
                  <span className="muted">{analysedPages.length} of {pageCount} page{pageCount === 1 ? "" : "s"} analysed</span>
                  <div className="spacer" />
                  {!running && <button className="link-button" onClick={() => void clearResults()}>Clear results</button>}
                </div>
                <div className="rings">
                  <Ring value={documentAi} color={aiColor(documentAi)} label="AI-generated" caption={`${documentFlagged} of ${documentScored} paragraphs flagged`} />
                  <Ring value={documentCopy} color={COPY.css} label="Copied from the web" caption={`${documentCopied} paragraph${documentCopied === 1 ? "" : "s"} with a source`} />
                </div>

                <div className="page-nav">
                  <button className="icon-button small" aria-label="Previous analysed page" disabled={!analysedPages.some((pageIndex) => pageIndex < currentPage)} onClick={() => stepPage(-1)}>‹</button>
                  <div className="page-strip" ref={pageStrip}>
                    <button className={`page-chip all${wholeDocument ? " is-current" : ""}`} onClick={() => setWholeDocument(true)} title="Show the findings of every analysed page">
                      All
                    </button>
                    {pageScores.map((entry) => (
                      <button
                        key={entry.pageIndex}
                        className={`page-chip${!wholeDocument && entry.pageIndex === currentPage ? " is-current" : ""}`}
                        style={{ "--chip": aiColor(entry.ai) } as React.CSSProperties}
                        title={`Page ${entry.pageIndex + 1}: AI-generated ${entry.ai ?? "–"}%, copied ${entry.copy ?? "–"}%`}
                        onClick={() => showPage(entry.pageIndex)}
                      >
                        <b>{entry.pageIndex + 1}</b>
                        <span>{entry.ai === null ? "–" : `${entry.ai}%`}</span>
                        {Boolean(entry.copy) && <i title={`Copied ${entry.copy}%`} />}
                      </button>
                    ))}
                  </div>
                  <button className="icon-button small" aria-label="Next analysed page" disabled={!analysedPages.some((pageIndex) => pageIndex > currentPage)} onClick={() => stepPage(1)}>›</button>
                </div>

                <div className="scope-line">
                  {wholeDocument ? (
                    <span><strong>All analysed pages</strong> · click a page above to see it alone</span>
                  ) : scopeScore ? (
                    <span>
                      <strong>Page {currentPage + 1}</strong> · AI-generated <b style={{ color: aiColor(scopeScore.ai) }}>{scopeScore.ai ?? "–"}%</b> · Copied{" "}
                      <b style={{ color: COPY.css }}>{scopeScore.copy ?? "–"}%</b> · {scopeScore.paragraphs} paragraph{scopeScore.paragraphs === 1 ? "" : "s"}
                    </span>
                  ) : (
                    <span><strong>Page {currentPage + 1}</strong> · not analysed</span>
                  )}
                </div>
              </div>
            )}

            <div className="panel-scroll">
              <div className="sticky-head">
                <div className="tabs" role="tablist">
                  <button role="tab" aria-selected={tab === "ai"} className={tab === "ai" ? "is-active" : ""} onClick={() => setTab("ai")}>
                    AI generation <span className="count">{flagged.length}</span>
                  </button>
                  <button role="tab" aria-selected={tab === "copy"} className={tab === "copy" ? "is-active" : ""} onClick={() => setTab("copy")}>
                    Copied content <span className="count copy">{copied.length}</span>
                  </button>
                </div>
                <div className="legend">
                  {tab === "ai" ? (
                    <>
                      {Object.values(BANDS).map((band) => (
                        <span key={band.label} title={band.range}><i style={{ background: band.css }} /> {band.label} <small>{band.range}</small></span>
                      ))}
                      <label className="toggle"><input type="checkbox" checked={showAll} onChange={(event) => setShowAll(event.target.checked)} /> All paragraphs</label>
                    </>
                  ) : (
                    <span><i style={{ background: COPY.css }} /> Found in an online source, with the original text next to it</span>
                  )}
                </div>
              </div>

              <div className="list">
                {tab === "copy" && looksPublished && (
                  <div className="echo-note">
                    <strong>Is this a published work?</strong>
                    <p>
                      Most of these pages are found online word for word. A published book or article is quoted and sold all over the web. Give its title or author and those
                      pages will be listed as quotes instead of sources.
                    </p>
                    <button className="button small" onClick={editWork}>Enter the title or author</button>
                  </div>
                )}

                {list.map((row) =>
                  tab === "ai" ? (
                    <AiCard key={row.passage.id} row={row} active={active?.id === row.passage.id && active.kind === "ai"} onSelect={() => setActive({ id: row.passage.id, kind: "ai" })} />
                  ) : (
                    <CopyCard
                      key={row.passage.id} row={row} active={active?.id === row.passage.id && active.kind === "copy"}
                      onSelect={() => setActive({ id: row.passage.id, kind: "copy" })} onIgnore={(domain) => decide(domain, "ignore")}
                    />
                  ),
                )}

                {list.length === 0 && (
                  <div className="empty">
                    {allRows.length === 0 ? (
                      "Choose the pages to check, then run the analysis. Results appear here, page by page, and as highlights in the document."
                    ) : !wholeDocument && !pageAnalysed ? (
                      <>
                        <p>Page {currentPage + 1} has not been analysed.</p>
                        <button className="button small" disabled={!canAnalyse} onClick={() => void run([currentPage])}>Analyse page {currentPage + 1}</button>
                      </>
                    ) : pendingCount > 0 ? (
                      "Analysing…"
                    ) : tab === "ai" ? (
                      `No paragraph ${wholeDocument ? "on the analysed pages" : "on this page"} reads as machine-written.`
                    ) : quoted.length > 0 ? (
                      `No source counts as copied ${wholeDocument ? "on the analysed pages" : "on this page"}.`
                    ) : (
                      `No online source was found ${wholeDocument ? "for the analysed pages" : "for this page"}.`
                    )}
                  </div>
                )}

                {tab === "copy" && quoted.length > 0 && (
                  <>
                    <div className="section-title">
                      <strong>Quoted online, not counted</strong>
                      <span>{quoted.length} paragraph{quoted.length === 1 ? "" : "s"}</span>
                    </div>
                    <p className="section-hint">
                      The same text is on pages that name the work being checked, or on sources you set aside. They are shown for transparency and left out of the score.
                    </p>
                    {quoted.map((row) => (
                      <QuotedCard
                        key={row.passage.id} row={row} active={active?.id === row.passage.id && active.kind === "quoted"}
                        manual={overrides[row.copy!.ignored[0].domain] === "ignore"}
                        onSelect={() => setActive({ id: row.passage.id, kind: "quoted" })} onCount={(domain) => decide(domain, "count")}
                      />
                    ))}
                  </>
                )}
              </div>
            </div>
          </aside>
        )}
      </main>

      {picker && viewer.current && (
        <PagePicker
          viewer={viewer.current}
          pageCount={pageCount}
          currentPage={currentPage}
          selected={selectedPages ?? []}
          analysed={new Set(analysedPages)}
          canAnalyse={canAnalyse}
          onClose={() => setPicker(false)}
          onApply={(pages) => {
            setPagesText(formatPages(pages));
            setPicker(false);
          }}
          onAnalyse={(pages) => {
            setPagesText(formatPages(pages));
            setPicker(false);
            void run(pages);
          }}
        />
      )}
    </div>
  );
}
