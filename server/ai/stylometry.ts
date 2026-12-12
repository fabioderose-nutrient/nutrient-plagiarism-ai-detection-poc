import { clamp, mean, splitSentences, stdev, tokenize } from "../lib/text.ts";
import type { Signal } from "./types.ts";

/**
 * Deterministic style rules. Each rule is cheap, runs offline and returns the
 * quotes that triggered it, so a reviewer can check the reasoning by hand.
 */

const VOCABULARY: Record<string, RegExp[]> = {
  en: [
    /\bdelv(?:e|es|ed|ing)\b/gi, /\btapestry\b/gi, /\btestament to\b/gi, /\bintricate\b/gi, /\bpivotal\b/gi,
    /\bmultifaceted\b/gi, /\bunderscor(?:e|es|ed|ing)\b/gi, /\brealm of\b/gi, /\b(?:ever-)?(?:evolving|changing) landscape\b/gi,
    /\bnavigat(?:e|es|ing) the complexit\w+/gi, /\bplays? an? (?:crucial|vital|pivotal|key|significant|central) role\b/gi,
    /\bit(?:'s| is) (?:important|worth|crucial|essential) (?:to )?(?:note|noting|remember|recognize)\b/gi,
    /\bin (?:conclusion|summary|essence)\b/gi, /\bin today['’]s [\w-]+(?: [\w-]+)? world\b/gi, /\bfast-paced\b/gi,
    /\bfoster(?:s|ed|ing)?\b/gi, /\bleverag(?:e|es|ed|ing)\b/gi, /\bseamless(?:ly)?\b/gi, /\bholistic\b/gi,
    /\bnuanced\b/gi, /\brobust\b/gi, /\bcutting-edge\b/gi, /\bgame-chang\w+/gi, /\bunlock(?:s|ing)? the\b/gi,
    /\bharness(?:es|ing)? the\b/gi, /\bsheds? light on\b/gi, /\ba myriad of\b/gi, /\bstands? as an?\b/gi,
    /\bserves? as an?\b/gi, /\bnot only\b[^.]{3,70}\bbut also\b/gi, /\bat its core\b/gi, /\ba beacon of\b/gi,
    /\bresonat(?:e|es|ed|ing) with\b/gi, /\bembark(?:s|ed|ing)? on\b/gi, /\bthe interplay\b/gi,
    /(?:^|[.!?]\s+)(?:Moreover|Furthermore|Additionally|Consequently|Ultimately|Importantly|Notably),/g,
    /\ba sense of\b/gi, /\bvibrant\b/gi, /\bprofound(?:ly)?\b/gi, /\benduring\b/gi, /\btransformative\b/gi,
  ],
  fr: [
    /\bil (?:est|reste|demeure) (?:important|essentiel|crucial|intéressant|primordial) de (?:noter|souligner|rappeler|comprendre)\b/gi,
    /\bil convient de (?:noter|souligner|rappeler)\b/gi, /\ben (?:conclusion|somme|définitive|résumé)\b/gi,
    /\bjou(?:e|ent|ait|aient) un rôle (?:crucial|essentiel|clé|central|majeur|déterminant)\b/gi,
    /\bà l['’]ère (?:du|de la|des|de l['’])/gi, /\bdans un monde (?:où|en)\b/gi, /\bforce est de constater\b/gi,
    /\btémoign(?:e|ent|ait) d(?:e|u|es|['’])/gi, /\benjeux? (?:majeurs?|cruciaux?|essentiels?)\b/gi,
    /\bs['’]inscri(?:t|vent) dans\b/gi, /\bmet(?:tent)? en lumière\b/gi, /\bnon seulement\b[^.]{3,70}\bmais (?:aussi|également)\b/gi,
    /\bbien plus qu['’]/gi, /\bne se (?:limite|résume|contente|réduit) pas\b/gi, /\bque ce soit\b[^.]{3,50}\bou\b/gi,
    /(?:^|[.!?]\s+)(?:De plus|En outre|Par ailleurs|Ainsi|Néanmoins|Toutefois|Par conséquent|De surcroît|En effet|Enfin),/g,
    /\bincontournables?\b/gi, /\bvéritables?\b/gi, /\bau cœur d(?:e|u|es)\b/gi, /\bau fil d(?:u|es)\b/gi,
    /\bune (?:symphonie|danse|mosaïque|tapisserie) d(?:e|['’])/gi, /\btiss(?:e|ent|ait|aient|er)\b/gi,
    /\bà la fois\b[^.]{3,50}\bet\b/gi, /\bune sorte de\b/gi, /\bcomme si\b/gi,
  ],
};

const ANTITHESIS: Record<string, RegExp[]> = {
  en: [
    /\b(?:is|was|are|were|it['’]s|isn['’]t|wasn['’]t|aren['’]t|weren['’]t)\s+(?:not|n['’]t)?\s*(?:just|only|merely|simply|about)?\b[^.;:!?—–]{2,60}[;,—–:]\s*(?:it|this|that|they|he|she)(?:['’]s| is| was| were| are)\b/gi,
    /\bnot (?:just|only|merely|simply) [^.!?]{2,60}\bbut\b/gi,
    /\b(?:isn['’]t|wasn['’]t|aren['’]t|weren['’]t|is not|was not|did not|didn['’]t|does not|doesn['’]t) [^.!?]{2,60}[.!?]\s+(?:It|This|That|They|He|She)(?:['’]s| is| was| were| are| \w+ed)\b/g,
    /\b(?:less|more) (?:about|of an?) [^.!?,;]{2,40} (?:and|than) (?:more )?(?:about|of an?)?\b/gi,
  ],
  fr: [
    /\b(?:ce n['’](?:est|était)|n['’](?:est|était)|ne (?:sont|sera)|n['’]étaient)\s+(?:pas|plus)\b[^.!?]{2,80}[.,;:!?–—]\s*(?:c['’](?:est|était)|il|elle|ils|elles|on)\b/gi,
    /\bnon pas\b[^.!?]{2,60}\bmais\b/gi,
    /\b(il|elle|je|on|ils|elles|nous|tu) (?:ne |n['’])[\p{L}'’]+(?: [\p{L}'’]+)? (?:pas|plus|jamais|rien)\b[^.!?:;]{0,60}[.:;]\s*\1 /giu,
    /\bpas (?:seulement|simplement|juste)\b[^.!?]{2,60}\b(?:mais|c['’]est)\b/gi,
    /\b(?:pas|plus|ni) (?:un|une|de|d['’])[^.!?,]{1,30}[.,]\s*(?:pas|plus|ni) (?:un|une|de|d['’])/gi,
  ],
};

const SIMILE: Record<string, RegExp[]> = {
  en: [/\blike (?:a|an|the|some|something)\b/gi, /\bas (?:if|though)\b/gi, /\bas \w+ as (?:a|an|the)\b/gi],
  fr: [/\bcomme (?:un|une|des|le|la|les|l['’]|si|on|s['’]il|quand|pour)\b/gi, /\btels? (?:un|une|des)\b/gi, /\btelles? (?:un|une|des)\b/gi, /\bà la manière d/gi],
};

const INFORMAL: Record<string, RegExp[]> = {
  en: [/\b(?:gonna|wanna|kinda|sorta|dunno|yeah|nope|ok|okay|lol|btw|imo|stuff|guys?)\b/gi, /\.\.\.|\?\?|!!/g, /\b(?:I|we) (?:think|guess|suppose|mean)\b/g, /\([^)]{3,80}\)/g],
  fr: [/\b(?:bah|ben|bof|ouais|bref|genre|truc|machin|mec|nana|sympa|chouette|quand même|du coup)\b/gi, /\.\.\.|\?\?|!!/g, /\([^)]{3,80}\)/g],
};

function collect(text: string, patterns: RegExp[] | undefined): string[] {
  const hits: string[] = [];
  for (const pattern of patterns ?? []) {
    for (const match of text.matchAll(pattern)) hits.push(match[0].replace(/\s+/g, " ").trim());
  }
  return hits;
}

function unique(values: string[], limit = 4): string[] {
  return [...new Set(values.map((value) => (value.length > 90 ? `${value.slice(0, 89)}…` : value)))].slice(0, limit);
}

export interface StyleResult {
  /** 0 to 1, share of style evidence pointing to machine writing. */
  score: number;
  signals: Signal[];
  features: Record<string, number>;
}

export function analyseStyle(text: string, language: string): StyleResult {
  const lang = language in VOCABULARY ? language : "en";
  const sentences = splitSentences(text);
  const words = tokenize(text).length || 1;
  const per100 = (count: number) => (count / words) * 100;
  const signals: Signal[] = [];
  const features: Record<string, number> = {};
  let points = 0;

  const add = (signal: Omit<Signal, "strength"> & { strength: number }, weight: number) => {
    signal.strength = clamp(signal.strength, 0, 1);
    if (signal.strength < 0.15) return;
    signals.push(signal);
    points += (signal.direction === "ai" ? 1 : -1) * signal.strength * weight;
  };

  // Stock vocabulary and connectives.
  const vocabulary = collect(text, VOCABULARY[lang]);
  features.vocabulary = per100(vocabulary.length);
  add({
    id: "style:vocabulary",
    label: "Stock AI phrasing",
    detail: `${vocabulary.length} stock phrase${vocabulary.length === 1 ? "" : "s"} that language models overuse (${features.vocabulary.toFixed(1)} per 100 words).`,
    direction: "ai",
    strength: features.vocabulary / 2.5,
    evidence: unique(vocabulary),
  }, 1.2);

  // "It is not X. It is Y." reversals.
  const antithesis = collect(text, ANTITHESIS[lang]);
  features.antithesis = per100(antithesis.length);
  add({
    id: "style:antithesis",
    label: "Negation then correction",
    detail: `${antithesis.length} "not X, but Y" reversal${antithesis.length === 1 ? "" : "s"}, a signature rhetorical move of chat models.`,
    direction: "ai",
    strength: features.antithesis / 1.2,
    evidence: unique(antithesis, 3),
  }, 1.3);

  // Anaphora: consecutive sentences opening with the same word.
  const openers = sentences.map((sentence) => tokenize(sentence.text)[0]?.norm ?? "");
  const anaphora: string[] = [];
  for (let i = 0; i + 2 < sentences.length; i++) {
    if (openers[i] && openers[i] === openers[i + 1] && openers[i] === openers[i + 2] && openers[i].length > 1) {
      anaphora.push(sentences.slice(i, i + 3).map((sentence) => sentence.text).join(" "));
      i += 2;
    }
  }
  features.anaphora = anaphora.length;
  add({
    id: "style:anaphora",
    label: "Triple repetition",
    detail: `${anaphora.length} run${anaphora.length === 1 ? "" : "s"} of three sentences built on the same opening word.`,
    direction: "ai",
    strength: anaphora.length * 0.6,
    evidence: unique(anaphora, 2),
  }, 1.0);

  // Lists of exactly three.
  const tricolon = collect(text, [/[\p{L}'’-]+(?: [\p{L}'’-]+){0,3}, [\p{L}'’-]+(?: [\p{L}'’-]+){0,3},? (?:and|et|or|ou) [\p{L}'’-]+/giu]);
  features.tricolon = per100(tricolon.length);
  add({
    id: "style:tricolon",
    label: "Rule of three",
    detail: `${tricolon.length} list${tricolon.length === 1 ? "" : "s"} of exactly three items (${features.tricolon.toFixed(1)} per 100 words).`,
    direction: "ai",
    strength: (features.tricolon - 0.6) / 1.5,
    evidence: unique(tricolon, 3),
  }, 0.6);

  // Stacked similes.
  const similes = collect(text, SIMILE[lang]);
  features.simile = per100(similes.length);
  add({
    id: "style:simile",
    label: "Stacked similes",
    detail: `${similes.length} comparison${similes.length === 1 ? "" : "s"} (${features.simile.toFixed(1)} per 100 words). Generated literary prose leans on one image per sentence.`,
    direction: "ai",
    strength: (features.simile - 0.7) / 1.8,
    evidence: unique(similes.map((hit) => contextAround(text, hit)), 3),
  }, 0.9);

  // Mid-sentence dashes.
  const dashes = [...text.matchAll(/\S\s?[—–]\s?\S/g)].length;
  features.dash = per100(dashes);
  add({
    id: "style:dash",
    label: "Em dash asides",
    detail: `${dashes} mid-sentence dash${dashes === 1 ? "" : "es"} (${features.dash.toFixed(1)} per 100 words).`,
    direction: "ai",
    strength: (features.dash - 0.4) / 1.6,
    evidence: [],
  }, 0.6);

  // Sentence rhythm.
  if (sentences.length >= 5) {
    const lengths = sentences.map((sentence) => sentence.words);
    const variation = stdev(lengths) / (mean(lengths) || 1);
    features.burstiness = variation;
    add({
      id: "style:uniform",
      label: "Even sentence rhythm",
      detail: `Sentence lengths vary little (coefficient of variation ${variation.toFixed(2)}). Human prose is usually burstier.`,
      direction: "ai",
      strength: (0.42 - variation) / 0.2,
      evidence: [],
    }, 0.9);
    add({
      id: "style:bursty",
      label: "Irregular sentence rhythm",
      detail: `Sentence lengths swing widely (coefficient of variation ${variation.toFixed(2)}).`,
      direction: "human",
      strength: (variation - 0.75) / 0.5,
      evidence: [],
    }, 0.5);
  }

  // Concrete detail: numbers and mid-sentence proper nouns.
  const specifics = [...text.matchAll(/(?<![.!?…]\s)(?<!^)\b\p{Lu}[\p{L}'’-]{2,}|\b\d[\d.,:/-]*\b/gu)].length;
  features.specifics = per100(specifics);
  add({
    id: "style:specifics",
    label: "Dense concrete detail",
    detail: `${features.specifics.toFixed(1)} names, dates or figures per 100 words. Generated text tends to stay generic.`,
    direction: "human",
    strength: (features.specifics - 7) / 8,
    evidence: [],
  }, 0.8);

  // Informal texture.
  const informal = collect(text, INFORMAL[lang]);
  features.informal = per100(informal.length);
  add({
    id: "style:informal",
    label: "Informal texture",
    detail: `${informal.length} informal marker${informal.length === 1 ? "" : "s"} (asides, fillers, loose punctuation).`,
    direction: "human",
    strength: features.informal / 2,
    evidence: unique(informal, 3),
  }, 0.8);

  return { score: clamp(0.5 + points / 4, 0, 1), signals, features };
}

function contextAround(text: string, hit: string): string {
  const index = text.indexOf(hit);
  if (index < 0) return hit;
  const tail = text.slice(index, index + 70);
  const stop = tail.search(/[.!?;]/);
  return (stop > 12 ? tail.slice(0, stop) : tail).replace(/\s+/g, " ").trim();
}
