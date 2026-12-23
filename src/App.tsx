import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  AudioWaveform, BookOpen, Bookmark, Check, ChevronDown, CircleAlert, Clock3,
  FileText, FileUp, ImagePlus, Info, Languages, LibraryBig, Moon, Pause, Play,
  Plus, Save, Search, Settings2, SkipBack, SkipForward, Square, Sun, Trash2,
  Type, Upload, Volume2, X, Timer, ClipboardPaste, BookMarked, Ear, Sparkle,
} from "lucide-react";
import { cn } from "./utils/cn";
import {
  applyDictionary, cleanDict, DEFAULT_DICT, estimateSecondsLeft, fmtTime,
  readingStats, splitSentences, type Dict, type Sentence,
} from "./lib/text";
import {
  DICT_KEY, IDX_KEY, libraryDB, loadPrefs, savePrefs,
  TEXT_KEY, TITLE_KEY, type DocRecord, type Prefs,
} from "./lib/db";
import { guessTitleFromFile, parseDocx, parseImageOCR, parsePdf, parseTxt, type ParseProgress } from "./lib/files";

/* ---------------------------------- types ---------------------------------- */
type Tab = "baca" | "pustaka";
type Status = "idle" | "playing" | "paused";

interface TonePreset { id: string; name: string; desc: string; rate: number; pitch: number; icon: string; }

const TONES: TonePreset[] = [
  { id: "santai", name: "Santai", desc: "Borak relaks", rate: 0.95, pitch: 1.0, icon: "☕" },
  { id: "cerita", name: "Cerita Malam", desc: "Slow, feel novel", rate: 0.85, pitch: 0.9, icon: "🌙" },
  { id: "berita", name: "Berita", desc: "Laju & tegas", rate: 1.15, pitch: 0.95, icon: "📻" },
  { id: "cikgu", name: "Cikgu", desc: "Perlahan, jelas", rate: 0.75, pitch: 1.05, icon: "📚" },
  { id: "ceria", name: "Ceria", desc: "Happy & ringan", rate: 1.05, pitch: 1.25, icon: "🌤️" },
  { id: "serius", name: "Serius", desc: "Rendah & garang", rate: 0.9, pitch: 0.7, icon: "🎙️" },
  { id: "laju", name: "Laju Gila", desc: "Speed-run 1.5x", rate: 1.5, pitch: 1.0, icon: "⚡" },
  { id: "slow", name: "Siput", desc: "Paling slow 0.6x", rate: 0.6, pitch: 1.0, icon: "🐌" },
];

const SAMPLES = [
  {
    label: "Cerita kampung",
    text: `Petang tu, Mat yg dari KL balik kampung. Dia nk tunjuk kereta baru dia tu kat semua org. Mak dia cakap, eh, jgn laju sgt bwk kereta dlm kampung ni. Budak2 tgh main bola tepi jalan tu. Mat senyum je. Dia parking tepi surau, pastu turun beli goreng pisang. Sedap gila. Dia ckp dlm hati, rindu betul suasana cmni.`,
  },
  {
    label: "Berita ringkas",
    text: `Kuala Lumpur: Cuaca panas dijangka berterusan sehingga hujung minggu ini. Orang ramai dinasihatkan supaya minum air yang mencukupi dan mengurangkan aktiviti luar pada waktu tengah hari. Jabatan Meteorologi berkata suhu maksimum boleh mencecah tiga puluh lima darjah Celsius di beberapa kawasan.`,
  },
  {
    label: "English sample",
    text: `Hi there! This is a quick voice test. You can mix Malay and English in one document, and SuaraBaca will read it with the voice you pick. Try a slower speed for studying, or a faster one when you just want the gist. Tap any sentence to jump straight to it.`,
  },
];

/* ------------------------------ voice helpers ------------------------------ */
function voiceScore(v: SpeechSynthesisVoice): number {
  const lang = (v.lang || "").toLowerCase();
  if (lang === "ms-my") return 0;
  if (lang === "ms-sg" || lang === "ms-bn" || lang.startsWith("ms")) return 1;
  if (lang === "en-my") return 1.5;
  if (lang === "en-gb") return 2;
  if (lang === "en-us") return 2.3;
  if (lang.startsWith("en")) return 2.6;
  if (lang === "id-id") return 3;
  if (lang.startsWith("id")) return 3.4;
  return 5;
}
function sortVoices(list: SpeechSynthesisVoice[]): SpeechSynthesisVoice[] {
  return [...list].sort((a, b) => {
    const s = voiceScore(a) - voiceScore(b);
    if (s !== 0) return s;
    const ga = a.name.toLowerCase().includes("google") ? -1 : 0;
    const gb = b.name.toLowerCase().includes("google") ? -1 : 0;
    if (ga !== gb) return ga - gb;
    return a.name.localeCompare(b.name);
  });
}
function langBadge(lang: string): string {
  const l = lang.toLowerCase();
  if (l.startsWith("ms")) return "Melayu";
  if (l.startsWith("en")) return "English";
  if (l.startsWith("id")) return "Indo";
  if (l.startsWith("ta")) return "Tamil";
  if (l.startsWith("zh") || l.startsWith("cmn") || l.startsWith("yue")) return "Cina";
  if (l.startsWith("ar")) return "Arab";
  return lang || "Lain";
}
function wordOrdinal(spoken: string, charIndex: number): number {
  const upto = spoken.slice(0, Math.max(0, charIndex));
  const m = upto.match(/\S+/g);
  return m ? m.length : 0;
}

/* ----------------------------------- app ----------------------------------- */
export default function App() {
  const [prefs, setPrefs] = useState<Prefs>(() => loadPrefs());
  const [tab, setTab] = useState<Tab>("baca");
  const [text, setText] = useState(() => { try { return localStorage.getItem(TEXT_KEY) ?? ""; } catch { return ""; } });
  const [title, setTitle] = useState(() => { try { return localStorage.getItem(TITLE_KEY) ?? ""; } catch { return ""; } });
  const [dict, setDict] = useState<Dict>(() => {
    try {
      const raw = localStorage.getItem(DICT_KEY);
      if (raw) return cleanDict({ ...DEFAULT_DICT, ...JSON.parse(raw) });
      return DEFAULT_DICT;
    } catch { return DEFAULT_DICT; }
  });
  const [currentIdx, setCurrentIdx] = useState(() => {
    try { return Number(localStorage.getItem(IDX_KEY) ?? 0) || 0; } catch { return 0; }
  });
  const [status, setStatus] = useState<Status>("idle");
  const [voices, setVoices] = useState<SpeechSynthesisVoice[]>([]);
  const [voicesReady, setVoicesReady] = useState(false);
  const [wordPos, setWordPos] = useState<{ s: number; c: number; len: number } | null>(null);
  const [boundaryOk, setBoundaryOk] = useState<boolean | null>(null);
  const [activeTone, setActiveTone] = useState<string>(() => {
    const r = loadPrefs().rate;
    const hit = TONES.find((t) => Math.abs(t.rate - r) < 0.03);
    return hit ? hit.id : "custom";
  });

  const [showVoices, setShowVoices] = useState(false);
  const [showDict, setShowDict] = useState(false);
  const [showHelp, setShowHelp] = useState(false);
  const [showInput, setShowInput] = useState(() => {
    try { return !(localStorage.getItem(TEXT_KEY) ?? "").trim(); } catch { return true; }
  });
  const [voiceQuery, setVoiceQuery] = useState("");
  const [draft, setDraft] = useState<string | null>(null);
  const [toast, setToast] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [fileJob, setFileJob] = useState<{ name: string; pct: number; label: string } | null>(null);
  const [showResume, setShowResume] = useState(false);
  const [library, setLibrary] = useState<DocRecord[]>([]);
  const [libLoading, setLibLoading] = useState(false);
  const [libQuery, setLibQuery] = useState("");
  const [activeDocId, setActiveDocId] = useState<string | null>(null);

  // sleep timer
  const [sleepMins, setSleepMins] = useState<number | null>(null);
  const [sleepLeft, setSleepLeft] = useState<number>(0);
  const [sleepEndDoc, setSleepEndDoc] = useState(false);
  const [showSleep, setShowSleep] = useState(false);

  // pwa install
  const [installEvt, setInstallEvt] = useState<BeforeInstallPromptEvent | null>(null);

  const sentences: Sentence[] = useMemo(
    () => splitSentences(text, dict, prefs.dictOn),
    [text, dict, prefs.dictOn]
  );
  const stats = useMemo(() => readingStats(text, sentences, prefs.rate), [text, sentences, prefs.rate]);
  const secsLeft = useMemo(() => estimateSecondsLeft(sentences, currentIdx, prefs.rate), [sentences, currentIdx, prefs.rate]);

  // refs to avoid stale closures inside utterance callbacks
  const sentencesRef = useRef(sentences);
  const statusRef = useRef<Status>("idle");
  const idxRef = useRef(currentIdx);
  const prefsRef = useRef(prefs);
  const genRef = useRef(0);
  const sleepRef = useRef<{ mins: number | null; endDoc: boolean; endsAt: number | null }>({ mins: null, endDoc: false, endsAt: null });
  const scrollLock = useRef(false);
  const sentRefs = useRef<Map<number, HTMLSpanElement>>(new Map());
  const toastTimer = useRef<number | null>(null);

  useEffect(() => { sentencesRef.current = sentences; }, [sentences]);
  useEffect(() => { statusRef.current = status; }, [status]);
  useEffect(() => { idxRef.current = currentIdx; }, [currentIdx]);
  useEffect(() => { prefsRef.current = prefs; }, [prefs]);
  useEffect(() => { sleepRef.current = { mins: sleepMins, endDoc: sleepEndDoc, endsAt: sleepMins ? Date.now() + sleepMins * 60000 : null }; }, [sleepMins, sleepEndDoc]);

  const synthSupported = typeof window !== "undefined" && "speechSynthesis" in window;

  /* ------------------------------- persistence ------------------------------ */
  useEffect(() => { savePrefs(prefs); }, [prefs]);
  useEffect(() => {
    document.documentElement.classList.toggle("dark", prefs.theme === "dark");
  }, [prefs.theme]);
  useEffect(() => {
    try {
      localStorage.setItem(TEXT_KEY, text);
      localStorage.setItem(TITLE_KEY, title);
    } catch { /* ignore */ }
  }, [text, title]);
  useEffect(() => {
    try { localStorage.setItem(IDX_KEY, String(currentIdx)); } catch { /* ignore */ }
  }, [currentIdx]);
  useEffect(() => {
    try { localStorage.setItem(DICT_KEY, JSON.stringify(dict)); } catch { /* ignore */ }
  }, [dict]);

  const showToast = useCallback((msg: string) => {
    setToast(msg);
    if (toastTimer.current) window.clearTimeout(toastTimer.current);
    toastTimer.current = window.setTimeout(() => setToast(null), 3200);
  }, []);

  /* --------------------------------- voices --------------------------------- */
  useEffect(() => {
    if (!synthSupported) { setError("Browser ni tak sokong Web Speech API. Cuba Chrome / Edge / Safari terkini."); return; }
    const load = () => {
      const list = window.speechSynthesis.getVoices();
      if (list && list.length) {
        setVoices(sortVoices(list));
        setVoicesReady(true);
        setPrefs((p) => {
          if (p.voiceURI && list.some((v) => v.voiceURI === p.voiceURI)) return p;
          return { ...p, voiceURI: sortVoices(list)[0]?.voiceURI ?? "" };
        });
      }
    };
    load();
    window.speechSynthesis.onvoiceschanged = load;
    window.addEventListener("voiceschanged", load);
    // Chrome loads late — poll a few times
    const t1 = window.setTimeout(load, 400);
    const t2 = window.setTimeout(load, 1500);
    const t3 = window.setTimeout(load, 3000);
    return () => {
      window.removeEventListener("voiceschanged", load);
      window.clearTimeout(t1); window.clearTimeout(t2); window.clearTimeout(t3);
    };
  }, [synthSupported]);

  const currentVoice: SpeechSynthesisVoice | undefined = useMemo(
    () => voices.find((v) => v.voiceURI === prefs.voiceURI) ?? sortVoices(voices)[0],
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [voices, prefs.voiceURI]
  );

  /* ------------------------------- speech core ------------------------------ */
  const stopAll = useCallback((nextStatus: Status) => {
    genRef.current += 1;
    try { window.speechSynthesis.cancel(); } catch { /* ignore */ }
    setStatus(nextStatus);
    setWordPos(null);
  }, []);

  const speakFrom = useCallback((index: number) => {
    if (!synthSupported) return;
    const list = sentencesRef.current;
    if (!list.length) return;
    const clamped = Math.max(0, Math.min(index, list.length - 1));
    const myGen = ++genRef.current;
    try { window.speechSynthesis.cancel(); } catch { /* ignore */ }
    setCurrentIdx(clamped);
    setWordPos(null);
    setStatus("playing");

    // small delay avoids Chrome dropping first chunk after cancel()
    window.setTimeout(() => {
      if (genRef.current !== myGen || statusRef.current !== "playing") return;
      const s = sentencesRef.current[clamped];
      const p = prefsRef.current;
      if (!s) { setStatus("idle"); return; }
      const utt = new SpeechSynthesisUtterance(s.spoken);
      const all = window.speechSynthesis.getVoices();
      const v = all.find((x) => x.voiceURI === p.voiceURI) ?? all.find((x) => x.lang?.toLowerCase() === "ms-my") ?? undefined;
      if (v) { utt.voice = v; utt.lang = v.lang; }
      else utt.lang = "ms-MY";
      utt.rate = Math.min(2, Math.max(0.5, p.rate));
      utt.pitch = Math.min(2, Math.max(0, p.pitch));
      utt.volume = Math.min(1, Math.max(0, p.volume));

      let sawBoundary = false;
      utt.onboundary = (e: SpeechSynthesisEvent) => {
        if (genRef.current !== myGen) return;
        // some browsers fire sentence boundaries; we only care about word
        const name = (e as SpeechSynthesisEvent & { name?: string }).name;
        if (name && name !== "word") return;
        sawBoundary = true;
        setBoundaryOk(true);
        const ci = (e as SpeechSynthesisEvent & { charIndex?: number }).charIndex ?? 0;
        const cl = (e as SpeechSynthesisEvent & { charLength?: number }).charLength ?? 0;
        setWordPos({ s: clamped, c: ci, len: cl });
      };
      utt.onstart = () => { if (genRef.current === myGen) setCurrentIdx(clamped); };
      utt.onend = () => {
        if (genRef.current !== myGen) return;
        if (!sawBoundary) setBoundaryOk((prev) => (prev === null ? false : prev));
        if (statusRef.current !== "playing") return;
        const sl = sleepRef.current;
        const isLast = clamped >= sentencesRef.current.length - 1;
        if (isLast) {
          // habis baca
          setStatus("idle");
          setCurrentIdx(0);
          setWordPos(null);
          if (sl.mins !== null || sl.endDoc) {
            setSleepMins(null); setSleepEndDoc(false); setSleepLeft(0);
            showToast("Habis baca — nice! 🎧");
          } else showToast("Habis! Nak ulang? Tekan play lagi.");
          // save progress
          try { localStorage.setItem(IDX_KEY, "0"); } catch { /* ignore */ }
          persistProgress(0);
          return;
        }
        persistProgress(clamped + 1);
        window.setTimeout(() => {
          if (genRef.current === myGen && statusRef.current === "playing") speakFrom(clamped + 1);
        }, 90);
      };
      utt.onerror = (e) => {
        if (genRef.current !== myGen) return;
        const err = String((e as SpeechSynthesisErrorEvent).error ?? "");
        if (err === "canceled" || err === "interrupted") return;
        if (err === "not-allowed" || err === "not_allowed") {
          setStatus("paused");
          setError("Browser block audio — tekan play sekali lagi (kena tap sendiri, tak boleh autoplay).");
          return;
        }
        // language not supported etc — try next sentence instead of dying
        if (statusRef.current === "playing" && clamped < sentencesRef.current.length - 1) {
          window.setTimeout(() => { if (genRef.current === myGen) speakFrom(clamped + 1); }, 300);
        } else {
          setStatus("paused");
        }
      };
      try { window.speechSynthesis.speak(utt); } catch {
        setStatus("paused");
      }
    }, 60);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [synthSupported, showToast]);

  const persistProgress = useCallback((idx: number) => {
    if (!activeDocId) return;
    setLibrary((prev) => prev.map((d) => (d.id === activeDocId ? { ...d, lastIndex: idx, updatedAt: Date.now() } : d)));
    // debounce write to IDB
    const t = window.setTimeout(async () => {
      try {
        const docs = await libraryDB.list();
        const found = docs.find((d) => d.id === activeDocId);
        if (found) await libraryDB.save({ ...found, lastIndex: idx, updatedAt: Date.now() });
      } catch { /* ignore */ }
    }, 1200);
    return () => window.clearTimeout(t);
  }, [activeDocId]);

  const togglePlay = useCallback(() => {
    if (!sentencesRef.current.length) { setError("Tampal teks dulu baru boleh play."); return; }
    if (statusRef.current === "playing") {
      // pause = cancel + keep index (jangan guna pause/resume — tak reliable)
      stopAll("paused");
    } else {
      const idx = idxRef.current >= sentencesRef.current.length ? 0 : idxRef.current;
      speakFrom(idx);
    }
  }, [speakFrom, stopAll]);

  const stopAllToTop = useCallback(() => {
    stopAll("idle");
    setCurrentIdx(0);
    try { localStorage.setItem(IDX_KEY, "0"); } catch { /* ignore */ }
    if (activeDocId) persistProgress(0);
  }, [stopAll, activeDocId, persistProgress]);

  const jumpTo = useCallback((i: number) => {
    if (!sentencesRef.current.length) return;
    if (statusRef.current === "playing") speakFrom(i);
    else { setCurrentIdx(i); setWordPos(null); }
  }, [speakFrom]);

  /* ------------------------------ auto-scroll ------------------------------- */
  useEffect(() => {
    if (status !== "playing") return;
    if (scrollLock.current) return;
    const el = sentRefs.current.get(currentIdx);
    if (el) {
      const t = window.setTimeout(() => {
        try { el.scrollIntoView({ behavior: "smooth", block: "center" }); } catch { /* ignore */ }
      }, 120);
      return () => window.clearTimeout(t);
    }
  }, [currentIdx, status]);

  /* ------------------------------- sleep timer ------------------------------ */
  useEffect(() => {
    if (sleepMins === null || sleepMins === undefined) { setSleepLeft(0); return; }
    const endsAt = Date.now() + sleepMins * 60000;
    setSleepLeft(sleepMins * 60);
    const iv = window.setInterval(() => {
      const left = Math.max(0, Math.round((endsAt - Date.now()) / 1000));
      setSleepLeft(left);
      if (left <= 0) {
        window.clearInterval(iv);
        stopAll("paused");
        setSleepMins(null);
        showToast("Sleep timer habis — stop dulu. Selamat tidur!");
      }
    }, 1000);
    return () => window.clearInterval(iv);
  }, [sleepMins, stopAll, showToast]);

  /* --------------------------------- library -------------------------------- */
  const refreshLibrary = useCallback(async () => {
    setLibLoading(true);
    try { setLibrary(await libraryDB.list()); } finally { setLibLoading(false); }
  }, []);
  useEffect(() => { refreshLibrary(); }, [refreshLibrary]);

  // detect resume on mount
  useEffect(() => {
    try {
      const idx = Number(localStorage.getItem(IDX_KEY) ?? 0) || 0;
      const txt = localStorage.getItem(TEXT_KEY) ?? "";
      if (txt.trim() && idx > 1) setShowResume(true);
    } catch { /* ignore */ }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // PWA: register SW + install prompt
  useEffect(() => {
    if ("serviceWorker" in navigator) {
      navigator.serviceWorker.register("/sw.js").catch(() => { /* static host may not serve it */ });
    }
    const h = (e: Event) => {
      e.preventDefault();
      setInstallEvt(e as BeforeInstallPromptEvent);
    };
    window.addEventListener("beforeinstallprompt", h);
    return () => window.removeEventListener("beforeinstallprompt", h);
  }, []);

  /* ------------------------------- file intake ------------------------------ */
  const handleFiles = useCallback(async (files: FileList | File[]) => {
    const arr = Array.from(files);
    if (!arr.length) return;
    const file = arr[0];
    const name = file.name.toLowerCase();
    const onP: ParseProgress = (pct, label) => setFileJob({ name: file.name, pct, label });
    setError(null);
    setFileJob({ name: file.name, pct: 2, label: "Baca fail…" });
    try {
      let parsed = "";
      if (name.endsWith(".txt") || file.type.startsWith("text/")) parsed = await parseTxt(file);
      else if (name.endsWith(".pdf")) parsed = await parsePdf(file, onP);
      else if (name.endsWith(".docx") || name.endsWith(".doc")) {
        if (name.endsWith(".doc")) throw new Error("Fail .doc lama tak support — save as .docx dulu, baru upload.");
        parsed = await parseDocx(file, onP);
      }
      else if (/\.(png|jpe?g|webp|bmp|tiff?)$/.test(name) || file.type.startsWith("image/")) {
        parsed = await parseImageOCR(file, onP);
        if (!parsed.trim()) throw new Error("OCR tak jumpa teks dalam gambar ni. Cuba gambar yang terang & tulisan jelas.");
      }
      else throw new Error("Format tak kenal. Support: TXT, PDF, DOCX & gambar (JPG/PNG) untuk OCR.");
      parsed = parsed.trim();
      if (!parsed) throw new Error("Fail kosong / tak dapat extract teks. Cuba fail lain.");
      stopAll("idle");
      const t = title || guessTitleFromFile(file.name);
      setTitle(t);
      setText(parsed);
      setDraft(null);
      setCurrentIdx(0);
      setShowInput(false);
      setShowResume(false);
      // auto-save into library
      const rec: DocRecord = {
        id: `${Date.now()}`,
        title: guessTitleFromFile(file.name),
        text: parsed,
        createdAt: Date.now(),
        updatedAt: Date.now(),
        lastIndex: 0,
        sentenceCount: splitSentences(parsed, dict, prefs.dictOn).length,
      };
      try { await libraryDB.save(rec); setActiveDocId(rec.id); refreshLibrary(); } catch { /* ignore */ }
      showToast(`Masuk ${rec.sentenceCount} ayat — tekan play ▶`);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Gagal baca fail. Cuba lagi.");
    } finally {
      setFileJob(null);
    }
  }, [dict, prefs.dictOn, refreshLibrary, showToast, stopAll, title]);

  const saveCurrentToLibrary = useCallback(async () => {
    if (!text.trim()) { showToast("Takde teks nak simpan."); return; }
    const rec: DocRecord = {
      id: activeDocId ?? `${Date.now()}`,
      title: title.trim() || text.slice(0, 42).trim() || "Nota tanpa tajuk",
      text,
      createdAt: Date.now(),
      updatedAt: Date.now(),
      lastIndex: currentIdx,
      sentenceCount: sentences.length,
    };
    try {
      const existing = activeDocId ? (await libraryDB.list()).find((d) => d.id === activeDocId) : undefined;
      await libraryDB.save({ ...rec, createdAt: existing?.createdAt ?? rec.createdAt });
      setActiveDocId(rec.id);
      refreshLibrary();
      showToast("Simpan dalam Pustaka ✓");
    } catch { setError("Tak dapat simpan — storage penuh kot."); }
  }, [text, title, currentIdx, sentences.length, activeDocId, refreshLibrary, showToast]);

  const openDoc = useCallback((doc: DocRecord) => {
    stopAll("idle");
    setTitle(doc.title);
    setText(doc.text);
    setDraft(null);
    setActiveDocId(doc.id);
    setCurrentIdx(Math.min(doc.lastIndex, 999999));
    setShowInput(false);
    setTab("baca");
    if (doc.lastIndex > 1) setShowResume(true);
    else showToast(`Buka “${doc.title}”`);
    window.scrollTo({ top: 0, behavior: "smooth" });
  }, [stopAll, showToast]);

  /* --------------------------------- derived -------------------------------- */
  const filteredVoices = useMemo(() => {
    const q = voiceQuery.trim().toLowerCase();
    let list = voices;
    const f = prefs.langFilter;
    if (f === "ms") list = list.filter((v) => v.lang.toLowerCase().startsWith("ms"));
    else if (f === "en") list = list.filter((v) => v.lang.toLowerCase().startsWith("en"));
    else if (f === "id") list = list.filter((v) => v.lang.toLowerCase().startsWith("id"));
    else if (f === "other") list = list.filter((v) => !/^(ms|en|id)/.test(v.lang.toLowerCase()));
    if (q) list = list.filter((v) => `${v.name} ${v.lang}`.toLowerCase().includes(q));
    return list;
  }, [voices, voiceQuery, prefs.langFilter]);

  const msCount = voices.filter((v) => v.lang.toLowerCase().startsWith("ms")).length;
  const enCount = voices.filter((v) => v.lang.toLowerCase().startsWith("en")).length;
  const idCount = voices.filter((v) => v.lang.toLowerCase().startsWith("id")).length;

  const testVoice = useCallback((v: SpeechSynthesisVoice) => {
    if (!synthSupported) return;
    try {
      window.speechSynthesis.cancel();
      const u = new SpeechSynthesisUtterance(v.lang.toLowerCase().startsWith("ms") || v.lang.toLowerCase().startsWith("id")
        ? "Hai! Saya suara Bahasa Melayu. Cuba dengar, okay tak kalau saya baca cerita?"
        : "Hi! I'm your reading voice. How do I sound for a long story?");
      u.voice = v; u.lang = v.lang; u.rate = prefs.rate; u.pitch = prefs.pitch;
      window.speechSynthesis.speak(u);
    } catch { /* ignore */ }
  }, [prefs.rate, prefs.pitch, synthSupported]);

  const applyTone = (t: TonePreset) => {
    setPrefs((p) => ({ ...p, rate: t.rate, pitch: t.pitch }));
    setActiveTone(t.id);
    if (statusRef.current === "playing") {
      // restart current sentence with new tone
      speakFrom(idxRef.current);
    }
  };

  const progress = sentences.length ? Math.min(100, Math.round(((currentIdx + (status === "playing" ? 1 : 0)) / sentences.length) * 100)) : 0;

  const renderSentence = (s: Sentence, i: number) => {
    const isActive = i === currentIdx && (status === "playing" || status === "paused");
    const isDone = i < currentIdx;
    if (!isActive) {
      return (
        <span
          key={s.id}
          ref={(el) => { if (el) sentRefs.current.set(i, el); else sentRefs.current.delete(i); }}
          onClick={() => jumpTo(i)}
          className={cn("sentence", isDone && "done")}
          title="Tap untuk lompat ke sini"
        >
          {s.original}{" "}
        </span>
      );
    }
    // active: word-by-word if boundary supported
    if (wordPos && wordPos.s === i && boundaryOk) {
      const ordinal = wordOrdinal(s.spoken, wordPos.c);
      const words = s.original.split(/(\s+)/);
      // map ordinal (word count, ignoring spaces) to display index
      let seen = -1;
      return (
        <span
          key={s.id}
          ref={(el) => { if (el) sentRefs.current.set(i, el); else sentRefs.current.delete(i); }}
          onClick={() => jumpTo(i)}
          className="sentence active"
        >
          {words.map((w, wi) => {
            if (/^\s+$/.test(w)) return <span key={wi}>{w}</span>;
            seen += 1;
            return <span key={wi} className={cn(seen === ordinal && "word-pop")}>{w}</span>;
          })}{" "}
        </span>
      );
    }
    return (
      <span
        key={s.id}
        ref={(el) => { if (el) sentRefs.current.set(i, el); else sentRefs.current.delete(i); }}
        onClick={() => jumpTo(i)}
        className="sentence active"
      >
        {s.original}{" "}
      </span>
    );
  };

  // group sentences by paragraph for natural spacing
  const paras: Sentence[][] = useMemo(() => {
    const map = new Map<number, Sentence[]>();
    for (const s of sentences) {
      if (!map.has(s.para)) map.set(s.para, []);
      map.get(s.para)!.push(s);
    }
    return [...map.values()];
  }, [sentences]);

  const filteredLibrary = useMemo(() => {
    const q = libQuery.trim().toLowerCase();
    if (!q) return library;
    return library.filter((d) => `${d.title} ${d.text.slice(0, 200)}`.toLowerCase().includes(q));
  }, [library, libQuery]);

  /* ----------------------------------- JSX ----------------------------------- */
  return (
    <div className={cn("paper-bg min-h-screen", prefs.theme === "dark" && "dark")}
      style={{ colorScheme: prefs.theme === "dark" ? "dark" : "light" }}>
      <div className={prefs.theme === "dark" ? "dark min-h-screen bg-[#14110d] text-[#ede6d6]" : "min-h-screen text-[#1c1917]"}>
      {/* top bar */}
      <header className="sticky top-0 z-30 border-b border-[#e2d9c6] dark:border-[#2e2821] bg-[#f7f3ea]/90 dark:bg-[#14110d]/90 backdrop-blur-md">
        <div className="mx-auto flex max-w-3xl items-center gap-2 px-4 py-3">
          <div className="flex h-10 w-10 items-center justify-center rounded-2xl bg-[#1c1917] text-[#f7f3ea] dark:bg-[#f7f3ea] dark:text-[#1c1917] shrink-0">
            <BookOpen className="h-5 w-5" strokeWidth={2.2} />
          </div>
          <div className="min-w-0 flex-1 leading-tight">
            <div className="font-display text-[19px] font-bold tracking-tight">SuaraBaca</div>
            <div className="text-[11px] font-medium text-[#78716c] dark:text-[#a8a29e]">TTS free 100% • dalam browser je</div>
          </div>
          {installEvt && (
            <button
              onClick={async () => { try { await installEvt.prompt(); setInstallEvt(null); } catch { /* ignore */ } }}
              className="hidden sm:inline-flex items-center gap-1.5 rounded-full bg-[#2d4a3e] px-3.5 py-2 text-[12px] font-bold text-white active:scale-95"
            >
              <Plus className="h-3.5 w-3.5" /> Install
            </button>
          )}
          <button
            onClick={() => setPrefs((p) => ({ ...p, theme: p.theme === "dark" ? "light" : "dark" }))}
            aria-label="Tukar dark/light mode"
            className="flex h-10 w-10 items-center justify-center rounded-full border border-[#e2d9c6] dark:border-[#2e2821] bg-white/70 dark:bg-white/5 active:scale-90 transition"
          >
            {prefs.theme === "dark" ? <Sun className="h-[18px] w-[18px]" /> : <Moon className="h-[18px] w-[18px]" />}
          </button>
          <button
            onClick={() => setShowHelp(true)}
            aria-label="Bantuan"
            className="flex h-10 w-10 items-center justify-center rounded-full border border-[#e2d9c6] dark:border-[#2e2821] bg-white/70 dark:bg-white/5 active:scale-90 transition"
          >
            <Info className="h-[18px] w-[18px]" />
          </button>
        </div>
        {/* tabs */}
        <div className="mx-auto max-w-3xl px-4 pb-3">
          <div className="grid grid-cols-2 rounded-2xl bg-[#e9e0cf]/70 dark:bg-white/5 p-1">
            {([
              { id: "baca", label: "Membaca", icon: Ear },
              { id: "pustaka", label: `Pustaka${library.length ? ` (${library.length})` : ""}`, icon: LibraryBig },
            ] as { id: Tab; label: string; icon: typeof Ear }[]).map((t) => (
              <button
                key={t.id}
                onClick={() => setTab(t.id)}
                className={cn(
                  "flex items-center justify-center gap-2 rounded-xl py-2.5 text-[14px] font-bold transition active:scale-[0.98]",
                  tab === t.id ? "bg-[#1c1917] text-[#f7f3ea] shadow dark:bg-[#f7f3ea] dark:text-[#1c1917]" : "text-[#78716c] dark:text-[#a8a29e]"
                )}
              >
                <t.icon className="h-4 w-4" /> {t.label}
              </button>
            ))}
          </div>
        </div>
      </header>

      <main className="mx-auto max-w-3xl px-4 pb-56 pt-4">
        {tab === "baca" && (
          <>
            {/* error banner */}
            {error && (
              <div className="rise mb-3 flex items-start gap-3 rounded-2xl border border-red-300/60 bg-red-50 dark:bg-red-950/30 dark:border-red-900 p-4">
                <CircleAlert className="mt-0.5 h-5 w-5 shrink-0 text-red-600 dark:text-red-400" />
                <div className="flex-1 text-[13.5px] leading-relaxed">
                  <span className="font-bold">Alamak, ada masalah: </span>{error}
                </div>
                <button onClick={() => setError(null)} aria-label="Tutup" className="rounded-full p-1 hover:bg-black/5"><X className="h-4 w-4" /></button>
              </div>
            )}

            {/* resume banner */}
            {showResume && sentences.length > 0 && currentIdx > 1 && (
              <div className="rise mb-3 flex items-center gap-3 rounded-2xl bg-[#1c1917] text-[#f7f3ea] dark:bg-[#f7f3ea] dark:text-[#1c1917] p-4 shadow-lg">
                <Bookmark className="h-5 w-5 shrink-0" />
                <div className="flex-1 text-[13.5px]">
                  <span className="font-bold">Sambung baca?</span> Last korang berhenti kat ayat {currentIdx + 1} / {sentences.length}.
                </div>
                <button onClick={() => { setShowResume(false); speakFrom(currentIdx); }} className="rounded-full bg-[#9a3b26] dark:bg-[#9a3b26] px-4 py-2 text-[13px] font-bold text-white active:scale-95">Sambung ▶</button>
                <button onClick={() => { setShowResume(false); setCurrentIdx(0); }} className="text-[12px] font-semibold opacity-70 underline">Mula awal</button>
              </div>
            )}

            {/* input card */}
            <section className="paper-card rise rounded-3xl overflow-hidden">
              <button
                onClick={() => setShowInput((v) => !v)}
                className="flex w-full items-center gap-3 px-5 py-4 text-left active:bg-black/[0.02]"
              >
                <span className="flex h-9 w-9 items-center justify-center rounded-xl bg-[#9a3b26]/10 text-[#9a3b26] dark:text-[#e8a87c] dark:bg-[#e8a87c]/10 shrink-0">
                  <ClipboardPaste className="h-[18px] w-[18px]" />
                </span>
                <span className="flex-1">
                  <span className="block text-[14.5px] font-extrabold">{sentences.length ? "Tukar / tampal teks baru" : "Tampal teks — mula sini"}</span>
                  <span className="block text-[12px] text-[#78716c] dark:text-[#a8a29e] font-medium">{sentences.length ? `${stats.words} patah perkataan • tap untuk buka` : "Paste karangan, skrip, artikel — apa pun"}</span>
                </span>
                <ChevronDown className={cn("h-5 w-5 opacity-50 transition", showInput && "rotate-180")} />
              </button>

              {showInput && (
                <div className="border-t border-[#e2d9c6] dark:border-[#2e2821] px-5 py-4 space-y-3">
                  {!sentences.length && (
                    <div className="flex flex-wrap gap-2">
                      {SAMPLES.map((s) => (
                        <button
                          key={s.label}
                          onClick={() => { stopAll("idle"); setTitle(s.label); setText(s.text); setDraft(null); setCurrentIdx(0); setShowInput(false); setActiveDocId(null); showToast("Contoh masuk — tekan play ▶"); }}
                          className="rounded-full border border-dashed border-[#9a3b26]/40 dark:border-[#e8a87c]/40 px-3 py-1.5 text-[12px] font-bold text-[#9a3b26] dark:text-[#e8a87c] active:scale-95"
                        >
                          Cuba: {s.label}
                        </button>
                      ))}
                    </div>
                  )}
                  <label className="block">
                    <span className="mb-1.5 block text-[12px] font-bold uppercase tracking-wide opacity-60">Tajuk (optional)</span>
                    <input
                      value={title}
                      onChange={(e) => setTitle(e.target.value)}
                      placeholder="cth: Bab 1 — Balik Kampung"
                      className="w-full rounded-xl border border-[#e2d9c6] dark:border-[#2e2821] bg-transparent px-3.5 py-2.5 text-[14px] font-semibold outline-none focus:border-[#9a3b26] placeholder:font-normal placeholder:opacity-50"
                    />
                  </label>
                  <label className="block">
                    <span className="mb-1.5 block text-[12px] font-bold uppercase tracking-wide opacity-60">Teks</span>
                    <textarea
                      value={draft ?? text}
                      onChange={(e) => { setDraft(e.target.value); }}
                      placeholder={"Paste teks kat sini…\n\nContoh: pg td aq nk beli nasi lemak tu, tp kedai tutup sbb hujan lebat sgt."}
                      rows={6}
                      className="font-read w-full resize-y rounded-xl border border-[#e2d9c6] dark:border-[#2e2821] bg-transparent px-3.5 py-3 text-[15px] leading-relaxed outline-none focus:border-[#9a3b26] placeholder:opacity-50"
                    />
                  </label>
                  <div className="flex flex-wrap items-center gap-2">
                    <button
                      onClick={() => {
                        const v = (draft ?? text).trim();
                        if (!v) { setError("Teks kosong lagi. Paste sesuatu dulu."); return; }
                        stopAll("idle");
                        setText((draft ?? text).trim());
                        setDraft(null);
                        setCurrentIdx(0);
                        setActiveDocId(null);
                        setShowInput(false);
                        setShowResume(false);
                        showToast("Teks masuk! Tekan play ▶");
                      }}
                      className="flex-1 min-w-[140px] rounded-2xl bg-[#9a3b26] px-4 py-3 text-[14px] font-extrabold text-white active:scale-[0.98] shadow-[0_8px_20px_-8px_rgba(154,59,38,0.7)]"
                    >
                      Guna teks ni
                    </button>
                    <button
                      onClick={async () => {
                        try {
                          const t = await navigator.clipboard.readText();
                          if (!t.trim()) { showToast("Clipboard kosong."); return; }
                          setDraft(t);
                          showToast("Paste dari clipboard ✓");
                        } catch { setError("Tak boleh akses clipboard — paste manual je (tekan lama > paste)."); }
                      }}
                      className="rounded-2xl border border-[#e2d9c6] dark:border-[#2e2821] px-4 py-3 text-[13px] font-bold active:scale-95"
                    >
                      Paste clipboard
                    </button>
                  </div>

                  <div className="rule-dots my-1" />

                  {/* upload row */}
                  <div>
                    <div className="mb-2 flex items-center gap-2 text-[12px] font-bold uppercase tracking-wide opacity-60">
                      <Upload className="h-3.5 w-3.5" /> Upload fail
                    </div>
                    <div className="grid grid-cols-2 gap-2">
                      <label className="flex cursor-pointer items-center gap-2.5 rounded-2xl border border-[#e2d9c6] dark:border-[#2e2821] px-3.5 py-3 active:scale-[0.98] hover:bg-black/[0.02]">
                        <FileText className="h-5 w-5 shrink-0 text-[#2d4a3e] dark:text-[#9db8a8]" />
                        <span className="leading-tight"><span className="block text-[13px] font-extrabold">TXT / PDF / DOCX</span><span className="block text-[11px] opacity-60 font-medium">Karangan, ebook</span></span>
                        <input type="file" accept=".txt,.pdf,.docx,.doc,text/plain,application/pdf" className="hidden" onChange={(e) => { if (e.target.files) handleFiles(e.target.files); e.target.value = ""; }} />
                      </label>
                      <label className="flex cursor-pointer items-center gap-2.5 rounded-2xl border border-[#e2d9c6] dark:border-[#2e2821] px-3.5 py-3 active:scale-[0.98] hover:bg-black/[0.02]">
                        <ImagePlus className="h-5 w-5 shrink-0 text-[#9a3b26] dark:text-[#e8a87c]" />
                        <span className="leading-tight"><span className="block text-[13px] font-extrabold">Gambar → Teks (OCR)</span><span className="block text-[11px] opacity-60 font-medium">JPG / PNG</span></span>
                        <input type="file" accept="image/*" className="hidden" onChange={(e) => { if (e.target.files) handleFiles(e.target.files); e.target.value = ""; }} />
                      </label>
                    </div>
                    <p className="mt-2 text-[11.5px] leading-relaxed opacity-60 font-medium">PDF guna pdf.js • DOCX guna mammoth • OCR guna Tesseract.js — semua jalan dalam phone korang, tak upload ke server.</p>
                  </div>
                </div>
              )}
            </section>

            {/* empty state */}
            {!sentences.length && !showInput && (
              <div className="rise-1 mt-4 rounded-3xl border-2 border-dashed border-[#e2d9c6] dark:border-[#2e2821] px-6 py-10 text-center">
                <Ear className="mx-auto h-8 w-8 opacity-30" />
                <p className="font-display mt-3 text-[20px] font-bold">Belum ada apa nak baca</p>
                <p className="mx-auto mt-1 max-w-[280px] text-[13px] leading-relaxed opacity-60 font-medium">Tampal teks, upload PDF, atau snap gambar nota — SuaraBaca akan bacakan free.</p>
              </div>
            )}

            {sentences.length > 0 && (
              <>
                {/* doc header */}
                <div className="rise-1 mt-4 flex items-start gap-3">
                  <div className="min-w-0 flex-1">
                    <h1 className="font-display text-[22px] font-bold leading-snug tracking-tight">{title || "Bacaan tanpa tajuk"}</h1>
                    <p className="mt-1 text-[12.5px] font-semibold text-[#78716c] dark:text-[#a8a29e]">
                      {stats.words} patah • {sentences.length} ayat • ~{stats.mins < 1 ? "<1" : Math.round(stats.mins)} min • baki ~{fmtTime(secsLeft)}
                    </p>
                  </div>
                  <div className="flex shrink-0 gap-1.5">
                    <button onClick={saveCurrentToLibrary} title="Simpan ke Pustaka" className="flex h-10 w-10 items-center justify-center rounded-full bg-[#2d4a3e] text-white active:scale-90 shadow"><Save className="h-[17px] w-[17px]" /></button>
                    <button
                      onClick={() => {
                        if (status === "playing") stopAll("idle");
                        setText(""); setTitle(""); setDraft(null); setCurrentIdx(0); setActiveDocId(null); setShowInput(true);
                        try { localStorage.removeItem(TEXT_KEY); localStorage.removeItem(IDX_KEY); } catch { /* ignore */ }
                      }}
                      title="Buang teks"
                      className="flex h-10 w-10 items-center justify-center rounded-full border border-[#e2d9c6] dark:border-[#2e2821] active:scale-90"
                    >
                      <Trash2 className="h-[17px] w-[17px]" />
                    </button>
                  </div>
                </div>

                {/* reader controls mini */}
                <div className="rise-1 mt-3 flex flex-wrap items-center gap-2">
                  <div className="flex items-center rounded-full border border-[#e2d9c6] dark:border-[#2e2821] bg-white/60 dark:bg-white/5 overflow-hidden">
                    <button onClick={() => setPrefs((p) => ({ ...p, fontSize: Math.max(15, p.fontSize - 1) }))} className="px-3 py-2 text-[15px] font-extrabold active:bg-black/5" aria-label="Kecilkan font">A−</button>
                    <span className="px-1 text-[12px] font-bold opacity-60 flex items-center gap-1"><Type className="h-3.5 w-3.5" />{prefs.fontSize}</span>
                    <button onClick={() => setPrefs((p) => ({ ...p, fontSize: Math.min(28, p.fontSize + 1) }))} className="px-3 py-2 text-[15px] font-extrabold active:bg-black/5" aria-label="Besarkan font">A+</button>
                  </div>
                  <button
                    onClick={() => setPrefs((p) => ({ ...p, dyslexia: !p.dyslexia }))}
                    className={cn("rounded-full border px-3.5 py-2 text-[12.5px] font-bold active:scale-95", prefs.dyslexia ? "bg-[#1c1917] text-[#f7f3ea] border-[#1c1917] dark:bg-[#f7f3ea] dark:text-[#1c1917]" : "border-[#e2d9c6] dark:border-[#2e2821]")}
                  >
                    {prefs.dyslexia ? "✓ Font mesra-disleksia" : "Font disleksia"}
                  </button>
                  <button
                    onClick={() => setPrefs((p) => ({ ...p, roomy: !p.roomy }))}
                    className="rounded-full border border-[#e2d9c6] dark:border-[#2e2821] px-3.5 py-2 text-[12.5px] font-bold active:scale-95"
                  >
                    {prefs.roomy ? "Spacing lega ✓" : "Spacing rapat"}
                  </button>
                </div>

                {/* reading pane — e-book style */}
                <article
                  className="paper-card rise-2 mt-3 rounded-3xl px-5 py-6 sm:px-8 sm:py-8"
                  onTouchStart={() => { scrollLock.current = true; }}
                  onTouchEnd={() => { window.setTimeout(() => { scrollLock.current = false; }, 2500); }}
                >
                  <div className="mb-4 flex items-center gap-2 text-[11px] font-bold uppercase tracking-[0.14em] opacity-50">
                    <BookMarked className="h-3.5 w-3.5" /> Tap ayat untuk lompat
                    {boundaryOk === false && <span className="normal-case tracking-normal font-semibold">• suara ni highlight ayat je</span>}
                  </div>
                  <div
                    className={cn(prefs.dyslexia ? "font-dys" : "font-read")}
                    style={{ fontSize: prefs.fontSize, lineHeight: prefs.roomy ? 2.0 : 1.65 }}
                  >
                    {paras.map((group, pi) => (
                      <p key={pi} className={cn(pi > 0 && "mt-5")}>
                        {group.map((s) => renderSentence(s, sentences.indexOf(s)))}
                      </p>
                    ))}
                  </div>
                  <div className="mt-6 flex items-center gap-3 opacity-40">
                    <div className="rule-dots flex-1" />
                    <span className="text-[11px] font-bold uppercase tracking-widest">❦</span>
                    <div className="rule-dots flex-1" />
                  </div>
                </article>

                {/* voice + tone quick card */}
                <section className="mt-3 grid gap-2">
                  <button
                    onClick={() => setShowVoices(true)}
                    className="paper-card flex items-center gap-3 rounded-2xl px-4 py-3.5 text-left active:scale-[0.99]"
                  >
                    <span className="flex h-11 w-11 shrink-0 items-center justify-center rounded-2xl bg-[#2d4a3e] text-white">
                      <AudioWaveform className="h-5 w-5" />
                    </span>
                    <span className="min-w-0 flex-1">
                      <span className="block text-[11px] font-bold uppercase tracking-widest opacity-50">Suara • {voices.length} pilihan</span>
                      <span className="block truncate text-[14.5px] font-extrabold">{currentVoice ? currentVoice.name : "Loading suara…"}</span>
                      <span className="block text-[12px] font-semibold opacity-60">
                        {currentVoice ? `${langBadge(currentVoice.lang)} • ${currentVoice.lang}` : "Tengah load…"} • {prefs.rate.toFixed(2).replace(/0$/, "")}x • {TONES.find((t) => t.id === activeTone)?.name ?? "Custom"}
                      </span>
                    </span>
                    <Settings2 className="h-5 w-5 shrink-0 opacity-40" />
                  </button>
                  <div className="flex gap-2 overflow-x-auto nice-scroll pb-1">
                    {TONES.map((t) => (
                      <button
                        key={t.id}
                        onClick={() => applyTone(t)}
                        className={cn(
                          "shrink-0 rounded-2xl border px-3.5 py-2.5 text-left active:scale-95 transition min-w-[118px]",
                          activeTone === t.id
                            ? "bg-[#1c1917] text-[#f7f3ea] border-[#1c1917] dark:bg-[#f7f3ea] dark:text-[#1c1917] dark:border-[#f7f3ea]"
                            : "border-[#e2d9c6] dark:border-[#2e2821] bg-white/50 dark:bg-white/5"
                        )}
                      >
                        <span className="text-[15px]">{t.icon}</span>
                        <span className="block text-[12.5px] font-extrabold">{t.name}</span>
                        <span className="block text-[10.5px] font-semibold opacity-60">{t.rate}x • {t.desc}</span>
                      </button>
                    ))}
                  </div>

                  {/* dictionary hint */}
                  <button
                    onClick={() => setShowDict(true)}
                    className="flex items-center gap-3 rounded-2xl border border-dashed border-[#9a3b26]/40 dark:border-[#e8a87c]/30 px-4 py-3 text-left active:scale-[0.99]"
                  >
                    <Languages className="h-5 w-5 shrink-0 text-[#9a3b26] dark:text-[#e8a87c]" />
                    <span className="flex-1 text-[13px] leading-snug">
                      <span className="font-extrabold">Kamus shortform {prefs.dictOn ? "ON ✓" : "OFF"}</span>
                      <span className="block opacity-60 font-medium">yg→yang, nk→nak, tu→itu… sebutan je tukar, ejaan kekal.</span>
                    </span>
                    <ChevronDown className="h-4 w-4 -rotate-90 opacity-40" />
                  </button>

                  <p className="px-1 text-[11.5px] leading-relaxed opacity-55 font-medium">
                    Nota jujur: SuaraBaca guna suara dalam phone/laptop korang (Web Speech API) — 100% free, tapi tak boleh download MP3 & ada phone yang berhenti bila screen off. Bunyi suara ikut device masing-masing.
                  </p>
                </section>
              </>
            )}
          </>
        )}

        {tab === "pustaka" && (
          <section className="rise">
            <div className="flex items-center gap-2">
              <div className="relative flex-1">
                <Search className="absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 opacity-40" />
                <input
                  value={libQuery}
                  onChange={(e) => setLibQuery(e.target.value)}
                  placeholder="Cari tajuk…"
                  className="w-full rounded-2xl border border-[#e2d9c6] dark:border-[#2e2821] bg-white/60 dark:bg-white/5 pl-10 pr-4 py-3 text-[14px] font-semibold outline-none focus:border-[#9a3b26] placeholder:font-normal"
                />
              </div>
              <button
                onClick={() => { setTab("baca"); setShowInput(true); }}
                className="flex h-[46px] w-[46px] shrink-0 items-center justify-center rounded-2xl bg-[#9a3b26] text-white active:scale-90"
                aria-label="Tambah dokumen"
              >
                <FileUp className="h-5 w-5" />
              </button>
            </div>

            {libLoading ? (
              <div className="mt-4 space-y-2">
                {[0, 1, 2].map((i) => (
                  <div key={i} className="paper-card pulse-soft h-[92px] rounded-2xl" />
                ))}
              </div>
            ) : !filteredLibrary.length ? (
              <div className="mt-4 rounded-3xl border-2 border-dashed border-[#e2d9c6] dark:border-[#2e2821] px-6 py-12 text-center">
                <LibraryBig className="mx-auto h-8 w-8 opacity-30" />
                <p className="font-display mt-3 text-[19px] font-bold">{library.length ? "Tak jumpa carian tu" : "Pustaka kosong lagi"}</p>
                <p className="mx-auto mt-1 max-w-[260px] text-[13px] opacity-60 font-medium">
                  {library.length ? "Cuba keyword lain." : "Upload PDF/DOCX atau paste teks, pastu tekan ikon save — auto simpan dalam phone (IndexedDB)."}
                </p>
                {!library.length && (
                  <button onClick={() => { setTab("baca"); setShowInput(true); }} className="mt-4 rounded-full bg-[#1c1917] dark:bg-[#f7f3ea] dark:text-[#1c1917] text-[#f7f3ea] px-5 py-2.5 text-[13px] font-bold active:scale-95">
                    Tambah bacaan pertama
                  </button>
                )}
              </div>
            ) : (
              <div className="mt-3 space-y-2">
                {filteredLibrary.map((d) => {
                  const pct = d.sentenceCount ? Math.round((Math.min(d.lastIndex, d.sentenceCount) / d.sentenceCount) * 100) : 0;
                  const isActive = d.id === activeDocId;
                  return (
                    <div key={d.id} className={cn("paper-card rounded-2xl p-4", isActive && "ring-2 ring-[#9a3b26]/60")}>
                      <div className="flex items-start gap-3">
                        <button onClick={() => openDoc(d)} className="min-w-0 flex-1 text-left">
                          <span className="block truncate text-[15px] font-extrabold">{d.title}</span>
                          <span className="mt-0.5 block line-clamp-2 text-[12.5px] leading-relaxed opacity-60 font-medium">{d.text.slice(0, 140)}…</span>
                          <span className="mt-2 block text-[11px] font-bold opacity-50">
                            {d.sentenceCount} ayat • {d.lastIndex > 0 ? `sambung ayat ${d.lastIndex + 1}` : "belum mula"} • {new Date(d.updatedAt).toLocaleDateString("ms-MY", { day: "numeric", month: "short" })}
                          </span>
                        </button>
                        <button
                          onClick={async () => { await libraryDB.remove(d.id); if (activeDocId === d.id) setActiveDocId(null); refreshLibrary(); showToast("Padam dari Pustaka."); }}
                          className="rounded-full p-2 opacity-50 hover:opacity-100 hover:bg-red-500/10 active:scale-90"
                          aria-label="Padam"
                        >
                          <Trash2 className="h-4 w-4" />
                        </button>
                      </div>
                      <div className="mt-2.5 flex items-center gap-2">
                        <div className="h-1.5 flex-1 overflow-hidden rounded-full bg-black/10 dark:bg-white/10">
                          <div className="h-full rounded-full bg-[#9a3b26] transition-all" style={{ width: `${pct}%` }} />
                        </div>
                        <span className="text-[11px] font-extrabold opacity-60">{pct}%</span>
                        <button onClick={() => openDoc(d)} className="rounded-full bg-[#1c1917] dark:bg-[#f7f3ea] dark:text-[#1c1917] px-4 py-1.5 text-[12px] font-bold text-[#f7f3ea] active:scale-95">
                          {d.lastIndex > 0 ? "Sambung" : "Buka"}
                        </button>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
            <p className="mt-4 px-1 text-[11.5px] opacity-55 font-medium leading-relaxed">
              Semua dokumen simpan dalam IndexedDB — dalam browser phone korang je. Clear site data = hilang. Takde server, takde akaun.
            </p>
          </section>
        )}

        {/* about strip */}
        <footer className="mt-8 rounded-3xl bg-[#1c1917] text-[#f7f3ea] dark:bg-[#f7f3ea] dark:text-[#1c1917] p-5">
          <div className="flex items-center gap-2">
            <Sparkle className="h-4 w-4" />
            <p className="text-[13px] font-extrabold">Kenapa SuaraBaca lain?</p>
          </div>
          <ul className="mt-2 space-y-1.5 text-[12.5px] leading-relaxed opacity-80 font-medium">
            <li>• 100% free — guna Web Speech API, takde bil API, takde login.</li>
            <li>• Potong teks jadi ayat pendek — Chrome tak semput tengah jalan.</li>
            <li>• Pause = ingat nombor ayat & start balik (pause() browser tak boleh harap).</li>
            <li>• Kamus tukar sebutan je — ejaan asal kekal untuk disleksia & rujukan.</li>
          </ul>
          <p className="mt-3 text-[11px] opacity-60 font-medium leading-relaxed">
            Status test: developer tak dapat test atas Chrome Android, Safari iPhone & Edge desktop buat masa ni — kalau suara pelik, cuba tukar suara lain dalam setting. Report bug dialu-alukan 🙏
          </p>
        </footer>
      </main>

      {/* ------------------------------ sticky player ------------------------------ */}
      {sentences.length > 0 && tab === "baca" && (
        <div className="fixed inset-x-0 bottom-0 z-40">
          <div className="mx-auto max-w-3xl px-3 player-safe">
            <div className="overflow-hidden rounded-3xl border border-[#e2d9c6] dark:border-[#2e2821] bg-[#fffefb]/95 dark:bg-[#1e1a15]/95 shadow-[0_-8px_40px_-12px_rgba(0,0,0,0.35)] backdrop-blur-lg">
              {/* progress */}
              <div className="relative h-1.5 bg-black/10 dark:bg-white/10">
                <div className="absolute inset-y-0 left-0 bg-[#9a3b26] dark:bg-[#e8a87c] transition-all" style={{ width: `${progress}%` }} />
              </div>
              <div className="px-4 pt-2.5">
                <div className="flex items-center gap-2 text-[11.5px] font-bold">
                  <span className="truncate opacity-70 flex-1">Ayat {Math.min(currentIdx + 1, sentences.length)}/{sentences.length} • {status === "playing" ? "tengah baca…" : status === "paused" ? "pause" : "ready"}</span>
                  <span className="flex items-center gap-1 opacity-70 shrink-0"><Clock3 className="h-3.5 w-3.5" />~{fmtTime(secsLeft)} lagi</span>
                  {(sleepMins !== null || sleepEndDoc) && (
                    <span className="flex shrink-0 items-center gap-1 rounded-full bg-[#2d4a3e] px-2 py-0.5 text-[10.5px] font-extrabold text-white">
                      <Timer className="h-3 w-3" />{sleepEndDoc && sleepMins === null ? "habis bab" : fmtTime(sleepLeft)}
                    </span>
                  )}
                </div>
              </div>
              <div className="flex items-center gap-1.5 px-3 pb-3 pt-1.5">
                <button
                  onClick={() => jumpTo(Math.max(0, currentIdx - 1))}
                  aria-label="Ayat sebelum"
                  className="flex h-[52px] w-[52px] shrink-0 items-center justify-center rounded-full active:scale-90 active:bg-black/5 dark:active:bg-white/10"
                >
                  <SkipBack className="h-6 w-6" fill="currentColor" />
                </button>
                <button
                  onClick={togglePlay}
                  aria-label={status === "playing" ? "Pause" : "Play"}
                  className="flex h-[68px] w-[68px] shrink-0 items-center justify-center rounded-full bg-[#9a3b26] text-white shadow-[0_10px_24px_-8px_rgba(154,59,38,0.8)] active:scale-90 transition"
                >
                  {status === "playing" ? <Pause className="h-8 w-8" fill="currentColor" /> : <Play className="ml-1 h-8 w-8" fill="currentColor" />}
                </button>
                <button
                  onClick={() => jumpTo(Math.min(sentences.length - 1, currentIdx + 1))}
                  aria-label="Ayat selepas"
                  className="flex h-[52px] w-[52px] shrink-0 items-center justify-center rounded-full active:scale-90 active:bg-black/5 dark:active:bg-white/10"
                >
                  <SkipForward className="h-6 w-6" fill="currentColor" />
                </button>
                <div className="mx-1 h-10 w-px bg-black/10 dark:bg-white/10 shrink-0" />
                <button
                  onClick={stopAllToTop}
                  aria-label="Stop"
                  className="flex h-[48px] w-[48px] shrink-0 items-center justify-center rounded-full border border-[#e2d9c6] dark:border-white/15 active:scale-90"
                >
                  <Square className="h-[18px] w-[18px]" fill="currentColor" />
                </button>
                <button
                  onClick={() => setShowSleep(true)}
                  aria-label="Sleep timer"
                  className={cn(
                    "flex h-[48px] min-w-[48px] shrink-0 items-center justify-center gap-1 rounded-full border px-2 active:scale-90",
                    (sleepMins !== null || sleepEndDoc) ? "bg-[#2d4a3e] text-white border-[#2d4a3e]" : "border-[#e2d9c6] dark:border-white/15"
                  )}
                >
                  <Timer className="h-[18px] w-[18px]" />
                  {(sleepMins !== null) && <span className="pr-1 text-[12px] font-extrabold">{sleepMins}m</span>}
                </button>
                <button
                  onClick={() => setShowVoices(true)}
                  className="ml-auto flex h-[48px] shrink-0 items-center gap-1.5 rounded-full bg-[#1c1917] dark:bg-[#f7f3ea] dark:text-[#1c1917] px-4 text-[#f7f3ea] active:scale-95"
                  aria-label="Laju & suara"
                >
                  <Volume2 className="h-[18px] w-[18px]" />
                  <span className="text-[13px] font-extrabold">{prefs.rate.toFixed(2).replace(/0$/, "")}x</span>
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* ------------------------------ voice sheet ------------------------------ */}
      {showVoices && (
        <Sheet onClose={() => setShowVoices(false)} title="Suara & Laju">
          <div className="space-y-4">
            {!voicesReady && (
              <div className="rounded-2xl bg-amber-100/70 dark:bg-amber-900/30 p-3.5 text-[12.5px] font-semibold leading-relaxed">
                Tengah load suara… kat Chrome/Android senarai lambat keluar (voiceschanged). Tunggu 2–3 saat, tutup & buka balik sheet ni.
              </div>
            )}
            <div>
              <div className="mb-2 text-[12px] font-extrabold uppercase tracking-widest opacity-50">Tone — 1 tap tukar feel</div>
              <div className="grid grid-cols-2 gap-2">
                {TONES.map((t) => (
                  <button
                    key={t.id}
                    onClick={() => applyTone(t)}
                    className={cn(
                      "rounded-2xl border p-3 text-left active:scale-[0.98]",
                      activeTone === t.id ? "border-[#9a3b26] bg-[#9a3b26]/10 dark:border-[#e8a87c] dark:bg-[#e8a87c]/10" : "border-[#e2d9c6] dark:border-white/10"
                    )}
                  >
                    <span className="text-[16px]">{t.icon}</span>
                    <span className="block text-[13px] font-extrabold">{t.name} {activeTone === t.id && <Check className="inline h-3.5 w-3.5" />}</span>
                    <span className="block text-[11px] opacity-60 font-semibold">{t.rate}x • pitch {t.pitch} • {t.desc}</span>
                  </button>
                ))}
              </div>
            </div>

            <div className="grid gap-3 rounded-2xl bg-black/[0.03] dark:bg-white/5 p-4">
              <SliderRow label="Laju" value={prefs.rate} min={0.5} max={2} step={0.05} display={`${prefs.rate.toFixed(2)}x`}
                onChange={(v) => { setPrefs((p) => ({ ...p, rate: v })); setActiveTone("custom"); if (statusRef.current === "playing") speakFrom(idxRef.current); }} />
              <SliderRow label="Nada (pitch)" value={prefs.pitch} min={0.5} max={2} step={0.05} display={prefs.pitch.toFixed(2)}
                onChange={(v) => { setPrefs((p) => ({ ...p, pitch: v })); setActiveTone("custom"); if (statusRef.current === "playing") speakFrom(idxRef.current); }} />
              <SliderRow label="Volume" value={prefs.volume} min={0} max={1} step={0.05} display={Math.round(prefs.volume * 100) + "%"}
                onChange={(v) => setPrefs((p) => ({ ...p, volume: v }))} />
            </div>

            <div>
              <div className="mb-2 flex items-center justify-between">
                <span className="text-[12px] font-extrabold uppercase tracking-widest opacity-50">Pilih suara ({filteredVoices.length})</span>
                <span className="text-[11px] font-bold opacity-50">Ikut device korang</span>
              </div>
              <div className="relative mb-2">
                <Search className="absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 opacity-40" />
                <input
                  value={voiceQuery}
                  onChange={(e) => setVoiceQuery(e.target.value)}
                  placeholder="Cari: google, samantha, damayanti…"
                  className="w-full rounded-2xl border border-[#e2d9c6] dark:border-white/10 bg-transparent pl-10 pr-4 py-2.5 text-[13.5px] font-semibold outline-none focus:border-[#9a3b26]"
                />
              </div>
              <div className="mb-2 flex gap-1.5 overflow-x-auto nice-scroll pb-1">
                {([
                  { id: "all", label: `Semua (${voices.length})` },
                  { id: "ms", label: `Melayu (${msCount})` },
                  { id: "en", label: `English (${enCount})` },
                  { id: "id", label: `Indo (${idCount})` },
                  { id: "other", label: "Lain" },
                ] as { id: string; label: string }[]).map((f) => (
                  <button
                    key={f.id}
                    onClick={() => setPrefs((p) => ({ ...p, langFilter: f.id }))}
                    className={cn(
                      "shrink-0 rounded-full px-3.5 py-1.5 text-[12px] font-bold active:scale-95",
                      prefs.langFilter === f.id ? "bg-[#1c1917] text-[#f7f3ea] dark:bg-[#f7f3ea] dark:text-[#1c1917]" : "bg-black/5 dark:bg-white/10"
                    )}
                  >
                    {f.label}
                  </button>
                ))}
              </div>
              <div className="nice-scroll max-h-[320px] space-y-1.5 overflow-y-auto pr-1">
                {filteredVoices.map((v) => {
                  const sel = v.voiceURI === (currentVoice?.voiceURI ?? prefs.voiceURI);
                  return (
                    <div key={v.voiceURI} className={cn("flex items-center gap-2.5 rounded-2xl border p-2.5", sel ? "border-[#9a3b26] bg-[#9a3b26]/[0.07]" : "border-[#e2d9c6] dark:border-white/10")}>
                      <button onClick={() => { setPrefs((p) => ({ ...p, voiceURI: v.voiceURI })); }} className="min-w-0 flex-1 text-left">
                        <span className="flex items-center gap-1.5">
                          <span className="truncate text-[13.5px] font-extrabold">{v.name}</span>
                          {sel && <Check className="h-4 w-4 shrink-0 text-[#9a3b26]" />}
                        </span>
                        <span className="mt-0.5 flex flex-wrap items-center gap-1">
                          <Badge>{langBadge(v.lang)}</Badge>
                          <Badge>{v.lang}</Badge>
                          <Badge>{v.localService ? "Offline" : "Online"}</Badge>
                          {voiceScore(v) <= 1.5 && <Badge hot>★ Sesuai Melayu</Badge>}
                        </span>
                      </button>
                      <button onClick={() => testVoice(v)} className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-black/5 dark:bg-white/10 active:scale-90" aria-label={`Test ${v.name}`}>
                        <Play className="ml-0.5 h-4 w-4" fill="currentColor" />
                      </button>
                    </div>
                  );
                })}
                {!filteredVoices.length && (
                  <div className="rounded-2xl border border-dashed border-[#e2d9c6] dark:border-white/10 p-6 text-center text-[13px] font-semibold opacity-60">
                    Tak jumpa suara tu. Cuba keyword lain / tukar filter bahasa.
                  </div>
                )}
              </div>
              <p className="mt-2 text-[11px] font-medium opacity-55 leading-relaxed">Tips: kat Android install “Google Text-to-Speech” & download suara Melayu (ms-MY) — pastu suara sedap & boleh offline. Kat iPhone: Settings → Accessibility → Spoken Content → Voices.</p>
            </div>
          </div>
        </Sheet>
      )}

      {/* ------------------------------ dict sheet ------------------------------ */}
      {showDict && (
        <Sheet onClose={() => setShowDict(false)} title="Kamus Shortform">
          <DictEditor
            dict={dict}
            onChange={setDict}
            enabled={prefs.dictOn}
            onToggle={(v) => setPrefs((p) => ({ ...p, dictOn: v }))}
            sample={text}
          />
        </Sheet>
      )}

      {/* ------------------------------ sleep sheet ----------------------------- */}
      {showSleep && (
        <Sheet onClose={() => setShowSleep(false)} title="Sleep Timer 😴">
          <div className="grid grid-cols-3 gap-2">
            {[5, 10, 15, 30, 45, 60].map((m) => (
              <button
                key={m}
                onClick={() => { setSleepMins(m); setSleepEndDoc(false); setShowSleep(false); showToast(`Sleep timer ${m} minit ON`); }}
                className={cn("rounded-2xl border p-3.5 text-center active:scale-95", sleepMins === m ? "border-[#2d4a3e] bg-[#2d4a3e] text-white" : "border-[#e2d9c6] dark:border-white/10")}
              >
                <span className="block text-[18px] font-extrabold">{m}</span>
                <span className="block text-[11px] font-bold opacity-60">minit</span>
              </button>
            ))}
          </div>
          <button
            onClick={() => { setSleepEndDoc(true); setSleepMins(null); setShowSleep(false); showToast("Akan berhenti bila habis bab ✓"); }}
            className={cn("mt-2 w-full rounded-2xl border p-3.5 text-[13.5px] font-extrabold active:scale-[0.99]", sleepEndDoc ? "border-[#2d4a3e] bg-[#2d4a3e] text-white" : "border-[#e2d9c6] dark:border-white/10")}
          >
            Berhenti bila habis bab 📖
          </button>
          {(sleepMins !== null || sleepEndDoc) && (
            <button
              onClick={() => { setSleepMins(null); setSleepEndDoc(false); setShowSleep(false); }}
              className="mt-2 w-full rounded-2xl bg-red-500/10 p-3.5 text-[13.5px] font-extrabold text-red-600 dark:text-red-400 active:scale-[0.99]"
            >
              Off kan timer
            </button>
          )}
          <p className="mt-3 text-[11.5px] opacity-60 font-medium leading-relaxed">Phone akan stop baca bila timer habis. Nota: kalau screen off, sesetengah phone stop awal sendiri (tu limit browser, bukan bug app).</p>
        </Sheet>
      )}

      {/* -------------------------------- help ---------------------------------- */}
      {showHelp && (
        <Sheet onClose={() => setShowHelp(false)} title="Macam mana guna?">
          <div className="space-y-3 text-[13.5px] leading-relaxed font-medium">
            <HelpRow n="1" t="Tampal / upload" d="Paste teks, atau upload TXT / PDF / DOCX. Snap gambar nota → OCR akan taipkan untuk korang." />
            <HelpRow n="2" t="Pilih suara & tone" d="Buka Suara & Laju — prioriti ms-MY, English, pastu id-ID. Try tone Cerita Malam untuk novel, Berita untuk artikel." />
            <HelpRow n="3" t="Play & tap ayat" d="Ayat tengah baca akan highlight kuning. Tap mana-mana ayat untuk lompat. Pause ingat posisi — tutup app pun sambung balik." />
            <HelpRow n="4" t="Kamus shortform" d="Teks 'yg nk tu' akan dibaca 'yang nak itu', tapi ejaan skrin kekal. Boleh tambah kamus sendiri (cth: sk = sekolah)." />
            <HelpRow n="5" t="Pustaka & sleep" d="Save bacaan dalam Pustaka (IndexedDB, dalam phone je). Set sleep timer kalau dengar sebelum tidur." />
            <div className="rounded-2xl bg-black/[0.03] dark:bg-white/5 p-4 text-[12px] opacity-80">
              <p className="font-extrabold mb-1">Jujur cakap (limit Web Speech API):</p>
              <p>• Tak boleh download MP3 — browser tak bagi.<br />• Screen-off playback tak guarantee, ikut phone.<br />• Kualiti suara 100% ikut device. Tak sedap? Install voice Google / tukar suara lain.</p>
            </div>
            <div className="rounded-2xl bg-black/[0.03] dark:bg-white/5 p-4 text-[12px] opacity-80">
              <p className="font-extrabold mb-1">PWA — install macam app:</p>
              <p>Chrome Android: menu ⋮ → Add to Home screen / Install. iPhone Safari: Share → Add to Home Screen.</p>
            </div>
          </div>
        </Sheet>
      )}

      {/* file loading overlay */}
      {fileJob && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-6 backdrop-blur-sm">
          <div className="w-full max-w-xs rounded-3xl bg-[#fffefb] dark:bg-[#1e1a15] p-6 text-center shadow-2xl">
            <FileUp className="pulse-soft mx-auto h-8 w-8 text-[#9a3b26]" />
            <p className="mt-3 truncate text-[14px] font-extrabold">{fileJob.name}</p>
            <p className="mt-1 text-[12px] font-semibold opacity-60">{fileJob.label}</p>
            <div className="mt-3 h-2 overflow-hidden rounded-full bg-black/10 dark:bg-white/10">
              <div className="h-full rounded-full bg-[#9a3b26] transition-all" style={{ width: `${fileJob.pct}%` }} />
            </div>
            <p className="mt-2 text-[12px] font-extrabold">{fileJob.pct}%</p>
          </div>
        </div>
      )}

      {/* toast */}
      {toast && (
        <div className="fixed inset-x-0 bottom-28 z-50 flex justify-center px-6 pointer-events-none">
          <div className="rise rounded-full bg-[#1c1917] dark:bg-[#f7f3ea] dark:text-[#1c1917] px-5 py-3 text-[13px] font-bold text-[#f7f3ea] shadow-2xl max-w-full truncate">
            {toast}
          </div>
        </div>
      )}
      </div>
    </div>
  );
}

/* --------------------------------- pieces --------------------------------- */
function Sheet({ children, onClose, title }: { children: React.ReactNode; onClose: () => void; title: string }) {
  useEffect(() => {
    const h = (e: KeyboardEvent) => { if (e.key === "Escape") onClose(); };
    window.addEventListener("keydown", h);
    document.body.style.overflow = "hidden";
    return () => { window.removeEventListener("keydown", h); document.body.style.overflow = ""; };
  }, [onClose]);
  return (
    <div className="fixed inset-0 z-50 flex items-end sm:items-center justify-center" role="dialog" aria-modal="true">
      <div className="absolute inset-0 bg-black/50 backdrop-blur-[2px]" onClick={onClose} />
      <div className="rise relative flex max-h-[92dvh] w-full max-w-lg flex-col overflow-hidden rounded-t-[28px] sm:rounded-[28px] bg-[#fffefb] dark:bg-[#1e1a15] shadow-2xl">
        <div className="flex items-center gap-3 border-b border-black/5 dark:border-white/10 px-5 py-4">
          <h2 className="font-display flex-1 text-[18px] font-bold">{title}</h2>
          <button onClick={onClose} aria-label="Tutup" className="flex h-9 w-9 items-center justify-center rounded-full bg-black/5 dark:bg-white/10 active:scale-90">
            <X className="h-[18px] w-[18px]" />
          </button>
        </div>
        <div className="nice-scroll overflow-y-auto px-5 py-4">{children}</div>
      </div>
    </div>
  );
}

function Badge({ children, hot }: { children: React.ReactNode; hot?: boolean }) {
  return (
    <span className={cn(
      "rounded-full px-2 py-0.5 text-[10px] font-extrabold",
      hot ? "bg-[#9a3b26] text-white" : "bg-black/[0.06] dark:bg-white/10 opacity-80"
    )}>
      {children}
    </span>
  );
}

function SliderRow({ label, value, min, max, step, display, onChange }: { label: string; value: number; min: number; max: number; step: number; display: string; onChange: (v: number) => void }) {
  const fill = ((value - min) / (max - min)) * 100;
  return (
    <label className="block">
      <span className="mb-1 flex items-center justify-between text-[12.5px] font-extrabold">
        {label} <span className="rounded-full bg-[#1c1917] dark:bg-[#f7f3ea] dark:text-[#1c1917] px-2.5 py-0.5 text-[11px] text-[#f7f3ea]">{display}</span>
      </span>
      <input
        type="range" min={min} max={max} step={step} value={value}
        onChange={(e) => onChange(Number(e.target.value))}
        className="chunky" style={{ ["--fill" as string]: `${fill}%` }}
      />
      <span className="flex justify-between text-[10px] font-bold opacity-40"><span>{min}x</span><span>{max}x</span></span>
    </label>
  );
}

function HelpRow({ n, t, d }: { n: string; t: string; d: string }) {
  return (
    <div className="flex gap-3 rounded-2xl border border-black/5 dark:border-white/10 p-3.5">
      <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-[#9a3b26] text-[13px] font-extrabold text-white">{n}</span>
      <span><span className="block text-[13.5px] font-extrabold">{t}</span><span className="block text-[12.5px] opacity-70">{d}</span></span>
    </div>
  );
}

function DictEditor({ dict, onChange, enabled, onToggle, sample }: { dict: Dict; onChange: (d: Dict) => void; enabled: boolean; onToggle: (v: boolean) => void; sample: string }) {
  const [k, setK] = useState("");
  const [v, setV] = useState("");
  const entries = Object.entries(dict).sort((a, b) => a[0].localeCompare(b[0]));

  // live preview: first sentence that changes
  const preview = (() => {
    if (!sample.trim()) return null;
    const first = sample.split(/(?<=[.!?])\s+/)[0]?.slice(0, 120) ?? "";
    if (!first) return null;
    const spoken = applyDictionary(first, dict);
    if (spoken === first) return null;
    return { first, spoken };
  })();

  return (
    <div className="space-y-3">
      <button
        onClick={() => onToggle(!enabled)}
        className={cn("flex w-full items-center gap-3 rounded-2xl p-4 text-left active:scale-[0.99]", enabled ? "bg-[#2d4a3e] text-white" : "bg-black/5 dark:bg-white/10")}
      >
        <Languages className="h-5 w-5 shrink-0" />
        <span className="flex-1 text-[13.5px] font-extrabold">{enabled ? "Kamus ON — sebutan ditukar" : "Kamus OFF — baca sebijik ejaan"}</span>
        <span className={cn("relative h-7 w-12 shrink-0 rounded-full transition", enabled ? "bg-white/25" : "bg-black/15 dark:bg-white/15")}>
          <span className={cn("absolute top-1 h-5 w-5 rounded-full bg-white shadow transition-all", enabled ? "left-6" : "left-1")} />
        </span>
      </button>

      {preview && enabled && (
        <div className="rounded-2xl border border-[#9a3b26]/30 bg-[#9a3b26]/[0.06] p-3.5 text-[12.5px] leading-relaxed">
          <p className="font-extrabold text-[11px] uppercase tracking-widest opacity-60 mb-1">Preview sebutan</p>
          <p className="opacity-70 line-through decoration-red-400">“{preview.first}…”</p>
          <p className="font-bold mt-1">Dibaca: “{preview.spoken}…”</p>
        </div>
      )}

      <div className="flex gap-2">
        <input value={k} onChange={(e) => setK(e.target.value)} placeholder="short (cth: sk)" className="w-1/3 rounded-xl border border-[#e2d9c6] dark:border-white/10 bg-transparent px-3 py-2.5 text-[13px] font-bold outline-none focus:border-[#9a3b26]" />
        <input value={v} onChange={(e) => setV(e.target.value)} placeholder="sebutan penuh (cth: sekolah)" className="flex-1 rounded-xl border border-[#e2d9c6] dark:border-white/10 bg-transparent px-3 py-2.5 text-[13px] font-bold outline-none focus:border-[#9a3b26]" />
        <button
          onClick={() => {
            const key = k.trim().toLowerCase(); const val = v.trim();
            if (!key || !val) return;
            onChange(cleanDict({ ...dict, [key]: val }));
            setK(""); setV("");
          }}
          className="flex h-[42px] w-[42px] shrink-0 items-center justify-center rounded-xl bg-[#9a3b26] text-white active:scale-90"
          aria-label="Tambah"
        >
          <Plus className="h-5 w-5" />
        </button>
      </div>

      <div className="nice-scroll max-h-[300px] space-y-1.5 overflow-y-auto">
        {entries.map(([key, val]) => (
          <div key={key} className="flex items-center gap-2 rounded-xl bg-black/[0.03] dark:bg-white/5 px-3 py-2">
            <span className="rounded-lg bg-[#1c1917] dark:bg-[#f7f3ea] dark:text-[#1c1917] px-2 py-1 text-[12px] font-extrabold text-[#f7f3ea]">{key}</span>
            <span className="text-[12px] opacity-40">→</span>
            <span className="flex-1 text-[13px] font-bold">{val}</span>
            <button onClick={() => { const n = { ...dict }; delete n[key]; onChange(n); }} className="rounded-full p-1.5 opacity-50 hover:opacity-100 hover:bg-red-500/10" aria-label={`Padam ${key}`}>
              <X className="h-4 w-4" />
            </button>
          </div>
        ))}
        {!entries.length && <p className="p-4 text-center text-[13px] opacity-60 font-semibold">Kamus kosong — tambah sendiri.</p>}
      </div>
      <button
        onClick={() => onChange(DEFAULT_DICT)}
        className="w-full rounded-2xl border border-dashed border-[#e2d9c6] dark:border-white/15 p-3 text-[12.5px] font-bold opacity-70 active:scale-[0.99]"
      >
        Reset ke default Melayu (yg, nk, tu…)
      </button>
      <p className="text-[11px] opacity-55 font-medium leading-relaxed">Nota: kamus tukar <b>sebutan je</b> — teks kat skrin kekal asal. Matching ikut sempadan perkataan, jadi “syang” takkan jadi “sayang” tersilap.</p>
    </div>
  );
}

interface BeforeInstallPromptEvent extends Event {
  prompt: () => Promise<void>;
}
