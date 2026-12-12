import { useEffect, useRef, useState } from "react";
import { renderThumbnail, type Viewer } from "../lib/viewer.ts";

interface Props {
  viewer: Viewer;
  pageCount: number;
  currentPage: number;
  selected: number[];
  analysed: Set<number>;
  canAnalyse: boolean;
  onApply: (pages: number[]) => void;
  onAnalyse: (pages: number[]) => void;
  onClose: () => void;
}

const thumbnails = new WeakMap<object, Map<number, string>>();

function Thumbnail({ viewer, pageIndex }: { viewer: Viewer; pageIndex: number }) {
  const holder = useRef<HTMLDivElement>(null);
  const [src, setSrc] = useState<string | null>(() => thumbnails.get(viewer)?.get(pageIndex) ?? null);

  useEffect(() => {
    if (src || !holder.current) return;
    let cancelled = false;
    // Pages are rendered only when they scroll into view, so long documents open instantly.
    const observer = new IntersectionObserver((entries) => {
      if (!entries.some((entry) => entry.isIntersecting)) return;
      observer.disconnect();
      renderThumbnail(viewer, pageIndex)
        .then((url) => {
          if (!thumbnails.has(viewer)) thumbnails.set(viewer, new Map());
          thumbnails.get(viewer)!.set(pageIndex, url);
          if (!cancelled) setSrc(url);
        })
        .catch(() => undefined);
    }, { rootMargin: "300px" });
    observer.observe(holder.current);
    return () => {
      cancelled = true;
      observer.disconnect();
    };
  }, [viewer, pageIndex, src]);

  return <div ref={holder} className="thumb-image">{src ? <img src={src} alt="" draggable={false} /> : <span className="thumb-placeholder" />}</div>;
}

export function PagePicker({ viewer, pageCount, currentPage, selected, analysed, canAnalyse, onApply, onAnalyse, onClose }: Props) {
  const [picked, setPicked] = useState<Set<number>>(() => new Set(selected));
  const anchor = useRef<number | null>(null);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => event.key === "Escape" && onClose();
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  const toggle = (pageIndex: number, range: boolean) => {
    const start = anchor.current;
    setPicked((current) => {
      const next = new Set(current);
      if (range && start !== null) {
        const [from, to] = [Math.min(start, pageIndex), Math.max(start, pageIndex)];
        for (let page = from; page <= to; page++) next.add(page);
      } else if (next.has(pageIndex)) {
        next.delete(pageIndex);
      } else {
        next.add(pageIndex);
      }
      return next;
    });
    anchor.current = pageIndex;
  };

  const pages = [...picked].sort((a, b) => a - b);
  const count = `${picked.size} page${picked.size === 1 ? "" : "s"}`;

  return (
    <div className="modal-backdrop" onMouseDown={(event) => event.target === event.currentTarget && onClose()}>
      <div className="modal" role="dialog" aria-label="Select pages to analyse">
        <div className="modal-header">
          <div>
            <h2>Select pages to analyse</h2>
            <p>Click a page to add or remove it. Shift-click selects a range. Only the selected pages are sent for analysis.</p>
          </div>
          <button className="icon-button" onClick={onClose} aria-label="Close">×</button>
        </div>
        <div className="modal-tools">
          <button className="button small" onClick={() => setPicked(new Set([currentPage]))}>Only the page in view ({currentPage + 1})</button>
          <button className="button small" onClick={() => setPicked(new Set(Array.from({ length: pageCount }, (_, index) => index)))}>All pages</button>
          <button className="button small" onClick={() => setPicked(new Set())}>Clear</button>
        </div>
        <div className="thumb-grid">
          {Array.from({ length: pageCount }, (_, pageIndex) => (
            <button
              key={pageIndex}
              className={`thumb${picked.has(pageIndex) ? " is-picked" : ""}${pageIndex === currentPage ? " is-current" : ""}`}
              onClick={(event) => toggle(pageIndex, event.shiftKey)}
            >
              <Thumbnail viewer={viewer} pageIndex={pageIndex} />
              <span className="thumb-label">
                {pageIndex + 1}
                {analysed.has(pageIndex) && <em>analysed</em>}
              </span>
              {picked.has(pageIndex) && <span className="thumb-check">✓</span>}
            </button>
          ))}
        </div>
        <div className="modal-footer">
          <span>{picked.size} of {pageCount} pages selected</span>
          <div className="spacer" />
          <button className="button" disabled={picked.size === 0} onClick={() => onApply(pages)}>Keep selection</button>
          <button className="button primary" disabled={picked.size === 0 || !canAnalyse} onClick={() => onAnalyse(pages)}>Analyse {count}</button>
        </div>
      </div>
    </div>
  );
}
