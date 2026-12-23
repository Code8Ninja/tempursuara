export interface DocRecord {
  id: string;
  title: string;
  text: string;
  createdAt: number;
  updatedAt: number;
  lastIndex: number;
  sentenceCount: number;
}

const DB_NAME = "suarabaca-db";
const STORE = "docs";

function openDB(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, 1);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(STORE)) {
        const st = db.createObjectStore(STORE, { keyPath: "id" });
        st.createIndex("updatedAt", "updatedAt", { unique: false });
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

function tx<T>(mode: IDBTransactionMode, fn: (store: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  return openDB().then(
    (db) =>
      new Promise<T>((resolve, reject) => {
        const t = db.transaction(STORE, mode);
        const store = t.objectStore(STORE);
        let req: IDBRequest<T>;
        try { req = fn(store); } catch (e) { db.close(); reject(e); return; }
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => reject(req.error);
        t.oncomplete = () => db.close();
        t.onerror = () => { db.close(); reject(t.error); };
      })
  );
}

export const libraryDB = {
  async list(): Promise<DocRecord[]> {
    try {
      const all = await tx<DocRecord[]>("readonly", (s) => s.getAll() as unknown as IDBRequest<DocRecord[]>);
      const arr = (all ?? []) as DocRecord[];
      return [...arr].sort((a, b) => b.updatedAt - a.updatedAt);
    } catch {
      return [];
    }
  },
  async save(doc: DocRecord): Promise<void> {
    await tx("readwrite", (s) => s.put(doc));
  },
  async remove(id: string): Promise<void> {
    await tx("readwrite", (s) => s.delete(id));
  },
  async clear(): Promise<void> {
    await tx("readwrite", (s) => s.clear());
  },
};

// ---- prefs in localStorage ----
export interface Prefs {
  voiceURI: string;
  rate: number;
  pitch: number;
  volume: number;
  theme: "light" | "dark";
  fontSize: number;
  dyslexia: boolean;
  roomy: boolean;
  dictOn: boolean;
  langFilter: string;
}

export const PREF_KEY = "suarabaca-prefs-v1";
export const TEXT_KEY = "suarabaca-text-v1";
export const IDX_KEY = "suarabaca-idx-v1";
export const TITLE_KEY = "suarabaca-title-v1";
export const DICT_KEY = "suarabaca-dict-v1";

export const defaultPrefs: Prefs = {
  voiceURI: "",
  rate: 1,
  pitch: 1,
  volume: 1,
  theme: "light",
  fontSize: 19,
  dyslexia: false,
  roomy: true,
  dictOn: true,
  langFilter: "all",
};

export function loadPrefs(): Prefs {
  try {
    const raw = localStorage.getItem(PREF_KEY);
    if (!raw) return defaultPrefs;
    return { ...defaultPrefs, ...JSON.parse(raw) };
  } catch { return defaultPrefs; }
}
export function savePrefs(p: Prefs) {
  try { localStorage.setItem(PREF_KEY, JSON.stringify(p)); } catch { /* ignore */ }
}
