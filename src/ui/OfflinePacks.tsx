import { CheckCircle2, CloudDownload, HardDrive, Trash2, X } from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useAtlas } from "../atlas/context";
import type { Accent, WordRef } from "../atlas/types";
import { plural } from "../lib/text";
import { useStore } from "../store/store";
import { toast } from "./Toast";

const BASE = import.meta.env.BASE_URL.replace(/\/$/, "");
const ATLAS_BASE = (import.meta.env.VITE_ATLAS_BASE_URL || `${BASE}/atlas`).replace(/\/$/, "");
const CHUNK_SIZE = 100;
const CONCURRENCY = 6;
// Must match the cache names in public/sw.js, which deletes every other "atlas-" cache on update.
const DATA_CACHE = "atlas-ru-v3-shell";
const MEDIA_CACHE = "atlas-ru-v3-media";
const PACKS_KEY = "word-atlas:offline-packs";

/** Average entry chunk (~90 KB) and word pronunciation MP3 (~14 KB) for size estimation. */
const EST_CHUNK_KB = 90;
const EST_AUDIO_KB = 14;

interface CachedPackInfo {
  accent: Accent;
  at: number;
  cached: number;
  total: number;
}

interface ActiveDownload {
  level: string;
  done: number;
  total: number;
}

interface StorageInfo {
  usage: number;
  quota: number;
}

interface LevelGroup {
  level: string;
  index: number;
  words: WordRef[];
  chunks: number[];
  audioCount: number;
  approxMb: number;
}

function readPacks(): Record<string, CachedPackInfo> {
  try {
    const raw = localStorage.getItem(PACKS_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return {};
    return parsed as Record<string, CachedPackInfo>;
  } catch {
    return {};
  }
}

function writePacks(packs: Record<string, CachedPackInfo>) {
  try {
    localStorage.setItem(PACKS_KEY, JSON.stringify(packs));
  } catch {
    /* ignore storage quota errors */
  }
}

function formatSize(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return "0 МБ";
  const gb = 1024 ** 3;
  const mb = 1024 ** 2;
  if (bytes >= gb) return `${(bytes / gb).toFixed(1).replace(".", ",")} ГБ`;
  return `${(bytes / mb).toFixed(1).replace(".", ",")} МБ`;
}

export function OfflinePacks() {
  const atlas = useAtlas();
  const accent = useStore((s) => s.settings.accent);
  const [packs, setPacks] = useState<Record<string, CachedPackInfo>>(() => readPacks());
  const [active, setActive] = useState<ActiveDownload | null>(null);
  const [clearing, setClearing] = useState(false);
  const [storage, setStorage] = useState<StorageInfo | null>(null);
  const abortRef = useRef<AbortController | null>(null);
  const mountedRef = useRef(true);

  const refreshStorage = useCallback(async () => {
    if (typeof navigator === "undefined" || !navigator.storage?.estimate) return;
    try {
      const est = await navigator.storage.estimate();
      if (!mountedRef.current) return;
      if (typeof est.usage === "number" && typeof est.quota === "number") {
        setStorage({ usage: est.usage, quota: est.quota });
      }
    } catch {
      /* ignore estimate failures */
    }
  }, []);

  useEffect(() => {
    mountedRef.current = true;
    void refreshStorage();
    return () => {
      mountedRef.current = false;
      abortRef.current?.abort();
    };
  }, [refreshStorage]);

  const groups = useMemo<LevelGroup[]>(() => {
    const buckets = new Map<number, WordRef[]>();
    for (const w of atlas.words) {
      const list = buckets.get(w.cefr);
      if (list) list.push(w);
      else buckets.set(w.cefr, [w]);
    }
    return atlas.cefr.map((level, index) => {
      const words = buckets.get(index) ?? [];
      const chunkSet = new Set<number>();
      let audioCount = 0;
      for (const w of words) {
        if (atlas.kind === "open") chunkSet.add(Math.floor(w.order / CHUNK_SIZE));
        if (atlas.audio(w, accent)) audioCount += 1;
      }
      const chunks = [...chunkSet].sort((a, b) => a - b);
      const approxKb = chunks.length * EST_CHUNK_KB + audioCount * EST_AUDIO_KB;
      return {
        level,
        index,
        words,
        chunks,
        audioCount,
        approxMb: Math.max(0.1, approxKb / 1024),
      };
    });
  }, [atlas, accent]);

  // A new data revision makes the service worker drop old entry chunks, so a pack saved for it no longer counts.
  const packKey = (level: string) => `${atlas.id}:${atlas.rev ?? ""}:${level}`;

  const cancelDownload = () => {
    abortRef.current?.abort();
  };

  const downloadLevel = async (group: LevelGroup) => {
    if (active || clearing) return;
    const tasks: { url: string; kind: "data" | "media" }[] = [];

    if (atlas.kind === "open") {
      for (const chunk of group.chunks) {
        tasks.push({ url: `${ATLAS_BASE}/entries/${chunk}.json?v=${encodeURIComponent(atlas.rev ?? "")}`, kind: "data" });
      }
    }
    for (const w of group.words) {
      const audioUrl = atlas.audio(w, accent);
      if (audioUrl) tasks.push({ url: audioUrl, kind: "media" });
    }

    if (!tasks.length) {
      toast(`Для ${group.level} пока нечего сохранять офлайн.`, "warn");
      return;
    }

    const controller = new AbortController();
    abortRef.current = controller;
    const { signal } = controller;
    const total = tasks.length;

    setActive({ level: group.level, done: 0, total });

    let dataCache: Cache | null = null;
    let mediaCache: Cache | null = null;
    if ("caches" in window) {
      try {
        [dataCache, mediaCache] = await Promise.all([caches.open(DATA_CACHE), caches.open(MEDIA_CACHE)]);
      } catch {
        dataCache = null;
        mediaCache = null;
      }
    }

    let cursor = 0;
    let done = 0;
    let succeeded = 0;
    let failed = 0;
    let lastUiTick = 0;

    const worker = async () => {
      while (!signal.aborted) {
        const idx = cursor++;
        if (idx >= total) break;
        const task = tasks[idx];
        try {
          const absUrl = new URL(task.url, window.location.href).href;
          const req = new Request(absUrl, { method: "GET" });
          const cache = task.kind === "data" ? dataCache : mediaCache;
          const hit = cache ? await cache.match(req).catch(() => undefined) : undefined;
          if (hit) {
            succeeded += 1;
          } else {
            const res = await fetch(absUrl, { signal });
            // Count a file only once it is in the cache, so a full disk is not reported as saved.
            if (res.ok && res.status === 200 && cache && (await cache.put(req, res).then(() => true, () => false))) {
              succeeded += 1;
            } else {
              failed += 1;
            }
          }
        } catch (err) {
          if (signal.aborted || (err instanceof DOMException && err.name === "AbortError")) break;
          failed += 1;
        }
        done += 1;
        const now = performance.now();
        if (mountedRef.current && (done === total || done % 4 === 0 || now - lastUiTick >= 70)) {
          lastUiTick = now;
          setActive((cur) => (cur && cur.level === group.level ? { ...cur, done } : cur));
        }
      }
    };

    try {
      await Promise.all(Array.from({ length: Math.min(CONCURRENCY, total) }, () => worker()));
    } finally {
      if (abortRef.current === controller) abortRef.current = null;
    }

    if (!mountedRef.current) return;
    setActive(null);
    await refreshStorage();

    if (signal.aborted) {
      toast(`Загрузка пакета ${group.level} отменена`);
      return;
    }

    if (succeeded === 0) {
      toast(`Не удалось сохранить пакет ${group.level}. Проверьте подключение к сети.`, "warn");
      return;
    }

    const accentLabel = accent === "uk" ? "британское" : "американское";
    if (failed === 0 || succeeded / total >= 0.8) {
      const key = packKey(group.level);
      const next: Record<string, CachedPackInfo> = {
        ...packs,
        [key]: { accent, at: Date.now(), cached: succeeded, total },
      };
      writePacks(next);
      setPacks(next);
      toast(
        failed === 0
          ? `Пакет ${group.level} сохранён (${accentLabel} произношение, файлов: ${succeeded})`
          : `Пакет ${group.level} сохранён (доступно ${succeeded} из ${total})`,
        "ok",
      );
    } else {
      toast(`Пакет ${group.level} загружен не полностью: сохранено ${succeeded} из ${total}`, "warn");
    }
  };

  const clearMediaCache = async () => {
    if (active || clearing) return;
    if (!confirm("Удалить все сохранённые офлайн аудио и иллюстрации? Прогресс и резервные копии не пострадают.")) return;
    setClearing(true);
    try {
      if ("caches" in window) {
        const keys = await caches.keys();
        const mediaKeys = keys.filter((k) => /^atlas-.*-media$/.test(k));
        await Promise.all(mediaKeys.map((k) => caches.delete(k)));
      }
      const next: Record<string, CachedPackInfo> = {};
      for (const [k, v] of Object.entries(packs)) {
        if (!k.startsWith(`${atlas.id}:`)) next[k] = v;
      }
      writePacks(next);
      setPacks(next);
      await refreshStorage();
      toast("Офлайн-медиа удалены", "ok");
    } catch {
      toast("Не удалось удалить офлайн-медиа. Попробуйте позже.", "warn");
    } finally {
      if (mountedRef.current) setClearing(false);
    }
  };

  const accentLabel = accent === "uk" ? "британское" : "американское";

  return (
    <div className="offline-packs">
      <div className="offline-head">
        <h4 className="eyebrow">Офлайн-пакеты по уровням CEFR</h4>
        <span className="offline-storage" title="Оценка места в хранилище браузера">
          <HardDrive size={14} aria-hidden="true" />
          {storage ? `Занято ${formatSize(storage.usage)} из ${formatSize(storage.quota)}` : "Браузер не сообщает объём хранилища"}
        </span>
      </div>
      <p className="muted">
        Сохраните карточки слов и произношение ({accentLabel}) нужного уровня заранее, чтобы заниматься и слушать слова без интернета.
      </p>

      <div className="offline-grid">
        {groups.map((g) => {
          const record = packs[packKey(g.level)];
          const isBusy = active?.level === g.level;
          const isOtherBusy = Boolean(active && !isBusy);
          const pct = isBusy && active ? Math.min(100, Math.round((active.done / Math.max(1, active.total)) * 100)) : 0;
          const sameAccentCached = record && record.accent === accent;

          return (
            <div key={g.level} className={`offline-card ${record ? "is-cached" : ""} ${isBusy ? "is-busy" : ""}`}>
              <div className="offline-card-top">
                <span className="offline-level">{g.level}</span>
                {record && (
                  <span className="offline-badge">
                    <CheckCircle2 size={12} aria-hidden="true" />
                    Сохранено · {record.accent === "uk" ? "UK" : "US"}
                  </span>
                )}
              </div>
              <p className="offline-meta">
                {plural(g.words.length, "слово", "слова", "слов")} · ≈ {g.approxMb < 1 ? "< 1" : g.approxMb.toFixed(1).replace(".", ",")} МБ
              </p>

              {isBusy && active ? (
                <div className="offline-progress">
                  <div
                    className="offline-progress-bar"
                    role="progressbar"
                    aria-valuemin={0}
                    aria-valuemax={active.total}
                    aria-valuenow={active.done}
                    aria-label={`Загрузка пакета ${g.level}`}
                  >
                    <span style={{ width: `${pct}%` }} />
                  </div>
                  <div className="offline-progress-row">
                    <span>
                      Сохранено {active.done} из {active.total}
                    </span>
                    <button type="button" className="btn btn-ghost offline-cancel-btn" onClick={cancelDownload}>
                      <X size={13} aria-hidden="true" /> Отмена
                    </button>
                  </div>
                </div>
              ) : (
                <button
                  type="button"
                  className="btn btn-ghost offline-btn"
                  disabled={isOtherBusy || clearing || g.words.length === 0}
                  onClick={() => void downloadLevel(g)}
                >
                  <CloudDownload size={15} aria-hidden="true" />
                  {sameAccentCached ? "Проверить пакет" : record ? "Сохранить с этим произношением" : "Сохранить офлайн"}
                </button>
              )}
            </div>
          );
        })}
      </div>

      <div className="offline-foot">
        <p className="muted">Если на устройстве мало места, сохранённые аудио и иллюстрации можно удалить.</p>
        <button
          type="button"
          className="btn btn-ghost btn-danger"
          disabled={Boolean(active) || clearing}
          onClick={() => void clearMediaCache()}
        >
          <Trash2 size={15} aria-hidden="true" /> Удалить офлайн-медиа
        </button>
      </div>
    </div>
  );
}
