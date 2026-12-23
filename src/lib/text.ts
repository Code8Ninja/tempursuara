export interface Sentence {
  id: number;
  original: string;
  spoken: string;
  para: number;
}

export type Dict = Record<string, string>;

export const DEFAULT_DICT: Dict = {
  yg: "yang",
  nk: "nak",
  tu: "itu",
  ni: "ini",
  utk: "untuk",
  dgn: "dengan",
  bkn: "bukan",
  sbb: "sebab",
  sgt: "sangat",
  jgk: "juga",
  tp: "tapi",
  tpi: "tapi",
  kpd: "kepada",
  dlm: "dalam",
  blm: "belum",
  dah: "sudah",
  dh: "dah",
  nk2: "nak",
  skejap: "sekejap",
  kjap: "sekejap",
  citer: "cerita",
  cter: "cerita",
  mmg: "memang",
  x: "tak",
  takyah: "tak payah",
  boleh2: "boleh boleh",
  org: "orang",
  brg: "barang",
  skrg: "sekarang",
  skrg2: "sekarang",
  cam: "macam",
  cm: "macam",
  pe: "apa",
  ape: "apa",
  nape: "kenapa",
  knape: "kenapa",
  npe: "kenapa",
  psal: "pasal",
  fasal: "pasal",
  jom: "jom",
  nnti: "nanti",
  nti: "nanti",
  jp: "jap",
  jap: "sekejap",
};

export function cleanDict(raw: Dict): Dict {
  const out: Dict = {};
  for (const [k, v] of Object.entries(raw)) {
    const key = k.trim().toLowerCase();
    const val = v.trim();
    if (!key || !val) continue;
    if (key === val.toLowerCase()) continue;
    out[key] = val;
  }
  return out;
}

/** Apply dictionary for pronunciation only — word-boundary, case aware */
export function applyDictionary(text: string, dict: Dict): string {
  const keys = Object.keys(dict).sort((a, b) => b.length - a.length);
  if (!keys.length) return text;
  let out = text;
  for (const k of keys) {
    const v = dict[k];
    // escape regex
    const ek = k.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    // word boundary; also handle single letter like "x" strictly
    const re = new RegExp(`(^|[^\\p{L}\\p{N}_])(${ek})(?=[^\\p{L}\\p{N}_]|$)`, "giu");
    out = out.replace(re, (_m, pre: string, word: string) => {
      let rep = v;
      if (word.length > 1 && word === word.toUpperCase()) rep = v.toUpperCase();
      else if (word[0] === word[0]?.toUpperCase()) rep = v.charAt(0).toUpperCase() + v.slice(1);
      return pre + rep;
    });
  }
  return out;
}

/** Split long text into short sentences — Chrome-safe chunks (~180 chars max) */
export function splitSentences(fullText: string, dict: Dict, dictOn: boolean): Sentence[] {
  const text = fullText.replace(/\r\n/g, "\n").replace(/[ \t]+/g, " ").trim();
  if (!text) return [];
  const paras = text.split(/\n+/);
  const out: Sentence[] = [];
  let id = 0;

  const splitOnePara = (para: string): string[] => {
    // Use Intl.Segmenter when available for proper sentence boundaries
    let pieces: string[] = [];
    try {
      const Seg = (Intl as unknown as { Segmenter?: new (l: string, o?: object) => { segment(s: string): Iterable<{ segment: string }> } }).Segmenter;
      if (Seg) {
        const seg = new Seg("ms-MY", { granularity: "sentence" });
        for (const s of seg.segment(para)) {
          const t = s.segment.trim();
          if (t) pieces.push(t);
        }
      }
    } catch { /* fallback below */ }
    if (!pieces.length) {
      // fallback regex: split on . ! ? … + Malay-friendly
      pieces = para.match(/[^.!?…\n]+[.!?…]+["'”’)\]]*|\S[^.!?…]*$/g)?.map((s) => s.trim()).filter(Boolean) ?? [para.trim()];
    }
    // Further chunk long sentences at commas / conjunctions so Chrome doesn't cut off
    const MAX = 200;
    const final: string[] = [];
    for (const p of pieces) {
      if (p.length <= MAX) { final.push(p); continue; }
      // split at , ; : — / dan / tetapi / kerana / supaya / lalu
      const subs = p.split(/(?<=[,;:—–])\s+|\s+(?=(?:dan|atau|tetapi|tapi|kerana|sebab|supaya|lalu|kemudian|sambil|manakala)\s+)/i);
      let buf = "";
      for (const s of subs) {
        if ((buf + " " + s).trim().length <= MAX) buf = (buf + " " + s).trim();
        else {
          if (buf) final.push(buf);
          if (s.length <= MAX) buf = s.trim();
          else {
            // hard cut by words
            const words = s.split(/\s+/);
            buf = "";
            for (const w of words) {
              if ((buf + " " + w).trim().length <= MAX) buf = (buf + " " + w).trim();
              else { if (buf) final.push(buf); buf = w; }
            }
          }
        }
      }
      if (buf) final.push(buf);
    }
    return final.filter(Boolean);
  };

  paras.forEach((para, pi) => {
    const t = para.trim();
    if (!t) return;
    const parts = splitOnePara(t);
    for (const original of parts) {
      const spoken = dictOn ? applyDictionary(original, dict) : original;
      out.push({ id: id++, original, spoken, para: pi });
    }
  });
  return out;
}

export function readingStats(text: string, sentences: Sentence[], rate: number) {
  const words = (text.trim().match(/\S+/g) || []).length;
  const wpm = 175 * Math.max(0.5, Math.min(2, rate));
  const mins = words / wpm;
  return { words, sentences: sentences.length, mins };
}

export function estimateSecondsLeft(sentences: Sentence[], fromIdx: number, rate: number) {
  let words = 0;
  for (let i = fromIdx; i < sentences.length; i++) {
    words += (sentences[i].spoken.match(/\S+/g) || []).length;
  }
  const wpm = 175 * Math.max(0.5, Math.min(2, rate));
  return Math.round((words / wpm) * 60);
}

export function fmtTime(sec: number) {
  if (!isFinite(sec) || sec < 0) sec = 0;
  const m = Math.floor(sec / 60);
  const s = Math.floor(sec % 60);
  return `${m}:${s.toString().padStart(2, "0")}`;
}
