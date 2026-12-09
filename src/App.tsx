import { BookOpen, ChevronLeft, ChevronRight, Compass, Github, Keyboard, Moon, Search, Sun, User } from "lucide-react";
import { lazy, Suspense, useCallback, useEffect, useRef, useState } from "react";
import { AtlasContext, useAtlas, useEntry } from "./atlas/context";
import { loadOpenAtlas, loadPrivateAtlas } from "./atlas/data";
import type { Atlas } from "./atlas/types";
import { REPO_URL } from "./config";
import { closeWord, currentLocation, go, openWord, useLocation, type Route } from "./lib/router";
import { Today } from "./pages/Today";
import { cue } from "./lib/sound";
import { store, useStore } from "./store/store";
import { EntryView } from "./ui/EntryView";
import { AmbienceController, AmbiencePicker } from "./ui/Ambience";
import { Logo } from "./ui/Logo";
import { Palette } from "./ui/Palette";
import { Sheet } from "./ui/Sheet";
import { shouldShowSplash } from "./ui/splashState";
import { toast, Toasts } from "./ui/Toast";

const AtlasPage = lazy(() => import("./pages/Atlas").then((m) => ({ default: m.AtlasPage })));
const About = lazy(() => import("./pages/About").then((m) => ({ default: m.About })));
const Learn = lazy(() => import("./pages/Learn").then((m) => ({ default: m.Learn })));
const Me = lazy(() => import("./pages/Me").then((m) => ({ default: m.Me })));
const Onboarding = lazy(() => import("./pages/Onboarding").then((m) => ({ default: m.Onboarding })));
const Practice = lazy(() => import("./pages/Practice").then((m) => ({ default: m.Practice })));
const Splash = lazy(() => import("./ui/Splash").then((m) => ({ default: m.Splash })));

const NAV: { page: Route["page"]; label: string; icon: typeof Compass }[] = [
  { page: "today", label: "Сегодня", icon: Compass },
  { page: "atlas", label: "Атлас", icon: BookOpen },
  { page: "practice", label: "Практика", icon: Keyboard },
  { page: "me", label: "Мой прогресс", icon: User },
];

function useTheme() {
  const theme = useStore((s) => s.settings.theme);
  useEffect(() => {
    const root = document.documentElement;
    if (theme === "system") root.removeAttribute("data-theme");
    else root.setAttribute("data-theme", theme);
    const dark = theme === "dark" || (theme === "system" && matchMedia("(prefers-color-scheme: dark)").matches);
    document.querySelector('meta[name="theme-color"]')?.setAttribute("content", dark ? "#0D1120" : "#F6F1E7");
  }, [theme]);
  return theme;
}

export default function App() {
  const [atlas, setAtlas] = useState<Atlas | null>(null);
  const [open, setOpen] = useState<Atlas | null>(null);
  const [priv, setPriv] = useState<Atlas | null>(null);
  const [error, setError] = useState<string | null>(null);
  const dataset = useStore((s) => s.settings.dataset);
  useTheme();

  useEffect(() => {
    loadOpenAtlas().then(
      (a) => {
        setOpen(a);
        if (import.meta.env.DEV) loadPrivateAtlas(a).then(setPriv, () => null);
      },
      (e: Error) => setError(e.message),
    );
  }, []);

  useEffect(() => {
    const next = dataset === "private" && priv ? priv : open;
    if (next && next !== atlas) {
      store.useDataset(next.id);
      setAtlas(next);
    }
  }, [dataset, open, priv, atlas]);

  if (error)
    return (
      <div className="boot">
        <Logo />
        <p>{error}</p>
        <button className="btn btn-primary" onClick={() => location.reload()}>
          Перезагрузить
        </button>
      </div>
    );
  if (!atlas)
    return (
      <div className="boot" aria-busy="true">
        <Logo />
        <span className="spinner" />
      </div>
    );
  return (
    <AtlasContext.Provider value={atlas}>
      <Shell privateAvailable={!!priv} />
    </AtlasContext.Provider>
  );
}

function Shell({ privateAvailable }: { privateAvailable: boolean }) {
  const { route, word } = useLocation();
  const profiles = useStore((s) => s.profiles);
  const previousProfile = useRef(profiles.current);
  const onboarded = useStore((s) => s.settings.onboarded);
  const theme = useStore((s) => s.settings.theme);
  const [palette, setPalette] = useState(false);
  const [splash, setSplash] = useState(shouldShowSplash);
  const focus = route.page === "learn";

  useEffect(() => {
    if (previousProfile.current === profiles.current) return;
    previousProfile.current = profiles.current;
    go({ page: "today" }, null, true);
  }, [profiles.current]);

  const changeProfile = (id: string) => {
    if (id) {
      if (!store.switchProfile(id)) toast("Не удалось переключить профиль. Экспортируйте прогресс и проверьте свободное место в браузере.", "warn");
      return;
    }
    const name = prompt("Имя нового профиля (до 40 символов)");
    if (name === null) return;
    if (!name.trim() || name.trim().length > 40) return toast("Введите имя от 1 до 40 символов.", "warn");
    if (!store.addProfile(name)) toast("Не удалось сохранить профиль. Экспортируйте прогресс и проверьте свободное место в браузере.", "warn");
  };

  useEffect(() => {
    const on = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement;
      const typing = t.tagName === "INPUT" || t.tagName === "TEXTAREA";
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k") {
        e.preventDefault();
        setPalette((p) => !p);
      } else if (e.key === "/" && !typing && !focus) {
        e.preventDefault();
        setPalette(true);
      }
    };
    window.addEventListener("keydown", on);
    return () => window.removeEventListener("keydown", on);
  }, [focus]);

  useEffect(() => {
    if (!word) window.scrollTo({ top: 0 });
  }, [route.page]); // eslint-disable-line react-hooks/exhaustive-deps

  const dark = theme === "dark" || (theme === "system" && matchMedia("(prefers-color-scheme: dark)").matches);

  return (
    <div className={`app ${focus ? "is-focus" : ""}`}>
      {!focus && (
        <header className="topbar">
          <a className="topbar-logo" href="#/" aria-label="Word Atlas — главная">
            <Logo />
          </a>
          <nav className="topnav" aria-label="Основная навигация">
            {NAV.map(({ page, label }) => (
              <a key={page} href={page === "today" ? "#/" : `#/${page}`} className={route.page === page ? "is-on" : ""} aria-current={route.page === page ? "page" : undefined}>
                {label}
              </a>
            ))}
          </nav>
          <div className="topbar-tools">
            <span className="profile-switch" title={profiles.list.find((p) => p.id === profiles.current)?.name}>
              <User size={19} aria-hidden="true" />
              <select className="btn btn-ghost profile-select" aria-label="Текущий профиль" value={profiles.current} onChange={(e) => changeProfile(e.target.value)}>
                {profiles.list.map((profile) => <option key={profile.id} value={profile.id}>{profile.name}</option>)}
                <option value="">Добавить профиль</option>
              </select>
            </span>
            <button className="search-pill" onClick={() => setPalette(true)} aria-label="Найти слово">
              <Search size={17} />
              <span>Найти слово</span>
              <kbd>⌘K</kbd>
            </button>
            <AmbiencePicker />
            <button className="icon-btn" onClick={() => store.settings({ theme: dark ? "light" : "dark" })} aria-label={dark ? "Включить светлую тему" : "Включить тёмную тему"}>
              {dark ? <Sun size={19} /> : <Moon size={19} />}
            </button>
            <a className="icon-btn hide-sm" href="#/about" aria-label="О проекте и исходном коде" title="О проекте и исходном коде">
              <Github size={19} />
            </a>
          </div>
        </header>
      )}

      <main className="main" id="main">
        <Suspense
          fallback={
            <div className="boot" aria-busy="true">
              <span className="spinner" />
            </div>
          }
        >
          {route.page === "today" && <Today paused={splash} />}
          {route.page === "atlas" && <AtlasPage route={route} />}
          {route.page === "learn" && <Learn />}
          {route.page === "practice" && <Practice />}
          {route.page === "me" && <Me privateAvailable={privateAvailable} />}
          {route.page === "about" && <About />}
        </Suspense>
      </main>

      {!focus && (
        <footer className="footer">
          <Logo compact />
          <p>
            Слова в картинках. Подготовка к IELTS · Бесплатно, с открытым кодом ·{" "}
            <a href={REPO_URL} target="_blank" rel="noreferrer">
              GitHub
            </a>{" "}
            · <a href="#/about">О проекте</a>
          </p>
        </footer>
      )}

      {!focus && (
        <nav className="tabbar" aria-label="Основная навигация">
          {NAV.map(({ page, label, icon: Icon }) => (
            <a key={page} href={page === "today" ? "#/" : `#/${page}`} className={route.page === page ? "is-on" : ""} aria-current={route.page === page ? "page" : undefined}>
              <Icon size={22} strokeWidth={route.page === page ? 2.1 : 1.7} />
              <span>{label}</span>
            </a>
          ))}
        </nav>
      )}

      <WordSheet id={word} />
      <Palette open={palette} onClose={() => setPalette(false)} />
      {!onboarded && route.page !== "about" && !splash && (
        <Suspense fallback={null}>
          <Onboarding />
        </Suspense>
      )}
      {splash && (
        <Suspense fallback={null}>
          <Splash onDone={() => setSplash(false)} />
        </Suspense>
      )}
      <Toasts />
      <AmbienceController />
    </div>
  );
}

function WordSheet({ id }: { id: string | null }) {
  const atlas = useAtlas();
  const opened = id !== null;
  useEffect(() => {
    if (opened && store.get().settings.sfx) void cue("page");
  }, [opened]);
  const { entry, error } = useEntry(id);
  const ref = id ? atlas.byId.get(id) : undefined;
  const neighbor = useCallback(
    (d: number) => {
      if (!ref) return;
      const n = atlas.words[ref.order + d];
      if (n) go(currentLocation().route, n.id, true);
    },
    [atlas, ref],
  );
  useEffect(() => {
    if (!id) return;
    const on = (e: KeyboardEvent) => {
      if ((e.target as HTMLElement).tagName === "INPUT") return;
      if (e.key === "ArrowLeft") neighbor(-1);
      if (e.key === "ArrowRight") neighbor(1);
    };
    window.addEventListener("keydown", on);
    return () => window.removeEventListener("keydown", on);
  }, [id, neighbor]);
  return (
    <Sheet open={!!id} onClose={closeWord} label={ref ? `${ref.word} Карточка слова` : "Карточка слова"} wide>
      {entry ? (
        <EntryView key={entry.id} entry={entry} />
      ) : error ? (
        <p className="sheet-error">{error}</p>
      ) : (
        <span className="spinner" />
      )}
      {ref && (
        <nav className="sheet-nav" aria-label="Переход между словами">
          <button className="icon-btn" onClick={() => neighbor(-1)} disabled={ref.order === 0} aria-label="Предыдущее слово">
            <ChevronLeft size={20} />
          </button>
          <span>
            {(ref.order + 1).toLocaleString("ru-RU")} / {atlas.count.toLocaleString("ru-RU")}
          </span>
          <button className="icon-btn" onClick={() => neighbor(1)} disabled={ref.order >= atlas.count - 1} aria-label="Следующее слово">
            <ChevronRight size={20} />
          </button>
        </nav>
      )}
    </Sheet>
  );
}

export { openWord };
