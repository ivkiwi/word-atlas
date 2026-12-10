import type { Atlas, WordRef } from "./types";

let row0 = new Uint16Array(64);
let row1 = new Uint16Array(64);
let row2 = new Uint16Array(64);

/**
 * Bounded Damerau-Levenshtein (optimal string alignment) distance.
 * Adjacent transpositions count as a single edit (e.g. `recieve` ↔ `receive` = 1).
 * Returns `maxDist + 1` as soon as distance is guaranteed to exceed `maxDist`.
 */
export function damerauLevenshtein(a: string, b: string, maxDist: number): number {
  const m = a.length;
  const n = b.length;
  if (Math.abs(m - n) > maxDist) return maxDist + 1;
  if (a === b) return 0;
  if (m === 0) return n;
  if (n === 0) return m;

  const need = n + 1;
  if (row0.length < need) {
    const cap = need + 16;
    row0 = new Uint16Array(cap);
    row1 = new Uint16Array(cap);
    row2 = new Uint16Array(cap);
  }

  let prev2 = row0;
  let prev1 = row1;
  let curr = row2;
  const inf = maxDist + 1;

  for (let j = 0; j <= n; j++) prev1[j] = j;

  for (let i = 1; i <= m; i++) {
    curr[0] = i;
    const ai = a.charCodeAt(i - 1);
    const jStart = Math.max(1, i - maxDist);
    const jEnd = Math.min(n, i + maxDist);
    if (jStart > 1) curr[jStart - 1] = inf;

    let rowMin = inf;
    for (let j = jStart; j <= jEnd; j++) {
      const bj = b.charCodeAt(j - 1);
      const cost = ai === bj ? 0 : 1;
      let d = prev1[j] + 1;
      const ins = curr[j - 1] + 1;
      if (ins < d) d = ins;
      const sub = prev1[j - 1] + cost;
      if (sub < d) d = sub;
      if (
        i > 1 &&
        j > 1 &&
        ai === b.charCodeAt(j - 2) &&
        a.charCodeAt(i - 2) === bj
      ) {
        const trans = prev2[j - 2] + 1;
        if (trans < d) d = trans;
      }
      curr[j] = d;
      if (d < rowMin) rowMin = d;
    }

    if (jEnd < n) curr[jEnd + 1] = inf;
    if (rowMin > maxDist) return inf;

    const tmp = prev2;
    prev2 = prev1;
    prev1 = curr;
    curr = tmp;
  }

  return prev1[n] <= maxDist ? prev1[n] : maxDist + 1;
}

const normalize = (text: string) => text.toLocaleLowerCase("ru-RU").replace(/ё/g, "е");

export function searchAtlas(atlas: Atlas, raw: string, limit = 40): WordRef[] {
  const q = normalize(raw.trim());
  if (!q) return [];
  const hits: [number, WordRef][] = [];
  for (const w of atlas.words) {
    const word = normalize(w.word);
    const meaning = normalize(w.search ?? w.ru);
    let score = 0;
    if (word === q) score = 1000;
    else if (word.startsWith(q)) score = 500 - word.length;
    else if (word.includes(q)) score = 200 - word.indexOf(q) - word.length;
    else if (meaning.includes(q)) {
      for (const value of meaning.split(/[;,]/)) {
        const segment = value.trim();
        const first = segment.indexOf(q);
        if (first < 0) continue;
        let rank = segment === q ? 80 : first === 0 ? 60 : 20;
        if (rank === 20)
          for (let at = first; at >= 0; at = segment.indexOf(q, at + 1))
            if (!/[\p{L}\p{N}_]$/u.test(segment.slice(0, at))) {
              rank = 40;
              break;
            }
        // Length must not move a match below a weaker match tier.
        score = Math.max(score, rank - Math.min(19, segment.length * 0.2));
      }
    }
    if (score > 0) hits.push([score, w]);
  }
  // Typo fallback works on English spelling only; a Cyrillic query has nothing to misspell there.
  if (q.length >= 3 && hits.length < 5 && !/\p{Script=Cyrillic}/u.test(q)) {
    const maxDist = q.length <= 5 ? 1 : 2;
    const seen = new Set(hits.map((h) => h[1].id));
    for (const w of atlas.words) {
      const lenDiff = Math.abs(w.word.length - q.length);
      if (lenDiff > maxDist || seen.has(w.id)) continue;
      const dist = damerauLevenshtein(q, normalize(w.word), maxDist);
      if (dist <= maxDist) hits.push([120 - dist * 40 - lenDiff, w]);
    }
  }
  hits.sort((a, b) => b[0] - a[0] || a[1].order - b[1].order);
  return hits.slice(0, limit).map(([, word]) => word);
}
