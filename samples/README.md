# Sample documents

All three PDFs are built from scratch by `npm run samples`. `ground-truth.json` records where every paragraph comes from, and `npm run eval` checks both detectors against it.

| File | Content |
|---|---|
| `01-student-essay-mixed-sources.pdf` | An essay that mixes paragraphs generated with OpenAI models, paragraphs copied from Wikipedia and from the 1911 Encyclopaedia Britannica, one copied paragraph with a few words swapped, and one Wikipedia paragraph reworded sentence by sentence |
| `02-short-story-ai-generated.pdf` | A short story written entirely by a language model |
| `03-classic-novel-human-written.pdf` | An excerpt of a French novel from 1885 (Maupassant, Bel-Ami), human-written and in the public domain |

Text credits: Wikipedia articles "Lighthouse", "Fresnel lens" and "Eddystone Lighthouse" (CC BY-SA 4.0), and Wikisource (public domain texts).
