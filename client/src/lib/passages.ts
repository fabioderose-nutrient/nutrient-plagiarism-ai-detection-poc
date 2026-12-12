/**
 * Turns the text lines reported by the viewer into passages: paragraphs, with
 * runs of very short paragraphs (dialogue, list items) grouped so that every
 * passage is long enough to be scored.
 */

export interface RawLine {
  contents: string;
  left: number;
  top: number;
  width: number;
  height: number;
}

export interface Line {
  text: string;
  /** Offset of this line inside the passage text. */
  start: number;
  left: number;
  top: number;
  width: number;
  height: number;
}

export interface Box {
  left: number;
  top: number;
  width: number;
  height: number;
}

export interface Passage {
  id: string;
  pageIndex: number;
  /** 1-based position on the page. */
  number: number;
  text: string;
  words: number;
  lines: Line[];
  box: Box;
  /** Text of the passage just before this one on the page. */
  context: string;
}

const STANDALONE_WORDS = 40;
const GROUP_TARGET_WORDS = 60;
const TOO_SHORT_WORDS = 30;
export const MIN_ANALYSED_WORDS = 12;

const countWords = (text: string) => (text.match(/[\p{L}\p{N}]+(?:['’-][\p{L}\p{N}]+)*/gu) ?? []).length;

const median = (values: number[]) => {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.floor(sorted.length / 2)];
};

interface Paragraph {
  lines: Omit<Line, "start">[];
  heading: boolean;
}

function toText(lines: Omit<Line, "start">[]): { text: string; lines: Line[] } {
  let text = "";
  const placed: Line[] = [];
  for (const line of lines) {
    if (text) {
      const hyphenated = /[\p{L}]-$/u.test(text) && /^[\p{Ll}]/u.test(line.text);
      if (!hyphenated) text += " ";
    }
    placed.push({ ...line, start: text.length });
    text += line.text;
  }
  return { text, lines: placed };
}

function boxOf(lines: Box[]): Box {
  const left = Math.min(...lines.map((line) => line.left));
  const top = Math.min(...lines.map((line) => line.top));
  const right = Math.max(...lines.map((line) => line.left + line.width));
  const bottom = Math.max(...lines.map((line) => line.top + line.height));
  return { left, top, width: right - left, height: bottom - top };
}

export function buildPassages(pageIndex: number, raw: RawLine[]): Passage[] {
  // Clean up and put the lines in reading order.
  const cleaned = raw
    .map((line) => ({ ...line, text: line.contents.replace(/[\r\n]+/g, " ").replace(/\s+/g, " ").trim() }))
    .filter((line) => line.text.length > 0 && line.width > 0)
    .sort((a, b) => (Math.abs(a.top - b.top) < Math.min(a.height, b.height) * 0.5 ? a.left - b.left : a.top - b.top));

  // Pieces that sit on the same baseline belong to one visual line.
  const lines: Omit<Line, "start">[] = [];
  for (const piece of cleaned) {
    const last = lines[lines.length - 1];
    if (last && Math.abs(last.top - piece.top) < Math.min(last.height, piece.height) * 0.5 && piece.left >= last.left + last.width - 2) {
      const right = Math.max(last.left + last.width, piece.left + piece.width);
      const top = Math.min(last.top, piece.top);
      last.height = Math.max(last.top + last.height, piece.top + piece.height) - top;
      last.top = top;
      last.width = right - last.left;
      last.text = `${last.text} ${piece.text}`;
    } else {
      lines.push({ text: piece.text, left: piece.left, top: piece.top, width: piece.width, height: piece.height });
    }
  }
  const body = lines.filter((line) => !/^[-–—]?\s*\d{1,4}\s*[-–—]?$/.test(line.text));
  if (body.length === 0) return [];

  const height = median(body.map((line) => line.height));
  const steps = body.slice(1).map((line, index) => line.top - body[index].top).filter((step) => step > 0 && step < height * 4);
  const leading = median(steps) || height * 1.3;
  const left = Math.min(...body.map((line) => line.left));
  const right = Math.max(...body.map((line) => line.left + line.width));
  const span = right - left || 1;

  // Split into paragraphs on vertical gaps, first-line indents and short closing lines.
  const paragraphs: Paragraph[] = [];
  body.forEach((line, index) => {
    const previous = body[index - 1];
    const heading = line.height > height * 1.25;
    let breakBefore = !previous || heading || paragraphs[paragraphs.length - 1].heading;
    if (previous && !breakBefore) {
      const gap = line.top - previous.top;
      const indented = line.left - previous.left > height * 0.8;
      const previousEndsShort = previous.left + previous.width < right - span * 0.12 && /[.!?…:»”"]$/.test(previous.text);
      const dialogue = /^[—–]\s/.test(line.text);
      breakBefore = gap > leading * 1.35 || gap < -height || indented || previousEndsShort || dialogue;
    }
    if (breakBefore) paragraphs.push({ lines: [line], heading });
    else paragraphs[paragraphs.length - 1].lines.push(line);
  });

  // Group runs of short paragraphs so that each passage carries enough text.
  const groups: Omit<Line, "start">[][] = [];
  let buffer: Omit<Line, "start">[] | null = null;
  const wordsOf = (group: Omit<Line, "start">[]) => countWords(group.map((line) => line.text).join(" "));
  for (const paragraph of paragraphs) {
    const words = wordsOf(paragraph.lines);
    // Titles, captions and running heads are not prose: a lone short line with no closing punctuation is left out.
    const label = paragraph.lines.length === 1 && words < 15 && !/[.!?…:"»”]$/.test(paragraph.lines[0].text);
    if ((paragraph.heading && words < 15) || label) continue;
    if (words >= STANDALONE_WORDS) {
      if (buffer) {
        if (wordsOf(buffer) < TOO_SHORT_WORDS) {
          groups.push([...buffer, ...paragraph.lines]);
          buffer = null;
          continue;
        }
        groups.push(buffer);
        buffer = null;
      }
      groups.push(paragraph.lines);
    } else {
      buffer = buffer ? [...buffer, ...paragraph.lines] : [...paragraph.lines];
      if (wordsOf(buffer) >= GROUP_TARGET_WORDS) {
        groups.push(buffer);
        buffer = null;
      }
    }
  }
  if (buffer) {
    if (wordsOf(buffer) < TOO_SHORT_WORDS && groups.length > 0) groups[groups.length - 1] = [...groups[groups.length - 1], ...buffer];
    else groups.push(buffer);
  }

  const passages: Passage[] = [];
  for (const group of groups) {
    const { text, lines: placed } = toText(group);
    const words = countWords(text);
    if (words < MIN_ANALYSED_WORDS) continue;
    passages.push({
      id: `p${pageIndex}-${passages.length + 1}`,
      pageIndex,
      number: passages.length + 1,
      text,
      words,
      lines: placed,
      box: boxOf(placed),
      context: passages[passages.length - 1]?.text ?? "",
    });
  }
  return passages;
}

let measureContext: CanvasRenderingContext2D | null = null;

function measure(text: string): number {
  if (!measureContext) {
    measureContext = document.createElement("canvas").getContext("2d");
    if (measureContext) measureContext.font = '16px "Times New Roman", Times, serif';
  }
  return measureContext ? measureContext.measureText(text).width : text.length;
}

/** Page rectangles covering a character range of a passage, one per line. */
export function boxesForRange(passage: Passage, start: number, end: number): Box[] {
  const boxes: Box[] = [];
  for (const line of passage.lines) {
    const lineEnd = line.start + line.text.length;
    if (end <= line.start || start >= lineEnd) continue;
    const from = Math.max(start, line.start) - line.start;
    const to = Math.min(end, lineEnd) - line.start;
    const total = measure(line.text) || 1;
    const x0 = from === 0 ? 0 : measure(line.text.slice(0, from)) / total;
    const x1 = to >= line.text.length ? 1 : measure(line.text.slice(0, to)) / total;
    if (x1 - x0 <= 0.002) continue;
    boxes.push({ left: line.left + x0 * line.width, top: line.top, width: (x1 - x0) * line.width, height: line.height });
  }
  return boxes;
}

/** Character ranges of the passage that are not inside any of the given ranges. */
export function complement(length: number, ranges: { start: number; end: number }[]): { start: number; end: number }[] {
  const sorted = [...ranges].sort((a, b) => a.start - b.start);
  const out: { start: number; end: number }[] = [];
  let cursor = 0;
  for (const range of sorted) {
    if (range.start > cursor) out.push({ start: cursor, end: range.start });
    cursor = Math.max(cursor, range.end);
  }
  if (cursor < length) out.push({ start: cursor, end: length });
  return out;
}
