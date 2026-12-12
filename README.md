# Originality Check

A Nutrient.io demo that checks a PDF for machine-written text and for text copied from the web. It shows the result on the document itself in the Nutrient Web SDK viewer.

![AI detection](docs/screenshots/01-ai-detection.jpg)

1. **Open and select.** The PDF opens in the Nutrient Web SDK. You choose the pages to check: type a range, or pick pages from thumbnails with the **Select pages to analyse…** button in the viewer toolbar. **Whole document** runs every page in one go, after showing an estimate of the token use. Only the selected pages are analysed.
2. **Read the text.** The Web SDK returns the text lines of each selected page with their position (`textLinesForPageIndex`). The client groups them into paragraphs. Headings and page numbers are left out. Runs of very short paragraphs (dialogue, list items) are grouped, so that every passage has enough text to score.
3. **Detect machine writing.** Each passage gets a probability from four signals:
   - **Style reading.** A language model reads the passage against a fixed rubric of machine and human habits. It returns a probability, the rules that fired and the quotes behind them.
   - **Rewrite stability.** A copy-editing model is asked to improve the passage. Machine text comes back almost unchanged, human text does not.
   - **Regeneration.** A model writes the second half of the passage from the first half, five times. Machine text is reproduced more closely.
   - **Style rules.** Deterministic checks that run offline: sentence rhythm, stock phrases, lists of three, level of concrete detail.
4. **Find online sources.** Each passage is searched on Wikipedia and Wikisource (free) and, with the **Whole web** option, through one web search per passage. Every candidate page is downloaded and compared word by word, so a match is always backed by the real text of the source. Reworded copies are matched sentence by sentence with multilingual embeddings.
   - **Published works.** A book or article that is already published is quoted and sold all over the web. The title and author of the work, read from the PDF or typed in, set those pages apart: a page that names them is listed as a quote of the work and left out of the score. Editing them after an analysis re-sorts the sources at once, with no new search.
   - **Reviewer decisions.** Any source can be ignored, or counted again, for the whole document with one click.
5. **Show the result.** The viewer highlights each passage with Web SDK highlight annotations:
   - red: machine-written, 90% and above
   - orange: 60 to 90%
   - yellow: 30 to 60%
   - purple: found in an online source
6. **Review.** The side panel has one tab for AI generation and one for copied content. Each tab gives a score for the document, for each page and for each paragraph. A strip of page chips shows the score of every analysed page. The findings follow the page in view: click a chip or scroll the document. Clicking a finding jumps to the passage, frames it and pins a note that always stays inside the page. Clicking a highlight opens its finding. Copied passages show the source link and the original text of the source.
   - The panel can be resized by dragging its edge, moved to the other side or hidden. In a narrow window it moves under the document.
7. **Export.** The highlights are regular PDF annotations. **Export annotated PDF** saves them with a note that holds the verdict, the source and the original text.

![Copied content](docs/screenshots/02-copied-content.jpg)

![Page selection](docs/screenshots/03-page-selection.jpg)

## Nutrient technology used

- **Nutrient Web SDK** (`@nutrient-sdk/viewer`), standalone, in the browser: viewing, text extraction with positions, highlight annotations, custom overlay items, custom toolbar buttons, page thumbnails, PDF export.

The detection itself runs on a small Node.js server and uses the OpenAI API.

## Results on the bundled checks

`npm run eval` runs both detectors without the viewer.

- **Samples.** 20 of the 21 sample paragraphs match their ground truth. The miss is one paragraph of the machine-written short story, scored 43%. The models and the web search results change over time, so a new run can give a different count. A run on 12 December 2026 with an empty cache matched 18 of the 21 paragraphs.
- **Benchmark** (`npm run eval -- --benchmark`). The benchmark has 40 human passages: news, encyclopedia, fiction and essays written before chat models. It compares them with 56 passages on the same topics, written by six OpenAI models in English and French:

| | below 30% | 30 to 60% | 60 to 90% | 90% and above |
|---|---|---|---|---|
| Human (40) | 40 | 0 | 0 | 0 |
| Machine (56) | 2 | 2 | 7 | 45 |

The weights of the ensemble were tuned on this benchmark, so treat these numbers as a best case and test on your own documents.

## Limits

- A detector gives a probability, not a proof. Scores are a reason to look closer, never a verdict on their own.
- Literary fiction from the latest models is the hardest case, and short passages (under 40 words) are only indicative.
- All models used here are OpenAI models. Text from other vendors is scored with the same signals, and the vendor is not identified.
- Scanned pages need OCR first: the app reads the text layer of the PDF.
- Multi-column pages are read in simple top-to-bottom order.
- Highlights of partial matches are placed by measuring the text of each line, so their edges can be off by a few characters.
- Sources behind a login, in PDF files or missing from the search index are not found.
- Telling a source from a quote relies on the title and author of the work. A page that copies the work without naming either still counts as a source until the reviewer ignores it.
- A whole book is thousands of paragraphs: with the Whole web option that is one web search per paragraph. Start with a few pages.

## Prerequisites

- Node.js 20 or later and npm
- An OpenAI API key with access to the models below and to the web search tool

## Environment variables

Copy `.env.example` to `.env` and fill it in.

| Variable | Purpose | Default |
|---|---|---|
| `OPENAI_API_KEY` | Used for detection and for the web search | required |
| `NUTRIENT_LICENSE_KEY` | Nutrient Web SDK license key, served to the browser by `GET /api/config` | empty = evaluation mode with watermark |
| `OPENAI_JUDGE_MODEL` | Model for the style reading | `gpt-6.2-sol` |
| `OPENAI_REGEN_MODEL` | Model for the rewrite and regeneration probes. Must accept `n` and `temperature` | `gpt-4.1-mini` |
| `OPENAI_SEARCH_MODEL` | Model that runs the web search tool | `gpt-4.1-mini` |
| `OPENAI_EMBED_MODEL` | Embedding model for reworded copies | `text-embedding-3-small` |
| `API_PORT` | Port of the analysis server | `8787` |

Every API answer and every downloaded page is cached in `.cache/`, so analysing the same passage again costs nothing. The panel shows the number of calls and tokens of the last run. Choose **Wikipedia only** in the options to skip the web search, which is the largest part of the token use.

## Build and run

```bash
npm install
```

```bash
npm run dev
```

Open <http://localhost:5173>. `npm install` copies the Web SDK assets from the npm package into `client/public/nutrient-viewer-lib`.

For a single server without Vite:

```bash
npm run build && npm start
```

Open <http://localhost:8787>.

Other commands:

| Command | Purpose |
|---|---|
| `npm run eval` | Checks both detectors against `samples/ground-truth.json` |
| `npm run eval -- --benchmark` | Adds the human against machine benchmark (downloads public text, about 400 API calls on the first run) |
| `npm run samples` | Rebuilds the sample PDFs and their ground truth |
| `npm run typecheck` | Type-checks server and client |

PDF files placed in `customer/` appear in the sample list under "Local files". Git ignores that folder.

## Project layout

```
client/src/lib/passages.ts    text lines to paragraphs, character ranges to page rectangles
client/src/lib/viewer.ts      Web SDK integration: highlights, overlay note, thumbnails, export
client/src/App.tsx            run control, options, scores, page strip, tabs, panel layout
server/ai/                    the four machine-writing signals and their ensemble
server/plagiarism/            source search, page download, word alignment, reworded-copy matching
scripts/                      sample builder, benchmark corpus, evaluation
samples/                      synthetic demo PDFs and ground truth
```
