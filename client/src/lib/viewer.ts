import NutrientViewer from "@nutrient-sdk/viewer";
import type { AiVerdict, PlagiarismResult } from "./api.ts";
import { BANDS, COPY, KIND_LABEL, type Kind } from "./model.ts";
import { boxesForRange, buildPassages, complement, type Box, type Passage } from "./passages.ts";

// The SDK instance type is wide; the calls used here are documented in the API reference.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export type Viewer = any;

export interface ViewerHandlers {
  onPageChange: (pageIndex: number) => void;
  onPick: (passageId: string, kind: Kind) => void;
  onPickPages: () => void;
}

const KEPT_TOOLS = new Set(["sidebar-thumbnails", "sidebar-document-outline", "pager", "pan", "zoom-out", "zoom-in", "zoom-mode", "spacer", "search"]);

export async function loadViewer(container: HTMLElement, source: string | ArrayBuffer, licenseKey: string, handlers: ViewerHandlers): Promise<Viewer> {
  NutrientViewer.unload(container);
  const toolbarItems: unknown[] = NutrientViewer.defaultToolbarItems.filter((item: { type: string }) => KEPT_TOOLS.has(item.type));
  // The one place where pages are chosen: a thumbnail picker opened from the viewer toolbar.
  toolbarItems.push({ type: "custom", id: "pick-pages", title: "Select pages to analyse…", onPress: handlers.onPickPages });
  const instance: Viewer = await NutrientViewer.load({
    container,
    document: source,
    baseUrl: `${window.location.origin}/`,
    ...(licenseKey ? { licenseKey } : {}),
    toolbarItems: toolbarItems as never,
    styleSheets: [`${window.location.origin}/viewer-overlay.css`],
    inlineTextSelectionToolbarItems: () => [],
  } as never);

  instance.addEventListener("viewState.currentPageIndex.change", (pageIndex: number) => handlers.onPageChange(pageIndex));
  // Highlights made by the detector act as buttons: a press opens the finding instead of selecting the annotation.
  instance.addEventListener("annotations.press", (event: { annotation: { customData?: Record<string, unknown> }; preventDefault?: () => void }) => {
    const data = event.annotation.customData;
    if (!data?.detector) return;
    event.preventDefault?.();
    handlers.onPick(String(data.passageId), data.kind as Kind);
  });
  // The pinned note has a fixed size on screen, so its place on the page depends on the zoom level.
  instance.addEventListener("viewState.zoom.change", () => {
    if (focused && focused.instance === instance) placeFocus(focused, false);
  });
  return instance;
}

export function unloadViewer(container: HTMLElement): void {
  NutrientViewer.unload(container);
}

/** Reads the text lines of a page from the viewer and groups them into passages. */
export async function readPassages(instance: Viewer, pageIndex: number): Promise<Passage[]> {
  const lines = await instance.textLinesForPageIndex(pageIndex);
  return buildPassages(
    pageIndex,
    lines.toArray().map((line: { contents: string; boundingBox: Box }) => ({
      contents: line.contents,
      left: line.boundingBox.left,
      top: line.boundingBox.top,
      width: line.boundingBox.width,
      height: line.boundingBox.height,
    })),
  );
}

function highlight(passage: Passage, boxes: Box[], rgb: [number, number, number], kind: Kind, note: string) {
  const { Annotations, Geometry, Immutable, Color } = NutrientViewer;
  const rects = Immutable.List(boxes.map((box) => new Geometry.Rect(box)));
  return new Annotations.HighlightAnnotation({
    pageIndex: passage.pageIndex,
    rects,
    boundingBox: Geometry.Rect.union(rects),
    color: new Color({ r: rgb[0], g: rgb[1], b: rgb[2] }),
    // The verdict travels with the highlight and becomes its PDF note on export.
    customData: { detector: true, kind, passageId: passage.id, verdict: note },
  });
}

/**
 * Paints one passage: purple over the parts found online, and the AI band
 * colour over the rest. Returns the ids of the annotations it created.
 */
export async function paintPassage(instance: Viewer, passage: Passage, ai: AiVerdict | null, copy: PlagiarismResult | null): Promise<string[]> {
  const annotations: unknown[] = [];
  const source = copy?.sources[0];
  const copied = source?.spans ?? [];
  if (source && copied.length > 0) {
    const boxes = copied.flatMap((span) => boxesForRange(passage, span.start, span.end));
    const note = `${KIND_LABEL[source.kind]} (${source.similarity}%)\nSource: ${source.title}\n${source.url}\n\nOriginal text: ${source.excerpts[0]?.text ?? ""}`;
    if (boxes.length > 0) annotations.push(highlight(passage, boxes, COPY.rgb, "copy", note));
  }
  if (ai && ai.band !== "none") {
    const free = complement(passage.text.length, copied);
    const boxes = free.flatMap((range) => boxesForRange(passage, range.start, range.end));
    const note = `AI-generated: ${ai.probability}% (${BANDS[ai.band].label.toLowerCase()})\n${ai.summary}`;
    if (boxes.length > 0) annotations.push(highlight(passage, boxes, BANDS[ai.band].rgb, "ai", note));
  }
  if (annotations.length === 0) return [];
  const created = await instance.create(annotations);
  return created.map((annotation: { id: string }) => annotation.id);
}

export async function removeAnnotations(instance: Viewer, ids: string[]): Promise<void> {
  if (ids.length > 0) await instance.delete(ids).catch(() => undefined);
}

export interface Callout {
  color: string;
  title: string;
  body: string;
  source?: { label: string; url: string; original: string };
}

/** Overlay items get a fresh id each time: an id is never moved from one page to another. */
let overlaySerial = 0;
let overlays: { ids: string[]; nodes: HTMLElement[] } = { ids: [], nodes: [] };

function element<K extends keyof HTMLElementTagNameMap>(tag: K, className: string, text?: string): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

interface Focus {
  instance: Viewer;
  passage: Passage;
  callout: Callout;
  onClose: () => void;
}

let focused: Focus | null = null;

const clamp = (value: number, low: number, high: number) => Math.min(Math.max(value, low), Math.max(low, high));

function buildNote(callout: Callout, width: number, maxHeight: number, close: () => void): HTMLDivElement {
  const note = element("div", "detector-callout");
  note.style.cssText =
    `width:${width}px;max-height:${maxHeight}px;overflow:auto;box-sizing:border-box;background:#1f1b2e;color:#f4f2fa;border-radius:10px;` +
    "padding:12px 14px;text-align:left;font:12.5px/1.45 -apple-system,BlinkMacSystemFont,'Segoe UI',Inter,sans-serif;" +
    "box-shadow:0 10px 30px rgba(20,16,40,.35);";
  const header = element("div", "detector-callout-header");
  header.style.cssText = "display:flex;align-items:center;gap:8px;font-weight:650;font-size:13px;margin-bottom:6px;";
  const dot = element("span", "");
  dot.style.cssText = `width:10px;height:10px;border-radius:50%;background:${callout.color};flex:none;`;
  const title = element("span", "", callout.title);
  title.style.cssText = "flex:1;";
  const button = element("button", "", "×");
  button.title = "Close";
  button.style.cssText = "all:unset;cursor:pointer;font-size:18px;line-height:1;padding:0 2px;color:#b9b3cc;";
  button.addEventListener("click", close);
  header.append(dot, title, button);
  const body = element("div", "", callout.body);
  body.style.cssText = "color:#d9d5e6;";
  note.append(header, body);
  if (callout.source) {
    const link = element("a", "", callout.source.label);
    link.href = callout.source.url;
    link.target = "_blank";
    link.rel = "noreferrer";
    link.style.cssText = "display:block;margin-top:8px;color:#c4a7ff;font-weight:600;text-decoration:underline;word-break:break-word;";
    const caption = element("div", "", "Original text of the source");
    caption.style.cssText = "margin-top:10px;font-size:10.5px;letter-spacing:.06em;text-transform:uppercase;color:#a49dbb;";
    const quote = element("div", "", `“${callout.source.original}”`);
    quote.style.cssText = "margin-top:6px;padding:8px 10px;border-left:3px solid #a78bfa;background:rgba(167,139,250,.14);border-radius:0 6px 6px 0;color:#ebe7f7;";
    note.append(link, caption, quote);
  }
  return note;
}

/** Height the note takes on screen, measured outside the viewer with the same styles. */
function measureNote(note: HTMLDivElement): number {
  const probe = note.cloneNode(true) as HTMLDivElement;
  probe.style.position = "fixed";
  probe.style.left = "-10000px";
  probe.style.top = "0";
  probe.style.visibility = "hidden";
  document.body.append(probe);
  const height = probe.offsetHeight;
  probe.remove();
  return height;
}

/**
 * Draws the frame and the note. The note keeps a fixed size on screen and is
 * clipped by the page, so it is placed where it fits entirely: under the
 * passage, else above it, else against the bottom edge of the page.
 */
function placeFocus(focus: Focus, scroll: boolean): void {
  const { Geometry, CustomOverlayItem } = NutrientViewer;
  const { instance, passage, callout } = focus;
  removeOverlays(instance);
  const info = instance.pageInfoForIndex(passage.pageIndex);
  const zoom: number = instance.currentZoomLevel || 1;
  const pad = 5;
  const gap = 6;
  const margin = 8;
  const box = passage.box;

  const frame = element("div", "detector-frame");
  frame.style.cssText = `width:${box.width + pad * 2}px;height:${box.height + pad * 2}px;border:2px solid ${callout.color};color:${callout.color};border-radius:6px;pointer-events:none;box-sizing:border-box;`;
  const serial = ++overlaySerial;
  const frameId = `detector-frame-${serial}`;
  const noteId = `detector-note-${serial}`;
  instance.setCustomOverlayItem(
    new CustomOverlayItem({ id: frameId, node: frame, pageIndex: passage.pageIndex, position: new Geometry.Point({ x: box.left - pad, y: box.top - pad }) }),
  );

  // Work in screen pixels: the page size and the passage box scale with the zoom, the note does not.
  const pageWidth = info.width * zoom;
  const pageHeight = info.height * zoom;
  const width = Math.min(340, pageWidth - margin * 2);
  const close = () => {
    clearFocus(instance);
    focus.onClose();
  };
  const natural = measureNote(buildNote(callout, width, 10_000, close));
  const height = Math.min(natural, pageHeight - margin * 2, 420);
  const note = buildNote(callout, width, height, close);

  const below = (box.top + box.height + pad + gap) * zoom;
  const above = (box.top - pad - gap) * zoom - height;
  const top = below + height <= pageHeight - margin ? below : above >= margin ? above : pageHeight - margin - height;
  const left = clamp(box.left * zoom, margin, pageWidth - margin - width);
  instance.setCustomOverlayItem(
    new CustomOverlayItem({
      id: noteId,
      node: note,
      pageIndex: passage.pageIndex,
      position: new Geometry.Point({ x: left / zoom, y: top / zoom }),
      disableAutoZoom: true,
    }),
  );

  overlays = { ids: [frameId, noteId], nodes: [frame, note] };

  if (scroll) {
    // Bring the page in first when it is another one, then settle on the frame and the note together.
    if (instance.viewState.currentPageIndex !== passage.pageIndex) {
      instance.jumpToRect(passage.pageIndex, new Geometry.Rect({ left: box.left, top: Math.max(0, box.top - pad), width: box.width, height: box.height }));
    }
    revealOverlays([frame, note]);
  }
}

/**
 * Scrolls the viewer just enough to show the frame and the note together.
 * `jumpToRect` only guarantees the page, not that a rectangle low on the page
 * ends up in view, so the last step is done on the viewer's scroll container.
 */
function revealOverlays(nodes: HTMLElement[], attempt = 0): void {
  if (nodes !== overlays.nodes && overlays.nodes.length > 0 && nodes[0] !== overlays.nodes[0]) return;
  const scroller = nodes[0].isConnected && nodes[1].isConnected ? (nodes[0].closest(".PSPDFKit-Scroll") as HTMLElement | null) : null;
  if (!scroller) {
    if (attempt < 25) window.setTimeout(() => revealOverlays(nodes, attempt + 1), 80);
    return;
  }
  const view = scroller.getBoundingClientRect();
  const rects = nodes.map((node) => node.getBoundingClientRect());
  const top = Math.min(...rects.map((rect) => rect.top));
  const bottom = Math.max(...rects.map((rect) => rect.bottom));
  const margin = 16;
  let delta = 0;
  if (bottom - top > view.height - margin * 2) {
    // A long passage and its note do not fit together: the note wins, with as much of the passage as possible.
    const note = rects[1];
    delta = note.top <= rects[0].top ? note.top - view.top - margin : note.bottom - view.bottom + margin;
  } else if (top < view.top + margin) {
    delta = top - view.top - margin;
  } else if (bottom > view.bottom - margin) {
    delta = bottom - view.bottom + margin;
  }
  if (Math.abs(delta) > 1) scroller.scrollBy({ top: delta, behavior: "smooth" });
  // The page may still be settling after a jump from another page: check once more.
  if (attempt < 2) window.setTimeout(() => revealOverlays(nodes, attempt + 2), 450);
}

/** Scrolls to a passage, frames it and pins a note with the verdict next to it. */
export function focusPassage(instance: Viewer, passage: Passage, callout: Callout, onClose: () => void): void {
  focused = { instance, passage, callout, onClose };
  placeFocus(focused, true);
}

function removeOverlays(instance: Viewer): void {
  for (const id of overlays.ids) {
    try {
      instance.removeCustomOverlayItem(id);
    } catch {
      // Already gone, for example after another document was opened.
    }
  }
  // A page that has scrolled out of view keeps its overlay nodes until it is drawn again: take them out now.
  for (const node of overlays.nodes) node.remove();
  overlays = { ids: [], nodes: [] };
}

export function clearFocus(instance: Viewer): void {
  if (focused?.instance === instance) focused = null;
  removeOverlays(instance);
}

export function goToPage(instance: Viewer, pageIndex: number): void {
  instance.setViewState((state: { set: (key: string, value: unknown) => unknown }) => state.set("currentPageIndex", pageIndex));
}

export async function renderThumbnail(instance: Viewer, pageIndex: number): Promise<string> {
  return instance.renderPageAsImageURL({ width: 220 }, pageIndex);
}

/**
 * Downloads the document with the detector highlights saved as regular PDF
 * annotations. Each one carries its verdict (score, source, original text) as
 * a note, so the report can be read in any PDF reader.
 */
export async function exportAnnotated(instance: Viewer, name: string, pages: number[]): Promise<void> {
  const mine: any[] = [];
  for (const pageIndex of pages) {
    const annotations = await instance.getAnnotations(pageIndex);
    mine.push(...annotations.toArray().filter((annotation: { customData?: Record<string, unknown> }) => annotation.customData?.detector));
  }
  // Notes are attached for the export only: on screen the finding panel plays that role.
  await instance.update(mine.map((annotation) => annotation.set("note", String(annotation.customData.verdict ?? ""))));
  try {
    const buffer: ArrayBuffer = await instance.exportPDF();
    const url = URL.createObjectURL(new Blob([buffer], { type: "application/pdf" }));
    const link = document.createElement("a");
    link.href = url;
    link.download = name.replace(/\.pdf$/i, "") + "-originality-report.pdf";
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 5000);
  } finally {
    await instance.update(mine.map((annotation) => annotation.set("note", null)));
  }
}
