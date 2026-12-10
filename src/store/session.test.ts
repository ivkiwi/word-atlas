import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { after, test } from "node:test";
import type { Atlas, IndexRow, WordRef } from "../atlas/types";
import { answer, advance, applySpellSetting, buildSession, distractors, dueIds, nextNew, sanitizeSession, todayPlan } from "./session";
import { Rating, type CardState, type Grade } from "./srs";
import { defaultSettings, emptyProgress, REVLOG_MAX, store, type ActiveSession, type Progress, type Step, type QuizKind } from "./store";

const originalWindow = globalThis.window;
Object.defineProperty(globalThis, "window", { configurable: true, value: { setTimeout: () => 0, clearTimeout: () => {} } });
after(() => Object.defineProperty(globalThis, "window", { configurable: true, value: originalWindow }));

function atlasOf(meanings: string[]) {
  const words: WordRef[] = meanings.map((ru, order) => ({ id: `w${order}`, word: `word${order}`, ru, ipa: "", cefr: 0, topic: 0, media: 0, order }));
  return { words, byId: new Map(words.map((w) => [w.id, w])) } as Atlas;
}

const overlaps = [
  ["сущ. общежитие; общая спальня", "сущ. общая спальня"],
  ["нареч. скоро; вскоре", "нареч. быстро, вскоре"],
  ["межд. эй; привет", "межд. привет"],
  ["прил. иной; другой", "мест. другой, ещё один"],
  ["прил. удивительный; потрясающий", "прил. фантастический; потрясающий"],
  ["сущ. свет; гл. зажигать", "гл. ЗАЖИГАТЬ!"],
];
for (const [left, right] of overlaps) {
  test(`distractors exclude all shared meaning segments: ${left}`, () => {
    for (const pair of [[left, right], [right, left]]) {
      const atlas = atlasOf([...pair, "сущ. стол", "гл. бежать", "прил. высокий"]);
      for (const kind of ["meaning", "picture", "listen"] as const) {
        for (let seed = 1; seed <= 20; seed++) {
          const options = distractors(atlas, atlas.words[0], kind, seed);
          assert.ok(!options.includes("w1"), `${kind}: ${options}`);
          assert.equal(options.length, 4);
          assert.ok(options.includes("w0"));
        }
      }
    }
  });
}

test("meaning distractors do not repeat each other's secondary meanings", () => {
  const atlas = atlasOf(["сущ. окно", "нареч. скоро; вскоре", "нареч. быстро; вскоре", "сущ. стол", "гл. бежать"]);
  for (let seed = 0; seed < 30; seed++) {
    const options = distractors(atlas, atlas.words[0], "meaning", seed);
    assert.ok(!(options.includes("w1") && options.includes("w2")));
    assert.equal(options.length, 4);
  }
});

for (const [targetId, otherId, shared] of [["too", "also", "тоже"], ["see", "understand", "понимать"]]) {
  test(`distractors use secondary senses from the real index: ${targetId}/${otherId}`, () => {
    const index = JSON.parse(readFileSync(new URL("../../public/atlas/index.json", import.meta.url), "utf8")) as { words: IndexRow[] };
    const words: WordRef[] = [targetId, otherId, "library", "table", "tall"].map((id, order) => {
      const row = index.words.find((r) => r[0] === id);
      assert.ok(row, id);
      return { id: row[0], word: row[1], ru: row[2], ipa: row[3], cefr: row[4], topic: row[5], media: row[6], search: row[7], order };
    });
    const atlas = { words, byId: new Map(words.map((w) => [w.id, w])) } as Atlas;
    assert.ok(!words[0].ru.includes(shared));
    assert.ok(words[0].search?.includes(shared));
    assert.ok(words[1].ru.includes(shared));
    for (let seed = 0; seed < 20; seed++) {
      const options = distractors(atlas, words[0], "meaning", seed);
      assert.ok(!options.includes(otherId), `${targetId}: ${options}`);
      assert.equal(options.length, 4);
      assert.ok(options.includes(targetId));
    }
  });
}

function sessionFixture() {
  const atlas = atlasOf(["сущ. окно", "сущ. стол", "гл. бежать", "прил. высокий"]);
  const step: Step & { kind: QuizKind } = { id: "w0", kind: "meaning", options: ["w0", "w1", "w2", "w3"] };
  store.progress(() => ({ ...emptyProgress("test"), session: { id: "test", started: Date.now(), steps: [step, { id: "w1", kind: "meaning" }], index: 0, graded: {}, newIds: ["w0"], reviewIds: [] } }));
  return { atlas, step };
}

test("answer ignores a second submit while feedback is pending", () => {
  const { atlas, step } = sessionFixture();
  answer(atlas, step, false, Rating.Again, "w1");
  const first = store.get().progress;
  answer(atlas, step, true, Rating.Good, "w0");
  assert.strictEqual(store.get().progress, first);
  answer(atlas, step, false, Rating.Again, "w2");
  assert.strictEqual(store.get().progress, first);
  assert.equal(first.session!.steps.filter((s) => "retry" in s && s.retry).length, 1);
});

test("answer ignores a step from an earlier index or a replaced session", () => {
  const { atlas, step } = sessionFixture();
  advance(1);
  const current = store.get().progress;
  answer(atlas, step, false, Rating.Again, "w1");
  assert.strictEqual(store.get().progress, current);
  sessionFixture();
  const replacement = store.get().progress;
  answer(atlas, step, false, Rating.Again, "w1");
  assert.strictEqual(store.get().progress, replacement);
});

test("a retry accepts feedback without regrading the original answer", () => {
  const { atlas, step } = sessionFixture();
  answer(atlas, step, false, Rating.Again, "w1");
  const first = store.get().progress;
  advance(1);
  advance(1);
  const retry = store.get().progress.session!.steps[2] as Step & { kind: QuizKind };
  answer(atlas, retry, true, Rating.Good, "w0");
  assert.deepEqual(store.get().progress.cards, first.cards);
  assert.deepEqual(store.get().progress.session!.graded, first.session!.graded);
  assert.deepEqual(store.get().progress.session!.pending, { correct: true, value: "w0" });
});

let n = 0;
const w = (word: string, ru: string, media = 0): WordRef => ({
  id: `w${++n}`,
  word,
  ru,
  ipa: "",
  cefr: 2,
  topic: 0,
  media,
  order: n,
});

const atlasFrom = (words: WordRef[]) =>
  ({
    words,
    byId: new Map(words.map((x) => [x.id, x])),
  }) as unknown as Atlas;

const dueCard = (due: number): CardState => ({
  due,
  s: 5,
  d: 5,
  el: 1,
  sd: 1,
  ls: 0,
  reps: 2,
  lapses: 0,
  st: 2,
  last: due - 1000,
  seen: due - 2000,
});

test("buildSession with newOnly skips due reviews and schedules only fresh words", () => {
  const reviewed = w("apple", "n. 苹果");
  const fresh1 = w("banana", "n. 香蕉");
  const fresh2 = w("cherry", "n. 樱桃");
  const fresh3 = w("grape", "n. 葡萄");
  const atlas = atlasFrom([reviewed, fresh1, fresh2, fresh3]);
  const p: Progress = {
    ...emptyProgress("test"),
    cards: { [reviewed.id]: dueCard(Date.now() - 60_000) },
  };
  const s = { ...defaultSettings, dailyNew: 2 };

  const normal = buildSession(atlas, p, s);
  assert.deepEqual(normal.reviewIds, [reviewed.id]);
  assert.deepEqual(normal.newIds, [fresh1.id, fresh2.id]);

  const newOnly = buildSession(atlas, p, s, { newOnly: true });
  assert.deepEqual(newOnly.reviewIds, []);
  assert.deepEqual(newOnly.newIds, [fresh1.id, fresh2.id]);
  assert.ok(newOnly.steps.every((step) => step.id !== reviewed.id));
});

test("todayPlan respects explicit now timestamp for newly due cards", () => {
  const word = w("orbit", "n. 轨道");
  const atlas = atlasFrom([word]);
  const t0 = 1_700_000_000_000;
  const p: Progress = {
    ...emptyProgress("test"),
    cards: { [word.id]: dueCard(t0 + 30_000) },
  };
  assert.deepEqual(todayPlan(atlas, p, defaultSettings, t0).due, []);
  assert.deepEqual(todayPlan(atlas, p, defaultSettings, t0 + 60_000).due, [word.id]);
});

test("applySpellSetting rewrites remaining spell steps, preserves retry, and keeps non-spell steps", () => {
  const a = w("amber", "n. 琥珀", 1);
  const b = w("beacon", "n. 灯塔");
  const c = w("cedar", "n. 雪松");
  const d = w("delta", "n. 三角洲");
  const atlas = atlasFrom([a, b, c, d]);
  const sess: ActiveSession = {
    id: "s1",
    started: 1000,
    index: 1,
    graded: {},
    newIds: [],
    reviewIds: [a.id, b.id, c.id],
    steps: [
      { id: a.id, kind: "spell" }, // already completed (i < index): untouched
      { id: b.id, kind: "spell" }, // active un-answered: rewritten
      { id: c.id, kind: "spell", retry: true }, // future retry: rewritten with retry preserved
      { id: d.id, kind: "meaning", options: [d.id, a.id, b.id, c.id] },
    ],
  };
  const p: Progress = { ...emptyProgress("test"), session: sess };
  const next = applySpellSetting(atlas, p, { ...defaultSettings, spell: false });
  assert.ok(next.session);
  assert.equal(next.session.steps[0].kind, "spell", "past step before index stays untouched");
  assert.notEqual(next.session.steps[1].kind, "spell");
  assert.notEqual(next.session.steps[1].kind, "intro");
  if (next.session.steps[1].kind !== "intro") {
    assert.ok(next.session.steps[1].options?.includes(b.id));
    assert.equal(next.session.steps[1].retry, undefined);
  }
  assert.notEqual(next.session.steps[2].kind, "spell");
  if (next.session.steps[2].kind !== "intro") {
    assert.equal(next.session.steps[2].retry, true, "retry flag must be preserved");
    assert.ok(next.session.steps[2].options?.includes(c.id));
  }
  assert.deepEqual(next.session.steps[3], sess.steps[3]);
});

test("applySpellSetting skips active pending spell step and handles missing word IDs gracefully", () => {
  const a = w("echo", "n. 回声");
  const b = w("fjord", "n. 峡湾");
  const c = w("glacier", "n. 冰川");
  const atlas = atlasFrom([a, b, c]);
  const sess: ActiveSession = {
    id: "s2",
    started: 2000,
    index: 0,
    graded: {},
    newIds: [],
    reviewIds: [a.id, "missing-id", b.id],
    pending: { correct: false, value: "eko" },
    steps: [
      { id: a.id, kind: "spell" }, // active & pending -> must stay spell
      { id: "missing-id", kind: "spell" }, // missing from atlas -> must not throw
      { id: b.id, kind: "spell", retry: true }, // future valid -> rewritten
    ],
  };
  const p: Progress = { ...emptyProgress("test"), session: sess };
  const next = applySpellSetting(atlas, p, { ...defaultSettings, spell: false });
  assert.ok(next.session);
  assert.equal(next.session.steps[0].kind, "spell", "active pending step must not be rewritten");
  assert.equal(next.session.steps[1].id, "missing-id", "missing word step is skipped gracefully");
  assert.notEqual(next.session.steps[2].kind, "spell", "future spell step after pending is rewritten");
  if (next.session.steps[2].kind !== "intro") {
    assert.equal(next.session.steps[2].retry, true);
  }

  // No-op when spell is true or session is finished
  assert.equal(applySpellSetting(atlas, p, { ...defaultSettings, spell: true }), p);
  const finished: Progress = { ...p, session: { ...sess, finished: 3000 } };
  assert.equal(applySpellSetting(atlas, finished, { ...defaultSettings, spell: false }), finished);
});

test("sanitizeSession drops removed word IDs, adjusts index/pending, and returns null when empty", () => {
  const a = w("harbor", "n. 港口");
  const b = w("island", "n. 岛屿");
  const c = w("jungle", "n. 丛林");
  const d = w("kelp", "n. 海带");
  const atlas = atlasFrom([a, b, c, d]);

  // Deleted step before index shifts index down and keeps pending
  const shifted = sanitizeSession(atlas, {
    id: "s3",
    started: 100,
    index: 2,
    graded: {},
    newIds: ["gone", b.id],
    reviewIds: [a.id],
    pending: { correct: true, value: b.id },
    steps: [
      { id: "gone", kind: "intro" },
      { id: a.id, kind: "intro" },
      { id: b.id, kind: "meaning", options: [b.id, "gone", a.id, c.id] },
    ],
  });
  assert.ok(shifted);
  assert.equal(shifted.steps.length, 2);
  assert.equal(shifted.index, 1);
  assert.deepEqual(shifted.pending, { correct: true, value: b.id });
  assert.deepEqual(shifted.newIds, [b.id]);
  if (shifted.steps[1].kind !== "intro") {
    assert.ok(!shifted.steps[1].options?.includes("gone"), "invalid option IDs are refreshed");
    assert.ok(shifted.steps[1].options?.includes(b.id));
  }

  // Deleted active step clears pending and advances to next valid step
  const activeDropped = sanitizeSession(atlas, {
    id: "s4",
    started: 100,
    index: 1,
    graded: {},
    newIds: [],
    reviewIds: [a.id, "gone", b.id],
    pending: { correct: false, value: "x" },
    steps: [
      { id: a.id, kind: "intro" },
      { id: "gone", kind: "spell" },
      { id: b.id, kind: "intro" },
    ],
  });
  assert.ok(activeDropped);
  assert.equal(activeDropped.index, 1);
  assert.equal(activeDropped.steps[1].id, b.id);
  assert.equal(activeDropped.pending, undefined);

  // All steps missing -> null
  const empty = sanitizeSession(atlas, {
    id: "s5",
    started: 100,
    index: 0,
    graded: {},
    newIds: [],
    reviewIds: ["gone"],
    steps: [{ id: "gone", kind: "intro" }],
  });
  assert.equal(empty, null);
});

test("manually marked known words are skipped by nextNew and dueIds, while FSRS mastered cards stay due", () => {
  const knownNew = w("lantern", "n. 灯笼");
  const fresh = w("meadow", "n. 草地");
  const knownDue = w("nebula", "n. 星云");
  const masteredDue = w("orchard", "n. 果园");
  const atlas = atlasFrom([knownNew, fresh, knownDue, masteredDue]);
  const now = 1_700_000_000_000;

  const p: Progress = {
    ...emptyProgress("test"),
    known: [knownNew.id, knownDue.id],
    cards: {
      [knownDue.id]: dueCard(now - 60_000),
      // FSRS auto-graduated / mastered card (s >= 21, st === 2) that is due again: MUST remain due!
      [masteredDue.id]: { ...dueCard(now - 30_000), s: 35, st: 2 },
    },
  };

  assert.deepEqual(nextNew(atlas, p, defaultSettings, 5), [fresh.id], "nextNew excludes manually known words");
  assert.deepEqual(dueIds(p, now), [masteredDue.id], "dueIds excludes manually known words but keeps FSRS mastered cards");

  const plan = todayPlan(atlas, p, defaultSettings, now);
  assert.deepEqual(plan.fresh, [fresh.id]);
  assert.deepEqual(plan.due, [masteredDue.id]);
});

test("answer records first-attempt grades into revlog, skips retries, and caps at 5000", () => {
  const a = w("prism", "n. 棱镜");
  const b = w("quartz", "n. 石英");
  const c = w("ripple", "n. 涟漪");
  const d = w("summit", "n. 顶峰");
  const atlas = atlasFrom([a, b, c, d]);

  const step1 = { id: a.id, kind: "meaning" as const, options: [a.id, b.id, c.id, d.id] };
  const step2 = { id: b.id, kind: "meaning" as const, options: [b.id, a.id, c.id, d.id] };
  const retryStep = { id: b.id, kind: "listen" as const, retry: true, options: [b.id, a.id, c.id, d.id] };

  store.progress(() => ({
    ...emptyProgress("test-revlog"),
    session: {
      id: "s-rev",
      started: 1000,
      index: 0,
      graded: {},
      newIds: [a.id, b.id],
      reviewIds: [],
      steps: [step1, step2, retryStep],
    },
  }));

  // answer() only accepts the current step, so move on between answers.
  const before = Date.now();
  answer(atlas, step1, true, Rating.Good, a.id);
  advance(1);
  answer(atlas, step2, false, Rating.Again, c.id);
  advance(1);
  // Retry for b must NOT append a second revlog entry
  const current = store.get().progress.session!;
  assert.equal(current.steps[current.index], retryStep);
  answer(atlas, retryStep, true, Rating.Good, b.id);
  const after = Date.now();

  const log = store.get().progress.revlog ?? [];
  assert.equal(log.length, 2, "only first attempts are recorded in revlog");
  assert.equal(log[0].id, a.id);
  assert.equal(log[0].g, Rating.Good);
  assert.ok(log[0].at >= before && log[0].at <= after);
  assert.equal(log[1].id, b.id);
  assert.equal(log[1].g, Rating.Again);

  // Cap at REVLOG_MAX (5000)
  const fullLog = Array.from({ length: REVLOG_MAX }, (_, i) => ({ id: `old${i}`, g: Rating.Good as Grade, at: i + 1 }));
  const step3 = { id: c.id, kind: "meaning" as const, options: [c.id, a.id, b.id, d.id] };
  store.progress((p) => ({
    ...p,
    revlog: fullLog,
    session: {
      id: "s-cap",
      started: 2000,
      index: 0,
      graded: {},
      newIds: [c.id],
      reviewIds: [],
      steps: [step3],
    },
  }));
  answer(atlas, step3, true, Rating.Easy, c.id);
  const capped = store.get().progress.revlog ?? [];
  assert.equal(capped.length, REVLOG_MAX);
  assert.equal(capped[0].id, "old1", "oldest entry evicted when cap exceeded");
  assert.equal(capped[REVLOG_MAX - 1].id, c.id);
  assert.equal(capped[REVLOG_MAX - 1].g, Rating.Easy);
});

