import { useEffect, useRef } from "react";
import type { Signal, SourceMatch } from "../lib/api.ts";
import { BANDS, COPY, KIND_LABEL, type Row } from "../lib/model.ts";

const clip = (text: string, max: number) => (text.length <= max ? text : `${text.slice(0, max - 1).trimEnd()}…`);

function useReveal(active: boolean) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (active) ref.current?.scrollIntoView({ block: "nearest", behavior: "smooth" });
  }, [active]);
  return ref;
}

function Where({ row }: { row: Row }) {
  return (
    <span className="where">
      Page {row.passage.pageIndex + 1} <i>·</i> Paragraph {row.passage.number} <i>·</i> {row.passage.words} words
    </span>
  );
}

function SignalItem({ signal }: { signal: Signal }) {
  return (
    <li className={`signal ${signal.direction}`}>
      <span className="signal-mark" title={signal.direction === "ai" ? "Points to machine writing" : "Points to human writing"}>
        {signal.direction === "ai" ? "▲" : "▼"}
      </span>
      <div>
        <strong>{signal.label}</strong>
        <p>{signal.detail}</p>
        {signal.evidence.slice(0, 2).map((quote, index) => (
          <q key={index}>{clip(quote, 170)}</q>
        ))}
      </div>
    </li>
  );
}

function Meter({ label, value, hint }: { label: string; value: number | null; hint: string }) {
  return (
    <div className="meter" title={hint}>
      <span>{label}</span>
      <div className="meter-track">{value !== null && <div className="meter-fill" style={{ width: `${Math.round(value * 100)}%` }} />}</div>
      <b>{value === null ? "n/a" : `${Math.round(value * 100)}%`}</b>
    </div>
  );
}

export function AiCard({ row, active, onSelect }: { row: Row; active: boolean; onSelect: () => void }) {
  const ref = useReveal(active);
  const ai = row.ai!;
  const band = ai.band === "none" ? null : BANDS[ai.band];
  const color = band?.css ?? "#5f6b7a";
  const components = ai.components;
  return (
    <div ref={ref} className={`card${active ? " is-active" : ""}`} style={{ "--accent": color } as React.CSSProperties} onClick={onSelect}>
      <div className="card-top">
        <Where row={row} />
        <span className="score" style={{ background: band?.soft ?? "#eef1f4", color }}>
          {ai.probability}% <small>{band ? band.label : "Likely human"}</small>
        </span>
      </div>
      <p className="excerpt">{clip(row.passage.text, active ? 420 : 150)}</p>
      {!active && ai.signals.length > 0 && (
        <div className="chips">
          {ai.signals.filter((signal) => signal.direction === (ai.probability >= 50 ? "ai" : "human")).slice(0, 3).map((signal, index) => (
            <span key={index} className="chip">{signal.label}</span>
          ))}
        </div>
      )}
      {active && (
        <div className="details">
          <p className="summary">{ai.summary}</p>
          {!ai.reliable && <p className="caveat">Short passage: treat this score as indicative.</p>}
          <h4>Why this score</h4>
          <ul className="signals">
            {ai.signals.slice(0, 7).map((signal, index) => <SignalItem key={index} signal={signal} />)}
          </ul>
          <h4>Detectors</h4>
          <Meter label="Style reading" value={components.judge === null ? null : components.judge / 100} hint="Rubric-based reading of the passage by a language model" />
          <Meter label="Rewrite stability" value={components.rewrite} hint="Share of the wording a copy-editing model leaves untouched. Machine text scores above 94%." />
          <Meter label="Style rules" value={components.style} hint="Deterministic rules: rhythm, stock phrases, level of concrete detail" />
          <Meter label="Regeneration" value={components.regeneration === null ? null : Math.min(1, components.regeneration / 0.1)} hint="How closely a model reproduces the second half of the passage from the first half" />
        </div>
      )}
    </div>
  );
}

function Marked({ text, start, end }: { text: string; start: number; end: number }) {
  return (
    <>
      {text.slice(0, start)}
      <mark>{text.slice(start, end)}</mark>
      {text.slice(end)}
    </>
  );
}

function SourceBlock({ source }: { source: SourceMatch }) {
  return (
    <div className="source">
      <a href={source.url} target="_blank" rel="noreferrer" onClick={(event) => event.stopPropagation()}>
        <span className="source-icon">↗</span>
        <span>{source.title}</span>
      </a>
      <div className="source-meta">
        {source.domain} <i>·</i> {KIND_LABEL[source.kind]} <i>·</i> {source.similarity}% of the passage
      </div>
    </div>
  );
}

interface CopyCardProps {
  row: Row;
  active: boolean;
  onSelect: () => void;
  /** Sets the source aside: it stops counting as copied for the whole document. */
  onIgnore: (domain: string) => void;
}

export function CopyCard({ row, active, onSelect, onIgnore }: CopyCardProps) {
  const ref = useReveal(active);
  const copy = row.copy!;
  const [best, ...others] = copy.sources;
  const span = best.spans[0];
  return (
    <div ref={ref} className={`card${active ? " is-active" : ""}`} style={{ "--accent": COPY.css } as React.CSSProperties} onClick={onSelect}>
      <div className="card-top">
        <Where row={row} />
        <span className="score" style={{ background: COPY.soft, color: COPY.css }}>
          {copy.score}% <small>{KIND_LABEL[best.kind]}</small>
        </span>
      </div>
      <SourceBlock source={best} />
      {!active && span && <p className="excerpt">{clip(row.passage.text.slice(span.start, span.end), 150)}</p>}
      {active && (
        <div className="details">
          <h4>In this document</h4>
          <p className="quote document">
            {span ? <Marked text={clip(row.passage.text, 520)} start={Math.min(span.start, 519)} end={Math.min(span.end, 519)} /> : clip(row.passage.text, 520)}
          </p>
          <h4>Original text of the source</h4>
          {best.excerpts.map((excerpt, index) => (
            <p key={index} className="quote original">
              <Marked text={excerpt.text} start={excerpt.markStart} end={excerpt.markEnd} />
            </p>
          ))}
          {others.length > 0 && (
            <>
              <h4>Also found at</h4>
              {others.map((source) => <SourceBlock key={source.url} source={source} />)}
            </>
          )}
          <div className="card-actions">
            <button
              className="link-button"
              title="Use this when the page is the document itself, a quote of it or a source you allow. It applies to every paragraph."
              onClick={(event) => {
                event.stopPropagation();
                onIgnore(best.domain);
              }}
            >
              Not a source: ignore {best.domain}
            </button>
          </div>
        </div>
      )}
    </div>
  );
}

interface QuotedCardProps {
  row: Row;
  active: boolean;
  /** True when the reviewer set this source aside, false when the work title or author did. */
  manual: boolean;
  onSelect: () => void;
  onCount: (domain: string) => void;
}

/** A passage found on a page that is set aside: shown for transparency, left out of the score. */
export function QuotedCard({ row, active, manual, onSelect, onCount }: QuotedCardProps) {
  const ref = useReveal(active);
  const source = row.copy!.ignored[0];
  return (
    <div ref={ref} className={`card quoted${active ? " is-active" : ""}`} style={{ "--accent": "#a9a3bd" } as React.CSSProperties} onClick={onSelect}>
      <div className="card-top">
        <Where row={row} />
        <span className="score" style={{ background: "#eeecf4", color: "#5f5a72" }}>
          {source.similarity}% <small>{manual ? "Ignored by you" : "Names this work"}</small>
        </span>
      </div>
      <SourceBlock source={source} />
      {active && source.excerpts[0] && (
        <div className="details">
          <h4>Text on that page</h4>
          <p className="quote original">
            <Marked text={source.excerpts[0].text} start={source.excerpts[0].markStart} end={source.excerpts[0].markEnd} />
          </p>
        </div>
      )}
      <div className="card-actions">
        <button
          className="link-button"
          onClick={(event) => {
            event.stopPropagation();
            onCount(source.domain);
          }}
        >
          Count {source.domain} as a source
        </button>
      </div>
    </div>
  );
}
