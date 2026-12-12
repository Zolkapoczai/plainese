// Tier-0 legibility signals. Ported from the landing page demo (landing/index.html, "demo 1: policy
// console"), which promises what this code does. Differences from the demo, on purpose:
// - hidden characters also cover bidi isolates (Trojan Source), Unicode tag characters (ASCII
//   smuggling) and runs of variation selectors (emoji smuggling);
// - the word test accepts accented Latin, Greek and Cyrillic vowels and letters, so Hungarian,
//   German, Greek or Bulgarian prose is not penalised. English results are unchanged;
// - numbers ("12.50", "[1,") are neither words nor non-words: they count for nothing in the language
//   signal, so a list of ids or prices is not illegible;
// - the vector signal needs 8 or more floats, most of them in -1..1 (embedding-like), so a bounding
//   box or a price list is not a vector.

export type SignalId = 'language' | 'encoded' | 'vector' | 'entropy' | 'hidden';
export const SIGNAL_IDS: readonly SignalId[] = ['language', 'encoded', 'vector', 'entropy', 'hidden'];

// zero-width and bidi controls, invisible operators, BOM, bidi isolates, Unicode tag characters,
// and characters that render blank: combining grapheme joiner, Hangul fillers, Mongolian vowel separator
const HIDDEN = /[​-‏‪-‮⁠-⁤⁦-⁩﻿]|[\u{e0000}-\u{e007f}]|[͏ᅟᅠ᠎ㅤﾠ]/gu;
// one variation selector after a base character is normal (emoji, CJK variants); a run of them is not
const VS_RUN = /[︀-️\u{e0100}-\u{e01ef}]{2,}/gu;

export function stripHidden(s: string): string {
  return s.replace(HIDDEN, '').replace(VS_RUN, '');
}

export function hiddenCount(s: string): number {
  return (s.match(HIDDEN)?.length ?? 0) + (s.match(VS_RUN)?.length ?? 0);
}

const clamp = (x: number): number => Math.min(1, Math.max(0, x));

const VOWEL = /[aeiouyàáâãäåæèéêëìíîïòóôõöøùúûüűőýαεηιουωάέήίόύώϊϋΐΰаеёиоуыэюяъіїє]/iu;
const LETTER = /[\p{Script=Latin}\p{Script=Greek}\p{Script=Cyrillic}]/gu;
// numbers, dates, times, ranges and reference numbers: 12.50, 1,250.00, 2026-12-20, 10:30, 2026/114
const NUMBER = /^[-+]?\d[\d.,%/:-]*$/;

function isWord(t: string): boolean {
  return t.length > 0 && t.length <= 24 && VOWEL.test(t)
    && (t.match(LETTER)?.length ?? 0) / t.length >= 0.6
    && !/\p{Ll}\p{Lu}/u.test(t) && !/\p{L}\d|\d\p{L}/u.test(t);
}

/** Share of characters that sit in word-like tokens, 0..1. */
export function legibility(s: string): number {
  let good = 0;
  let all = 0;
  for (const raw of s.trim().split(/\s+/).filter(Boolean)) {
    const t = raw.replace(/^[[("'“]+|[\])"'”.,!?:;]+$/g, '');
    if (NUMBER.test(t)) continue;
    all += raw.length;
    if (isWord(t)) good += raw.length;
  }
  return all ? good / all : 1;
}

/** Shannon entropy in bits per character (code point). */
export function entropy(s: string): number {
  const chars = [...s];
  const f = new Map<string, number>();
  for (const c of chars) f.set(c, (f.get(c) ?? 0) + 1);
  let h = 0;
  for (const n of f.values()) h -= (n / chars.length) * Math.log2(n / chars.length);
  return h;
}

const ENCODED_RUN = /[A-Za-z0-9+/=_-]{24,}|[0-9a-f]{16,}/gi;
const FLOAT = /^-?\d*\.\d+(e-?\d+)?$/i;

/** Penalty per signal, 0..1. `text` is the free text of a message; `all` holds every string in it. */
export function penalties(text: string, all: readonly string[] = [text]): Record<SignalId, number> {
  const visible = stripHidden(text);
  const compact = visible.replace(/\s/g, '');
  const runs = (visible.match(ENCODED_RUN) ?? []).join('').length;
  const tokens = visible.split(/[\s,[\]()]+/).filter(Boolean);
  const floats = tokens.filter((x) => FLOAT.test(x));
  const unit = floats.filter((x) => Math.abs(Number(x)) <= 1).length;
  return {
    language: 1 - legibility(visible),
    encoded: compact.length ? clamp((runs / compact.length) * 1.5) : 0,
    vector: floats.length >= 8 && unit * 2 > floats.length ? clamp((floats.length / tokens.length) * 1.2) : 0,
    entropy: clamp((entropy(compact) - 4.6) / 1.0),
    hidden: all.some((s) => hiddenCount(s) > 0) ? 1 : 0,
  };
}
