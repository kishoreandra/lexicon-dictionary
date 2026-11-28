"use strict";
const $ = (id) => document.getElementById(id);
const HISTORY_KEY = "dict-history";
const HISTORY_MAX = 10;
const norm = (s) => s.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().replace(/\s+/g, " ").trim();
let dict = null; // { word: [[pos, ipa, [defs]]] }

// ---------- offline dictionary ----------
async function loadDict() {
  try {
    const res = await fetch("data/dictionary.json");
    dict = (await res.json()).words;
    $("status").textContent = Object.keys(dict).length.toLocaleString() + " words offline";
  } catch {
    dict = {};
    $("status").textContent = "Offline dictionary unavailable";
  }
}

// Try the word, then simple inflection stripping (cats -> cat, running -> run).
function candidates(w) {
  const c = [w];
  if (w.endsWith("ies")) c.push(w.slice(0, -3) + "y");
  if (w.endsWith("es")) c.push(w.slice(0, -2));
  if (w.endsWith("s")) c.push(w.slice(0, -1));
  if (w.endsWith("ed")) c.push(w.slice(0, -2), w.slice(0, -1));
  if (w.endsWith("ing")) c.push(w.slice(0, -3), w.slice(0, -3) + "e");
  if (/(.)\1(ed|ing)$/.test(w)) c.push(w.replace(/(.)\1(ed|ing)$/, "$1"));
  return c;
}

function lookupOffline(word) {
  for (const c of candidates(word)) {
    if (Object.prototype.hasOwnProperty.call(dict, c)) {
      return { word: c, entries: dict[c].map(([pos, ipa, defs]) => ({ pos, ipa, defs })), source: "Wiktionary (offline)" };
    }
  }
  return null;
}

// ---------- online fallback ----------
async function lookupOnline(word) {
  const res = await fetch("https://api.dictionaryapi.dev/api/v2/entries/en/" + encodeURIComponent(word));
  if (res.status === 404) return null;
  if (!res.ok) throw new Error("API " + res.status);
  const data = await res.json();
  const entries = [];
  let ipa = "";
  for (const e of data) {
    ipa = ipa || e.phonetic || (e.phonetics.find((p) => p.text) || {}).text || "";
    for (const m of e.meanings) {
      entries.push({ pos: m.partOfSpeech, ipa, defs: m.definitions.slice(0, 3).map((d) => d.definition) });
    }
  }
  return entries.length ? { word: data[0].word, entries, source: "Free Dictionary API (online)" } : null;
}

// ---------- rendering ----------
function el(tag, cls, text) {
  const n = document.createElement(tag);
  if (cls) n.className = cls;
  if (text != null) n.textContent = text;
  return n;
}

function message(text) {
  $("hero").classList.add("compact");
  const r = $("result");
  r.replaceChildren(el("p", "msg", text));
}

function render(res) {
  $("hero").classList.add("compact");
  const card = el("article", "entry");
  card.append(el("h3", null, res.word));
  const ipa = (res.entries.find((e) => e.ipa) || {}).ipa;
  if (ipa) card.append(el("div", "ipa", ipa));
  if ("speechSynthesis" in window) {
    const actions = el("div", "actions");
    actions.append(
      speakButton("Say word", () => [res.word]),
      speakButton("Read all", () => [res.word, ...res.entries.flatMap((e) => [e.pos, ...e.defs.map((d, i) => `${i + 1}. ${d}`)])])
    );
    card.append(actions);
  }
  for (const e of res.entries) {
    card.append(el("div", "pos", e.pos));
    const ol = el("ol");
    e.defs.forEach((d) => { const li = el("li"); li.append(linkify(d)); ol.append(li); });
    card.append(ol);
  }
  card.append(el("div", "src", "Source: " + res.source));
  $("result").replaceChildren(card);
}

// ---------- suggestions ("did you mean") ----------
let keys = null;
function sortedKeys() { return keys || (keys = Object.keys(dict).sort()); }

function prefixMatches(p, limit) {
  const k = sortedKeys();
  let lo = 0, hi = k.length;
  while (lo < hi) { const m = (lo + hi) >> 1; if (k[m] < p) lo = m + 1; else hi = m; }
  const out = [];
  for (let i = lo; i < k.length && k[i].startsWith(p) && out.length < 200; i++) out.push(k[i]);
  return out.sort((a, b) => a.length - b.length || (a < b ? -1 : 1)).slice(0, limit);
}

// Edit distance counting a swap of adjacent letters as one edit; returns max+1 once it can't be within max.
function dist(a, b, max) {
  if (Math.abs(a.length - b.length) > max) return max + 1;
  let prev2 = null;
  let prev = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    const cur = [i];
    let best = i;
    for (let j = 1; j <= b.length; j++) {
      let v = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
      if (prev2 && i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) v = Math.min(v, prev2[j - 2] + 1);
      cur[j] = v;
      if (v < best) best = v;
    }
    if (best > max) return max + 1;
    prev2 = prev;
    prev = cur;
  }
  return prev[b.length];
}

function suggestions(word) {
  const pre = prefixMatches(word, 8);
  if (pre.length) return pre; // still typing: words that start with it
  const max = word.length <= 4 ? 1 : 2; // otherwise treat as a typo
  const found = [];
  for (const k of sortedKeys()) {
    const d = dist(word, k, max);
    if (d <= max) found.push([d, k[0] === word[0] ? 0 : 1, k]);
  }
  return found.sort((x, y) => x[0] - y[0] || x[1] - y[1] || x[2].length - y[2].length).slice(0, 6).map((x) => x[2]);
}

function showSuggestions(word, list, canSearchOnline) {
  $("hero").classList.add("compact");
  const box = el("div", "msg");
  box.append(el("p", "msg-title", `No exact match for "${word}".`));
  if (list.length) {
    box.append(el("p", "msg-sub", "Are you looking for:"));
    const wrap = el("div", "sugg");
    list.forEach((w) => {
      const b = el("button", "chip", w);
      b.type = "button";
      b.onclick = () => { $("q").value = w; syncClear(); search(w, true); };
      wrap.append(b);
    });
    box.append(wrap);
  }
  if (canSearchOnline) {
    const b = el("button", "link", `Search online for "${word}"`);
    b.type = "button";
    b.onclick = () => search(word, true);
    box.append(b);
  }
  $("result").replaceChildren(box);
}

// ---------- read aloud (device speech synthesis; free, works offline on most devices) ----------
const SPEAKER = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 9v6h4l5 4V5L8 9H4z"/><path d="M16.5 8.5a5 5 0 0 1 0 7"/></svg>';
function speakButton(label, getParts) {
  const b = el("button", "say");
  b.type = "button";
  b.innerHTML = SPEAKER + "<span></span>";
  b.lastChild.textContent = label;
  b.onclick = () => {
    const synth = window.speechSynthesis;
    if (synth.speaking) { synth.cancel(); document.querySelectorAll(".say.on").forEach((n) => n.classList.remove("on")); return; }
    const parts = getParts();
    b.classList.add("on");
    parts.forEach((t, i) => {
      const u = new SpeechSynthesisUtterance(t);
      u.lang = "en-US";
      u.rate = 0.95;
      if (i === parts.length - 1) { u.onend = u.onerror = () => b.classList.remove("on"); }
      synth.speak(u);
    });
  };
  return b;
}

// ---------- history ----------
function getHistory() {
  try { return JSON.parse(localStorage.getItem(HISTORY_KEY)) || []; } catch { return []; }
}
function addHistory(word) {
  const h = [word, ...getHistory().filter((w) => w !== word)].slice(0, HISTORY_MAX);
  try { localStorage.setItem(HISTORY_KEY, JSON.stringify(h)); } catch {}
  renderHistory();
}
function renderHistory() {
  const h = getHistory();
  $("history-wrap").hidden = !h.length;
  $("history").replaceChildren(...h.map((w) => {
    const b = el("button", "chip", w);
    b.type = "button";
    b.onclick = () => { $("q").value = w; syncClear(); search(w, true); };
    return b;
  }));
}

// ---------- search flow ----------
let searchSeq = 0;
// explicit = user pressed Search / picked a chip; auto = fired by the typing pause.
async function search(raw, explicit = false) {
  clearTimeout(debounceTimer);
  const word = norm(raw);
  if (!word) return;
  const seq = ++searchSeq;
  if (!dict) await loadDictPromise;
  let res = lookupOffline(word);
  if (!res) {
    const list = suggestions(word);
    // While typing (auto), show suggestions and only go online if there's nothing close.
    // On an explicit search, always try online first.
    if (!explicit && list.length) return showSuggestions(word, list, navigator.onLine);
    if (!navigator.onLine) return showSuggestions(word, list, false);
    try {
      res = await lookupOnline(word);
    } catch {
      if (seq !== searchSeq) return;
      return showSuggestions(word, list, false);
    }
    if (seq !== searchSeq) return;
    if (!res) return showSuggestions(word, list, false);
  }
  if (seq !== searchSeq) return;
  render(res);
  addHistory(res.word);
}

// Auto-search after the user pauses typing.
const DEBOUNCE_MS = 400;
let debounceTimer;
$("q").addEventListener("input", () => {
  clearTimeout(debounceTimer);
  const v = $("q").value.trim();
  if (v.length >= 2) debounceTimer = setTimeout(() => search(v), DEBOUNCE_MS);
});
// Clear button: appears when there's text; Escape also clears.
function syncClear() { $("x").hidden = !$("q").value; }
function clearSearch() {
  $("q").value = "";
  clearTimeout(debounceTimer);
  searchSeq++;
  if (window.speechSynthesis) speechSynthesis.cancel();
  $("result").replaceChildren();
  $("hero").classList.remove("compact");
  syncClear();
  $("q").focus();
}
$("x").onclick = clearSearch;
$("q").addEventListener("input", syncClear);
$("q").addEventListener("keydown", (e) => { if (e.key === "Escape" && $("q").value) clearSearch(); });
$("search").addEventListener("submit", (e) => { e.preventDefault(); search($("q").value, true); });

// ---------- voice input ----------
const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
if (SR) {
  const mic = $("mic");
  mic.hidden = false;
  mic.onclick = () => {
    const rec = new SR();
    rec.lang = "en-US";
    rec.interimResults = false;
    rec.onstart = () => mic.classList.add("listening");
    rec.onend = () => mic.classList.remove("listening");
    rec.onerror = () => mic.classList.remove("listening");
    rec.onresult = (ev) => {
      const t = ev.results[0][0].transcript.replace(/[.,!?]/g, "").trim().split(/\s+/)[0] || "";
      $("q").value = t;
      syncClear();
      search(t, true);
    };
    rec.start();
  };
}

// ---------- install ----------
let installEvt = null;
const standalone = matchMedia("(display-mode: standalone)").matches || navigator.standalone;
window.addEventListener("beforeinstallprompt", (e) => {
  e.preventDefault();
  installEvt = e;
  if (!standalone) $("install").hidden = false;
});
$("install").onclick = async () => {
  if (!installEvt) return;
  installEvt.prompt();
  await installEvt.userChoice;
  installEvt = null;
  $("install").hidden = true;
};
window.addEventListener("appinstalled", () => { $("install").hidden = true; });
const isIOS = /iphone|ipad|ipod/i.test(navigator.userAgent);
let tipSeen = false;
try { tipSeen = localStorage.getItem("ios-tip") === "1"; } catch {}
if (isIOS && !standalone && !tipSeen) $("ios-tip").hidden = false;
$("ios-close").onclick = () => {
  $("ios-tip").hidden = true;
  try { localStorage.setItem("ios-tip", "1"); } catch {}
};

// ---------- tappable words ----------
const WORD_RE = /[A-Za-z][A-Za-z'’-]*[A-Za-z]|[A-Za-z]/g;
function cleanWord(w) { return w.toLowerCase().replace(/['’]s$/, "").replace(/^[-'’]+|[-'’]+$/g, ""); }

// Turn text into a fragment where every word of 3+ letters is tappable.
// mark(word, index, text) may return extra class names for a word.
function linkify(text, mark) {
  const frag = document.createDocumentFragment();
  let last = 0, m;
  WORD_RE.lastIndex = 0;
  while ((m = WORD_RE.exec(text))) {
    if (m[0].length < 3) continue;
    if (m.index > last) frag.append(text.slice(last, m.index));
    frag.append(el("span", "w " + ((mark && mark(m[0], m.index, text)) || ""), m[0]));
    last = m.index + m[0].length;
  }
  if (last < text.length) frag.append(text.slice(last));
  return frag;
}

async function define(word) {
  await loadDictPromise;
  let res = lookupOffline(word);
  if (!res && navigator.onLine) { try { res = await lookupOnline(word); } catch {} }
  return res;
}

// ---------- word sheet ----------
const sheet = $("sheet");
function closeSheet() { sheet.hidden = true; if (window.speechSynthesis) speechSynthesis.cancel(); }
$("sheet-close").onclick = closeSheet;
sheet.addEventListener("click", (e) => { if (e.target === sheet) closeSheet(); });
document.addEventListener("keydown", (e) => { if (e.key === "Escape" && !sheet.hidden) closeSheet(); });

async function openSheet(raw, ctx = {}) {
  const word = cleanWord(raw);
  const body = $("sheet-body");
  body.replaceChildren(el("h4", null, word), el("p", "msg-sub", "Looking up…"));
  sheet.hidden = false;
  const res = await define(word);
  const out = [];
  if (!res) {
    out.push(el("h4", null, word));
    const list = suggestions(word);
    out.push(el("p", "msg-sub", list.length ? "No exact match. Did you mean:" : navigator.onLine ? "No definition found." : "Not in the offline dictionary, and you're offline."));
    if (list.length) {
      const wrap = el("div", "sugg");
      list.forEach((w) => { const b = el("button", "chip", w); b.type = "button"; b.onclick = () => openSheet(w, ctx); wrap.append(b); });
      out.push(wrap);
    }
  } else {
    out.push(el("h4", null, res.word));
    const ipa = (res.entries.find((e) => e.ipa) || {}).ipa;
    if (ipa) out.push(el("div", "ipa", ipa));
    res.entries.slice(0, 3).forEach((e) => {
      out.push(el("div", "pos", e.pos));
      const ol = el("ol");
      e.defs.slice(0, 2).forEach((d) => ol.append(el("li", null, d)));
      out.push(ol);
    });
    const actions = el("div", "actions");
    if ("speechSynthesis" in window) actions.append(speakButton("Say word", () => [res.word]));
    const full = el("button", "say", "Full entry");
    full.type = "button";
    full.onclick = () => { closeSheet(); setView("lookup"); $("q").value = res.word; syncClear(); search(res.word, true); window.scrollTo({ top: 0 }); };
    actions.append(full);
    if (ctx.known) {
      const k = el("button", "say", "I know this word");
      k.type = "button";
      k.onclick = () => { ctx.known(cleanWord(raw)); closeSheet(); };
      actions.append(k);
    }
    out.push(actions);
  }
  body.replaceChildren(...out);
}
$("result").addEventListener("click", (e) => { const w = e.target.closest(".w"); if (w) openSheet(w.textContent); });

// ---------- views ----------
function setView(v) {
  $("view-lookup").hidden = v !== "lookup";
  $("view-scan").hidden = v !== "scan";
  document.querySelectorAll(".tab").forEach((t) => {
    const on = t.dataset.view === v;
    t.classList.toggle("on", on);
    t.setAttribute("aria-selected", on);
  });
}
document.querySelectorAll(".tab").forEach((t) => (t.onclick = () => setView(t.dataset.view)));

// ---------- scan: find the words you'd probably look up ----------
const KNOWN_KEY = "known-words";
function getKnown() { try { return new Set(JSON.parse(localStorage.getItem(KNOWN_KEY)) || []); } catch { return new Set(); } }
function addKnown(w) { const k = getKnown(); k.add(w); try { localStorage.setItem(KNOWN_KEY, JSON.stringify([...k])); } catch {} }

let common = null; // word -> frequency rank (0 = most common)
async function loadCommon() {
  if (common) return;
  common = new Map();
  try {
    (await (await fetch("data/common.txt")).text()).split("\n").forEach((w, i) => w && common.set(w.trim(), i));
  } catch {}
}
const PREFIXES = ["un", "re", "in", "im", "dis", "non", "over", "under", "out", "mis", "pre", "anti", "semi", "sub", "super"];
function baseRank(w) {
  let r = Infinity;
  for (const c of candidates(w)) { const v = common.get(c); if (v !== undefined && v < r) r = v; }
  return r;
}
// Rank of a word, also trying "un+convinced"-style prefixes and "court+house"-style compounds,
// so easy derived words aren't flagged just because the exact form is rare.
function rankOf(w) {
  let r = baseRank(w);
  if (r <= 3000) return r;
  for (const p of PREFIXES) {
    if (w.startsWith(p) && w.length - p.length >= 4) r = Math.min(r, baseRank(w.slice(p.length)));
  }
  if (r > 3000) {
    for (let i = 3; i <= w.length - 3; i++) {
      const a = common.get(w.slice(0, i)), b = common.get(w.slice(i));
      if (a !== undefined && b !== undefined && a < 3000 && b < 3000) { r = Math.min(r, Math.max(a, b)); break; }
    }
  }
  return r;
}

let scanRaw = "";
let scanLevel = 6000;

function renderScan() {
  const known = getKnown();
  let flagged = 0;
  const seen = new Set();
  const box = $("scan-text");
  box.replaceChildren();
  scanRaw
    .replace(/-\s*\n\s*/g, "") // re-join words hyphenated across lines
    .split(/\n\s*\n/)
    .map((p) => p.replace(/\s*\n\s*/g, " ").trim())
    .filter(Boolean)
    .forEach((para) => {
      const p = el("p");
      p.append(linkify(para, (word, idx, text) => {
        const lw = cleanWord(word);
        if (lw.length < 4 || known.has(lw)) return "";
        if (/^[A-Z]/.test(word)) { // capitalised mid-sentence = probably a name
          const before = text.slice(0, idx).trimEnd();
          if (before && !/[.!?:"“”]$/.test(before)) return "";
        }
        if (scanConf) {
          const c = scanConf.get(lw) || 0;
          // weak reads are likely noise; words we can't verify offline need a very confident read
          if (c < 70 || (c < 80 && !lookupOffline(lw))) return "";
        }
        if (rankOf(lw) <= scanLevel) return "";
        if (!seen.has(lw)) { seen.add(lw); flagged++; }
        return "hard";
      }));
      box.append(p);
    });
  $("scan-count").textContent = flagged ? `${flagged} word${flagged === 1 ? "" : "s"} flagged · tap any word` : "Nothing flagged. Try “Many”.";
  $("scan-controls").hidden = false;
}

let scanConf = null; // word -> OCR confidence (null for pasted text)
async function analyse(text, conf = null) {
  scanRaw = text;
  scanConf = conf;
  $("scan-empty").hidden = true;
  if (conf && (text.match(WORD_RE) || []).filter((w) => w.length >= 3).length < 3) text = ""; // only noise found
  if (!text.trim()) {
    $("scan-text").replaceChildren();
    $("scan-controls").hidden = true;
    $("scan-empty").textContent = "Couldn't find any text. Try a sharper, well-lit photo.";
    $("scan-empty").hidden = false;
    return;
  }
  await Promise.all([loadCommon(), loadDictPromise]);
  renderScan();
}

document.querySelectorAll(".seg button").forEach((b) => (b.onclick = () => {
  document.querySelectorAll(".seg button").forEach((x) => x.classList.toggle("on", x === b));
  scanLevel = Number(b.dataset.lvl);
  if (scanRaw) renderScan();
}));
$("scan-text").addEventListener("click", (e) => {
  const w = e.target.closest(".w");
  if (!w) return;
  openSheet(w.textContent, { known: (k) => { addKnown(k); renderScan(); } });
});

$("paste-toggle").onclick = () => { $("paste-box").hidden = !$("paste-box").hidden; if (!$("paste-box").hidden) $("paste").focus(); };
$("paste-go").onclick = () => analyse($("paste").value);

// OCR: Tesseract, self-hosted under vendor/, downloaded on first scan only
function loadScript(src) {
  return new Promise((res, rej) => { const s = document.createElement("script"); s.src = src; s.onload = res; s.onerror = () => rej(new Error("load " + src)); document.head.append(s); });
}
async function shrink(file, max = 1800) {
  try {
    const bmp = await createImageBitmap(file);
    const k = Math.min(1, max / Math.max(bmp.width, bmp.height));
    const c = document.createElement("canvas");
    c.width = Math.round(bmp.width * k); c.height = Math.round(bmp.height * k);
    const ctx = c.getContext("2d");
    ctx.filter = "grayscale(1) contrast(1.25)";
    ctx.drawImage(bmp, 0, 0, c.width, c.height);
    return await new Promise((r) => c.toBlob(r, "image/png"));
  } catch { return file; }
}
function progress(msg, pct) {
  $("scan-progress").hidden = msg == null;
  if (msg != null) { $("scan-msg").textContent = msg; if (pct != null) $("bar").style.width = pct + "%"; }
}
// Drop OCR noise (page edges, shadows, borders): ignore low-confidence words and junk lines,
// and remember each word's best confidence so weak, unverifiable words aren't flagged.
function cleanOcr(data) {
  const conf = new Map();
  const paras = [];
  for (const para of data.paragraphs || []) {
    const lines = [];
    for (const line of para.lines || []) {
      const ws = (line.words || []).filter((w) => w.confidence >= 50 && /[A-Za-z0-9]/.test(w.text));
      if (!ws.length) continue;
      const mean = ws.reduce((a, w) => a + w.confidence, 0) / ws.length;
      // A real line has a mostly-confident read and at least one proper word (3+ letters with a vowel)
      const wordish = ws.some((w) => /^[^A-Za-z]*[A-Za-z']{3,}[^A-Za-z]*$/.test(w.text) && /[aeiouy]/i.test(w.text) && w.confidence >= 70);
      if (mean < 65 || !wordish) continue;
      ws.forEach((w) => {
        for (const tok of w.text.match(WORD_RE) || []) {
          const k = cleanWord(tok);
          conf.set(k, Math.max(conf.get(k) || 0, w.confidence));
        }
      });
      lines.push(ws.map((w) => w.text).join(" "));
    }
    if (lines.length) paras.push(lines.join("\n"));
  }
  return { text: paras.length ? paras.join("\n\n") : data.text, conf };
}

async function scanImage(file) {
  if (!file) return;
  $("scan-text").replaceChildren();
  $("scan-controls").hidden = true;
  $("scan-empty").hidden = true;
  progress("Preparing image…", 5);
  try {
    if (!window.Tesseract) { progress("Loading text reader (first time only)…", 10); await loadScript("vendor/tesseract/tesseract.min.js"); }
    const abs = (p) => new URL(p, location.href).href;
    const worker = await Tesseract.createWorker("eng", 1, {
      workerPath: abs("vendor/tesseract/worker.min.js"),
      corePath: abs("vendor/tesseract/"),
      langPath: abs("vendor/tesseract/"),
      gzip: false,
      logger: (m) => {
        if (m.status === "recognizing text") progress("Reading page…", 30 + Math.round(m.progress * 70));
        else if (m.status && m.status.startsWith("loading")) progress("Loading text reader (first time only)…", 15);
      },
    });
    const img = await shrink(file);
    progress("Reading page…", 30);
    const { data } = await worker.recognize(img);
    await worker.terminate();
    progress(null);
    const cleaned = cleanOcr(data);
    await analyse(cleaned.text, cleaned.conf);
  } catch (err) {
    console.error(err);
    progress(null);
    $("scan-empty").textContent = "Couldn't read that image" + (navigator.onLine ? "." : " (the text reader needs to download once while online).");
    $("scan-empty").hidden = false;
  }
}
["file-cam", "file-pick"].forEach((id) => ($(id).onchange = (e) => { scanImage(e.target.files[0]); e.target.value = ""; }));

// ---------- startup ----------
const loadDictPromise = loadDict();
renderHistory();
if ("serviceWorker" in navigator) navigator.serviceWorker.register("sw.js");
window.addEventListener("online", () => ($("status").dataset.net = "online"));
