import { ArrowLeft, Check, Eye, RotateCcw, Share2, Sparkles, X } from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { useAtlas } from "../atlas/context";
import { play } from "../lib/audio";
import {
  CEFR_CODES,
  CEFR_NAMES,
  pickPlacementWords,
  scorePlacement,
  type PlacementAnswer,
  type PlacementResult,
} from "../lib/placement";
import { cue } from "../lib/sound";
import { store, useStore } from "../store/store";
import { Speak } from "./Speak";
import { toast } from "./Toast";
import { sharePlacementCard } from "./sharePlacement";
import "../styles/placement.css";

export interface PlacementModalProps {
  open: boolean;
  onClose: () => void;
  onApplied?: (result: PlacementResult) => void;
}

export function PlacementModal({ open, onClose, onApplied }: PlacementModalProps) {
  const atlas = useAtlas();
  const accent = useStore((s) => s.settings.accent);
  const sfx = useStore((s) => s.settings.sfx);

  const [seed, setSeed] = useState(() => Date.now());
  const [index, setIndex] = useState(0);
  const [answers, setAnswers] = useState<PlacementAnswer[]>([]);
  const [peeking, setPeeking] = useState(false);
  const [sharing, setSharing] = useState(false);
  const dialogRef = useRef<HTMLDivElement>(null);

  const words = useMemo(() => pickPlacementWords(atlas, seed), [atlas, seed]);
  const total = words.length;
  const done = total > 0 && index >= total;
  const current = !done ? words[index] : undefined;

  const result = useMemo<PlacementResult | null>(() => {
    if (!done) return null;
    return scorePlacement(
      words.map((w, i) => ({ cefr: w.cefr, answer: answers[i] ?? "unknown" })),
      atlas.count,
    );
  }, [done, words, answers, atlas.count]);

  const currentAudioUrl = useMemo(() => {
    if (!current) return null;
    const alt = accent === "uk" ? "us" : "uk";
    return atlas.audio(current, accent) ?? atlas.audio(current, alt);
  }, [atlas, current, accent]);

  // Reset test cleanly each time modal opens.
  useEffect(() => {
    if (!open) return;
    setSeed(Date.now());
    setIndex(0);
    setAnswers([]);
    setPeeking(false);
    setSharing(false);
  }, [open]);

  // Lock background scroll & restore focus cleanly.
  useEffect(() => {
    if (!open) return;
    const prev = document.activeElement as HTMLElement | null;
    const wasLocked = document.documentElement.classList.contains("is-locked");
    if (!wasLocked) document.documentElement.classList.add("is-locked");
    requestAnimationFrame(() => dialogRef.current?.focus({ preventScroll: true }));
    return () => {
      if (!wasLocked) document.documentElement.classList.remove("is-locked");
      prev?.focus?.({ preventScroll: true });
    };
  }, [open]);

  const answer = useCallback(
    (choice: PlacementAnswer) => {
      if (!current) return;
      const nextIndex = index + 1;
      setAnswers((prev) => {
        const next = prev.slice(0, index);
        next[index] = choice;
        return next;
      });
      setPeeking(false);
      setIndex(nextIndex);
      if (sfx) void cue(nextIndex >= total ? "complete" : "tap");
      // Return focus to dialog so keyboard shortcuts (Space/1/2/3) stay effortless.
      requestAnimationFrame(() => dialogRef.current?.focus({ preventScroll: true }));
    },
    [current, index, total, sfx],
  );

  const stepBack = useCallback(() => {
    if (index <= 0 || done) return;
    setIndex((i) => Math.max(0, i - 1));
    setPeeking(false);
    if (sfx) void cue("tap");
  }, [index, done, sfx]);

  const togglePeek = useCallback(() => {
    if (!current) return;
    setPeeking((p) => {
      if (!p && sfx) void cue("flip");
      return !p;
    });
  }, [current, sfx]);

  const restart = useCallback(() => {
    setSeed(Date.now() + Math.floor(Math.random() * 10_000));
    setIndex(0);
    setAnswers([]);
    setPeeking(false);
    if (sfx) void cue("start");
    requestAnimationFrame(() => dialogRef.current?.focus({ preventScroll: true }));
  }, [sfx]);

  const applyLevel = useCallback(() => {
    if (!result) return;
    store.settings({ startLevel: result.startLevel, onboarded: true });
    toast(`Стартовый уровень: ${result.startCode} (${result.startName})`, "ok");
    if (sfx) void cue("correct");
    onApplied?.(result);
    onClose();
  }, [result, sfx, onApplied, onClose]);

  const handleShare = useCallback(async () => {
    if (!result || sharing) return;
    setSharing(true);
    try {
      await sharePlacementCard(result);
    } finally {
      setSharing(false);
    }
  }, [result, sharing]);

  // Keyboard shortcuts & dialog focus trap
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        onClose();
        return;
      }
      if (e.key === "Tab" && dialogRef.current) {
        const focusables = dialogRef.current.querySelectorAll<HTMLElement>(
          'button:not(:disabled),[href],input,select,textarea,[tabindex]:not([tabindex="-1"])',
        );
        if (focusables.length) {
          const first = focusables[0];
          const last = focusables[focusables.length - 1];
          if (e.shiftKey && document.activeElement === first) {
            e.preventDefault();
            last.focus();
          } else if (!e.shiftKey && document.activeElement === last) {
            e.preventDefault();
            first.focus();
          }
        }
        return;
      }

      if (e.metaKey || e.ctrlKey || e.altKey) return;
      const target = e.target as HTMLElement | null;
      if (target && (target.tagName === "INPUT" || target.tagName === "TEXTAREA")) return;

      if (!done && current) {
        if (e.key === "1") {
          e.preventDefault();
          answer("know");
        } else if (e.key === "2") {
          e.preventDefault();
          answer("fuzzy");
        } else if (e.key === "3") {
          e.preventDefault();
          answer("unknown");
        } else if (e.key.toLowerCase() === "r") {
          e.preventDefault();
          void play(currentAudioUrl, current.word, accent);
        } else if (e.key.toLowerCase() === "h" || (e.code === "Space" && target?.tagName !== "BUTTON")) {
          e.preventDefault();
          togglePeek();
        } else if (e.key === "Backspace" && index > 0) {
          e.preventDefault();
          stepBack();
        }
      }
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [open, onClose, done, current, currentAudioUrl, accent, answer, togglePeek, stepBack, index]);

  if (!open) return null;

  const progressPct = total > 0 ? Math.min(100, ((done ? total : index + 1) / total) * 100) : 0;
  const currentCode = current ? (CEFR_CODES[current.cefr] ?? "B1") : "B1";
  const currentName = current ? (CEFR_NAMES[current.cefr] ?? "") : "";

  const modal = (
    <div className="placement-root" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div
        ref={dialogRef}
        className="placement-dialog"
        role="dialog"
        aria-modal="true"
        aria-label="Тест уровня за 2 минуты"
        tabIndex={-1}
      >
        <span className="placement-grip" aria-hidden="true" />

        <header className="placement-top">
          <div className="placement-top-meta">
            <span className="eyebrow">{done ? "Тест пройден" : "Тест уровня за 2 минуты"}</span>
            {!done && total > 0 && (
              <span className="placement-step" aria-live="polite">
                Слово {index + 1} из {total}
              </span>
            )}
          </div>
          <div className="placement-top-actions">
            {!done && index > 0 && (
              <button type="button" className="placement-back" onClick={stepBack} aria-label="К предыдущему слову">
                <ArrowLeft size={14} /> Назад
              </button>
            )}
            <button type="button" className="icon-btn" onClick={onClose} aria-label="Закрыть тест уровня">
              <X size={19} />
            </button>
          </div>
        </header>

        <div className="placement-progress" aria-hidden="true">
          <div className="placement-progress-fill" style={{ width: `${progressPct}%` }} />
        </div>

        {!done && current ? (
          <>
            <section className="placement-stage" key={current.id}>
              <span className={`chip chip-level lv-${currentCode}`}>
                {currentCode} · {currentName}
              </span>

              <h2 className="placement-word" lang="en">
                {current.word}
              </h2>

              <div className="placement-phonetic">
                {current.ipa && <span className="ipa placement-ipa">{current.ipa}</span>}
                <Speak
                  url={currentAudioUrl}
                  text={current.word}
                  accent={accent}
                  label="Произношение"
                  size="sm"
                  kbd="R"
                />
              </div>

              <div className="placement-peek-wrap">
                {peeking ? (
                  <div className="placement-hint" role="status">
                    <strong>{current.ru}</strong>
                    <small>Отвечайте честно: по тому, что вы знали до подсказки</small>
                  </div>
                ) : (
                  <button type="button" className="placement-peek-btn" onClick={togglePeek}>
                    <Eye size={14} />
                    <span>Не уверены? Подсмотреть перевод</span>
                    <kbd>Space</kbd>
                  </button>
                )}
              </div>
            </section>

            <div className="placement-choices" role="group" aria-label="Насколько хорошо вы знаете это слово">
              <button type="button" className="placement-choice is-know" onClick={() => answer("know")}>
                <span className="placement-choice-kbd" aria-hidden="true">
                  1
                </span>
                <b>Знаю</b>
                <small>Сразу понимаю значение</small>
              </button>
              <button type="button" className="placement-choice is-fuzzy" onClick={() => answer("fuzzy")}>
                <span className="placement-choice-kbd" aria-hidden="true">
                  2
                </span>
                <b>Смутно помню</b>
                <small>Где-то встречалось</small>
              </button>
              <button type="button" className="placement-choice is-unknown" onClick={() => answer("unknown")}>
                <span className="placement-choice-kbd" aria-hidden="true">
                  3
                </span>
                <b>Не знаю</b>
                <small>Вижу впервые</small>
              </button>
            </div>

            <p className="placement-foot-tip">Клавиши 1 / 2 / 3 — ответ · R — произношение · закрыть можно в любой момент</p>
          </>
        ) : result ? (
          <div className="placement-result">
            <section className="placement-hero" aria-label="Оценка словарного запаса">
              <p className="placement-hero-eyebrow">Примерный словарный запас</p>
              <p className="placement-hero-count">
                ~{result.estimatedVocab.toLocaleString("ru-RU")}
                <small>слов</small>
              </p>
              <div className="placement-hero-badges">
                <span className="placement-badge placement-badge-gold">
                  <Sparkles size={13} /> CEFR {result.cefrCode} · {result.cefrName}
                </span>
                <span className="placement-badge placement-badge-glass">
                  IELTS ≈ {result.ieltsBand}
                </span>
              </div>
              <p className="placement-hero-summary">{result.summary}</p>
            </section>

            <section className="placement-bars" aria-label="Освоение уровней CEFR">
              <div className="placement-bars-head">
                <h4>Освоение уровней CEFR</h4>
                <span>Советуем начать с {result.startCode} ({result.startName})</span>
              </div>
              <ol className="placement-bar-list">
                {result.levels.map((lv) => {
                  const pct = Math.round(lv.mastery * 100);
                  const isStart = lv.level === result.startLevel;
                  return (
                    <li key={lv.code} className="placement-bar-row">
                      <span className="placement-bar-label">
                        <span className="placement-bar-code">{lv.code}</span>
                        <span className="placement-bar-name">{lv.name}</span>
                        {isStart && <span className="placement-bar-flag">старт</span>}
                      </span>
                      <span className="placement-bar-track" aria-hidden="true">
                        <span
                          className={`placement-bar-fill lv-${lv.code}`}
                          style={{ width: `${pct}%` }}
                        />
                      </span>
                      <span className="placement-bar-pct">{pct}%</span>
                    </li>
                  );
                })}
              </ol>
            </section>

            <div className="placement-result-actions">
              <button type="button" className="btn btn-primary btn-xl" onClick={applyLevel}>
                <Check size={19} /> Начать с уровня {result.startCode}
              </button>
              <div className="placement-result-secondary">
                <button
                  type="button"
                  className="btn btn-ghost"
                  onClick={handleShare}
                  disabled={sharing}
                >
                  <Share2 size={17} /> {sharing ? "Создаём..." : "Карточка с результатом"}
                </button>
                <button type="button" className="btn btn-ghost" onClick={restart}>
                  <RotateCcw size={16} /> Пройти ещё раз
                </button>
              </div>
            </div>
          </div>
        ) : null}
      </div>
    </div>
  );

  return createPortal(modal, document.body);
}
