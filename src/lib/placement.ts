import type { Atlas, WordRef } from "../atlas/types";
import { MEDIA } from "../atlas/types";
import { shuffle } from "./text";

export const CEFR_CODES = ["A1", "A2", "B1", "B2", "C1", "C2"] as const;
export const CEFR_NAMES = ["Начальный", "Базовый", "Средний", "Выше среднего", "Продвинутый", "Свободный"] as const;
export const CEFR_IELTS = ["3.5 – 4.5", "4.5 – 5.0", "5.5 – 6.0", "6.5 – 7.0", "7.5 – 8.0", "8.5+"] as const;
export const CEFR_SUMMARIES = [
  "Вы в самом начале пути. Начните с самых частых слов: прогресс будет заметен сразу.",
  "Базовые повседневные слова уже есть. Закрепите частые выражения, и тексты на знакомые темы пойдут легко.",
  "Базовый порог пройден, вы входите в ядро словаря IELTS. Регулярная практика быстро даст результат.",
  "Хороший запас слов выше среднего. Академическая лексика и синонимы помогут выйти на высокий балл.",
  "Отличный продвинутый словарь. Отточите академические слова C1–C2, чтобы выйти на лучший результат.",
  "Словарный запас на уровне свободного владения: сложные академические тексты и точные выражения вам по силам.",
] as const;

export const WORDS_PER_LEVEL = 3;
export const PLACEMENT_TOTAL = CEFR_CODES.length * WORDS_PER_LEVEL;

export type PlacementAnswer = "know" | "fuzzy" | "unknown";

export interface PlacementItem {
  cefr: number;
  answer: PlacementAnswer;
}

export interface LevelScore {
  level: number;
  code: (typeof CEFR_CODES)[number];
  name: (typeof CEFR_NAMES)[number];
  mastery: number;
  count: number;
  know: number;
  fuzzy: number;
  unknown: number;
}

export interface PlacementResult {
  estimatedVocab: number;
  cefrLevel: number;
  cefrCode: (typeof CEFR_CODES)[number];
  cefrName: (typeof CEFR_NAMES)[number];
  ieltsBand: (typeof CEFR_IELTS)[number];
  summary: (typeof CEFR_SUMMARIES)[number];
  startLevel: number;
  startCode: (typeof CEFR_CODES)[number];
  startName: (typeof CEFR_NAMES)[number];
  overallMastery: number;
  levels: LevelScore[];
}

const ANSWER_WEIGHT: Record<PlacementAnswer, number> = {
  know: 1.0,
  fuzzy: 0.45,
  unknown: 0,
};

/** Relative vocabulary weight per CEFR band (A1..C2), summing to 1.0. */
const BAND_WEIGHTS = [0.1, 0.13, 0.18, 0.24, 0.21, 0.14] as const;

/** Mastery threshold required to consider a CEFR band already solid. */
const MASTERY_THRESHOLD = 0.7;

const CLEAN_HEADWORD = /^[A-Za-z]{3,14}$/;

const isCleanHeadword = (word: string) => CLEAN_HEADWORD.test(word.trim());
const isIllustrated = (w: WordRef) => (w.media & MEDIA.img) !== 0;

function pickBandWords(pool: WordRef[], count: number, seed: number): WordRef[] {
  if (pool.length <= count) return shuffle(pool, seed);

  const tier1: WordRef[] = [];
  const tier2: WordRef[] = [];
  const tier3: WordRef[] = [];
  const tier4: WordRef[] = [];

  for (const w of pool) {
    const clean = isCleanHeadword(w.word);
    const ill = isIllustrated(w);
    if (ill && clean && w.ipa.trim() && w.ru.trim()) tier1.push(w);
    else if (ill && clean) tier2.push(w);
    else if (clean) tier3.push(w);
    else tier4.push(w);
  }

  const orderedCandidates = [
    ...shuffle(tier1, seed + 17),
    ...shuffle(tier2, seed + 37),
    ...shuffle(tier3, seed + 73),
    ...shuffle(tier4, seed + 131),
  ];

  // Prefer distinct topics inside each band for broader diagnostic coverage.
  const picked: WordRef[] = [];
  const pickedIds = new Set<string>();
  const usedTopics = new Set<number>();

  for (const w of orderedCandidates) {
    if (picked.length >= count) break;
    if (pickedIds.has(w.id) || usedTopics.has(w.topic)) continue;
    picked.push(w);
    pickedIds.add(w.id);
    usedTopics.add(w.topic);
  }

  if (picked.length < count) {
    for (const w of orderedCandidates) {
      if (picked.length >= count) break;
      if (pickedIds.has(w.id)) continue;
      picked.push(w);
      pickedIds.add(w.id);
    }
  }

  return shuffle(picked, seed + 257);
}

/**
 * Deterministically pick 18 representative words across all 6 CEFR levels (3 per level),
 * preferring illustrated clean single headwords and ordered smoothly from A1 -> C2.
 */
export function pickPlacementWords(atlas: Atlas, seed = 202604): WordRef[] {
  const byLevel: WordRef[][] = Array.from({ length: CEFR_CODES.length }, () => []);
  for (const w of atlas.words) {
    if (w.cefr >= 0 && w.cefr < CEFR_CODES.length) {
      byLevel[w.cefr].push(w);
    }
  }

  const out: WordRef[] = [];
  for (let level = 0; level < CEFR_CODES.length; level++) {
    const bandSeed = seed + (level + 1) * 7919;
    out.push(...pickBandWords(byLevel[level], WORDS_PER_LEVEL, bandSeed));
  }
  return out;
}

const clampLevel = (n: number) => Math.max(0, Math.min(CEFR_CODES.length - 1, n));

/**
 * Score a completed placement test:
 * - Per-level mastery (know=1.0, fuzzy=0.45, unknown=0)
 * - Calibrated estimated vocabulary count scaled cleanly across CEFR bands
 * - Recommended startLevel: first CEFR band whose mastery drops below 70% (clamped 0..5)
 */
export function scorePlacement(items: PlacementItem[], totalWords: number): PlacementResult {
  const buckets = Array.from({ length: CEFR_CODES.length }, () => ({
    sum: 0,
    count: 0,
    know: 0,
    fuzzy: 0,
    unknown: 0,
  }));

  for (const item of items) {
    const lv = clampLevel(Math.round(item.cefr));
    const b = buckets[lv];
    const w = ANSWER_WEIGHT[item.answer] ?? 0;
    b.sum += w;
    b.count += 1;
    if (item.answer === "know") b.know += 1;
    else if (item.answer === "fuzzy") b.fuzzy += 1;
    else b.unknown += 1;
  }

  const levels: LevelScore[] = buckets.map((b, level) => ({
    level,
    code: CEFR_CODES[level],
    name: CEFR_NAMES[level],
    mastery: b.count > 0 ? b.sum / b.count : 0,
    count: b.count,
    know: b.know,
    fuzzy: b.fuzzy,
    unknown: b.unknown,
  }));

  let weightedMastery = 0;
  let masterySum = 0;
  for (let i = 0; i < levels.length; i++) {
    weightedMastery += levels[i].mastery * BAND_WEIGHTS[i];
    masterySum += levels[i].mastery;
  }
  const overallMastery = masterySum / levels.length;

  // Calibrate ceiling up to totalWords (or ~8500 for default/large corpora) with sensible floor.
  const ceiling = totalWords > 0 ? Math.min(8500, Math.max(600, Math.round(totalWords))) : 8500;
  const floor = Math.min(300, Math.max(50, Math.round(ceiling * 0.04)));
  const rawVocab = floor + weightedMastery * (ceiling - floor);
  const roundedVocab =
    weightedMastery <= 0
      ? floor
      : weightedMastery >= 1
        ? ceiling
        : Math.max(floor, Math.min(ceiling, Math.round(rawVocab / 50) * 50));

  // Recommended startLevel: first CEFR band where mastery drops below 70%, clamped 0..5.
  const firstWeak = levels.findIndex((l) => l.mastery < MASTERY_THRESHOLD);
  const startLevel = firstWeak === -1 ? CEFR_CODES.length - 1 : clampLevel(firstWeak);

  // Estimated current CEFR level: resilient to an isolated slip while cleanly matching A1..C2.
  const cefrLevel = clampLevel(Math.floor(masterySum - 0.25));

  return {
    estimatedVocab: roundedVocab,
    cefrLevel,
    cefrCode: CEFR_CODES[cefrLevel],
    cefrName: CEFR_NAMES[cefrLevel],
    ieltsBand: CEFR_IELTS[cefrLevel],
    summary: CEFR_SUMMARIES[cefrLevel],
    startLevel,
    startCode: CEFR_CODES[startLevel],
    startName: CEFR_NAMES[startLevel],
    overallMastery,
    levels,
  };
}
