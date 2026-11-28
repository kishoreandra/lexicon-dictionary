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
    const sv = el("button", "say", isSaved(res.word) ? "Saved ✓" : "Save");
    sv.type = "button";
    sv.onclick = () => {
      if (isSaved(res.word)) { unsaveWord(res.word); sv.textContent = "Save"; } else { saveWord(res.word, res); sv.textContent = "Saved ✓"; }
    };
    actions.append(sv);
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
const VIEWS = ["lookup", "scan", "notebook"];
function setView(v) {
  VIEWS.forEach((n) => ($("view-" + n).hidden = n !== v));
  document.querySelectorAll(".tab").forEach((t) => {
    const on = t.dataset.view === v;
    t.classList.toggle("on", on);
    t.setAttribute("aria-selected", on);
  });
  if (v === "scan") ensureScanReady();
  if (v === "notebook") renderNotebook();
}
document.querySelectorAll(".tab").forEach((t) => (t.onclick = () => setView(t.dataset.view)));

// ---------- saved words (notebook) ----------
const SAVED_KEY = "saved-words";
function getSaved() { try { return JSON.parse(localStorage.getItem(SAVED_KEY)) || []; } catch { return []; } }
function setSaved(a) { try { localStorage.setItem(SAVED_KEY, JSON.stringify(a)); } catch {} }
function isSaved(w) { return getSaved().some((x) => x.w === w); }
function saveWord(w, res) {
  const a = getSaved();
  if (a.some((x) => x.w === w)) return;
  const e = res && res.entries && res.entries[0];
  a.unshift({ w, pos: e ? e.pos : "", def: e ? e.defs[0] : "", t: Date.now() });
  setSaved(a);
}
function unsaveWord(w) { setSaved(getSaved().filter((x) => x.w !== w)); }

function renderNotebook() {
  const a = getSaved();
  $("nb-top").hidden = !a.length;
  $("nb-count").textContent = a.length ? `${a.length} saved word${a.length === 1 ? "" : "s"}` : "Nothing saved yet. Tap Save on any word you want to remember.";
  $("nb-list").replaceChildren(...a.map((x) => {
    const row = el("div", "nb-row");
    const main = el("button", "nb-main");
    main.type = "button";
    main.append(el("span", "nb-word", x.w), el("span", "nb-def", [x.pos, x.def].filter(Boolean).join(" · ")));
    main.onclick = () => openSheet(x.w);
    const del = el("button", "icon-btn nb-del");
    del.type = "button";
    del.title = "Remove";
    del.setAttribute("aria-label", "Remove " + x.w);
    del.innerHTML = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 6l12 12M18 6 6 18"/></svg>';
    del.onclick = () => { unsaveWord(x.w); renderNotebook(); };
    row.append(main, del);
    return row;
  }));
}
$("nb-copy").onclick = async () => {
  const text = getSaved().map((x) => `${x.w} - ${x.def}`).join("\n");
  try { await navigator.clipboard.writeText(text); $("nb-count").textContent = "Copied to clipboard."; } catch { $("nb-count").textContent = "Couldn't copy on this device."; }
};

// flashcard review
let deck = [], deckN = 0, gotIt = 0, againN = 0;
function endReview() { $("nb-card").hidden = true; $("nb-list").hidden = false; renderNotebook(); }
$("nb-review").onclick = () => {
  const a = getSaved();
  if (!a.length) return;
  deck = a.map((x) => x.w).sort(() => Math.random() - 0.5);
  deckN = deck.length; gotIt = 0; againN = 0;
  $("nb-list").hidden = true; $("nb-top").hidden = true; $("nb-card").hidden = false;
  nextCard();
};
async function nextCard() {
  const c = $("nb-card");
  if (!deck.length) {
    const back = el("button", "btn primary", "Back to notebook");
    back.type = "button";
    back.onclick = endReview;
    c.replaceChildren(el("h3", null, "Round done"), el("p", "msg-sub", `${gotIt} of ${deckN} remembered${againN ? `, ${againN} needed another look` : ""}.`), back);
    return;
  }
  const w = deck[0];
  const reveal = el("button", "btn primary", "Show meaning");
  reveal.type = "button";
  reveal.onclick = async () => {
    reveal.disabled = true;
    let rec = getSaved().find((x) => x.w === w);
    let line = rec && rec.def ? [rec.pos, rec.def].filter(Boolean).join(" · ") : "";
    if (!line) { const r = await define(w); if (r) line = r.entries[0].pos + " · " + r.entries[0].defs[0]; }
    const again = el("button", "btn", "Again");
    const got = el("button", "btn primary", "Got it");
    again.type = got.type = "button";
    again.onclick = () => { deck.push(deck.shift()); againN++; nextCard(); };
    got.onclick = () => { deck.shift(); gotIt++; nextCard(); };
    const row = el("div", "actions");
    row.append(again, got);
    reveal.replaceWith(el("p", "rev-def", line || "No definition saved."));
    c.append(row);
  };
  c.replaceChildren(el("p", "scan-count", `${deck.length} left`), el("h3", null, w), reveal);
}

// ---------- scan: find the words you'd probably look up ----------
const KNOWN_KEY = "known-words";
function getKnown() { try { return new Set(JSON.parse(localStorage.getItem(KNOWN_KEY)) || []); } catch { return new Set(); } }
function addKnown(w) { const k = getKnown(); k.add(w); try { localStorage.setItem(KNOWN_KEY, JSON.stringify([...k])); } catch {} }

let common = null; // word -> frequency rank (0 = most common)
async function loadCommon() {
  if (common) return;
  const m = new Map();
  try {
    (await (await fetch("data/common.txt")).text()).split("\n").forEach((w, i) => w && m.set(w.trim(), i));
  } catch {}
  common = m;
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

let scanLevel = 6000;
// Would this word be worth looking up? conf = OCR confidence (null when the text isn't from OCR).
function isHard(word, known, conf, sentenceStart) {
  const lw = cleanWord(word);
  if (lw.length < 4 || known.has(lw)) return false;
  if (/^[A-Z]/.test(word) && !sentenceStart) return false; // capitalised mid-sentence = probably a name
  // weak reads are likely noise; words we can't verify offline need a very confident read
  if (conf != null && (conf < 70 || (conf < 80 && !lookupOffline(lw)))) return false;
  return rankOf(lw) > scanLevel;
}

// ----- pages (photos, e-book chapters, pasted text) -----
let pages = []; // [{ text, conf: Map|null }]
let cur = 0;
let bookName = "";
let scanReady = false;
const RECENT_KEY = "recent-pages";

function persistRecent() {
  if (bookName) return; // e-books aren't stored
  try {
    const ocr = pages.filter((p) => p.conf).slice(-10).map((p) => ({ text: p.text, conf: Object.fromEntries(p.conf) }));
    localStorage.setItem(RECENT_KEY, JSON.stringify(ocr));
  } catch {}
}
async function ensureScanReady() {
  if (!scanReady) {
    scanReady = true;
    try {
      const saved = JSON.parse(localStorage.getItem(RECENT_KEY)) || [];
      if (saved.length && !pages.length) { pages = saved.map((p) => ({ text: p.text, conf: new Map(Object.entries(p.conf)) })); cur = pages.length - 1; }
    } catch {}
  }
  await Promise.all([loadCommon(), loadDictPromise]);
  renderScan();
}

function updatePager() {
  const n = pages.length;
  $("pager").hidden = !n;
  if (!n) return;
  $("pg-label").textContent = (bookName ? bookName + " · " : "") + `Page ${cur + 1} of ${n}`;
  $("pg-prev").disabled = cur <= 0;
  $("pg-next").disabled = cur >= n - 1;
}
const BM_KEY = "bookmarks";
let bookKey = "";
function getBookmarks() { try { return JSON.parse(localStorage.getItem(BM_KEY)) || {}; } catch { return {}; } }
function saveBookmark() {
  if (!bookKey) return;
  const all = getBookmarks();
  delete all[bookKey];
  all[bookKey] = cur; // re-insert so the newest are last
  const keys = Object.keys(all);
  keys.slice(0, Math.max(0, keys.length - 30)).forEach((k) => delete all[k]);
  try { localStorage.setItem(BM_KEY, JSON.stringify(all)); } catch {}
}
function goPage(d) {
  const n = cur + d;
  if (n < 0 || n >= pages.length) return;
  cur = n;
  saveBookmark();
  renderScan();
  $("pager").scrollIntoView({ block: "start" });
}
$("pg-prev").onclick = () => goPage(-1);
$("pg-next").onclick = () => goPage(1);
$("pg-clear").onclick = () => { pages = []; cur = 0; bookName = ""; bookKey = ""; closePdf(); persistRecent(); renderScan(); };
document.addEventListener("keydown", (e) => {
  if ($("view-scan").hidden || !sheet.hidden || e.target.matches("input,textarea")) return;
  if (e.key === "ArrowRight") goPage(1);
  if (e.key === "ArrowLeft") goPage(-1);
});
let touchX = null, touchY = null;
$("scan-text").addEventListener("touchstart", (e) => { touchX = e.touches[0].clientX; touchY = e.touches[0].clientY; }, { passive: true });
$("scan-text").addEventListener("touchend", (e) => {
  if (touchX == null) return;
  const dx = e.changedTouches[0].clientX - touchX, dy = e.changedTouches[0].clientY - touchY;
  touchX = null;
  if (Math.abs(dx) > 70 && Math.abs(dy) < 45) goPage(dx < 0 ? 1 : -1);
});

// Pages from big books are read lazily: { text: null, load() } until you open them.
const prepping = new Map();
async function prepPage(i) {
  const p = pages[i];
  if (!p || p.text != null || !p.load) return;
  if (!prepping.has(p)) {
    prepping.set(p, p.load()
      .then((r) => { p.text = r.text; p.conf = r.conf || null; })
      .catch((err) => { console.error(err); p.text = ""; })
      .finally(() => prepping.delete(p)));
  }
  return prepping.get(p);
}

function renderScan() {
  const page = pages[cur];
  const box = $("scan-text");
  box.replaceChildren();
  $("scan-empty").hidden = true;
  updatePager();
  if (!page || !common) { $("scan-controls").hidden = true; return; }
  if (page.text == null) {
    $("scan-controls").hidden = true;
    box.append(el("p", "scan-count", "Reading page…"));
    const want = page;
    prepPage(cur).then(() => { if (pages[cur] === want) renderScan(); });
    return;
  }
  if (!page.text.trim()) { $("scan-controls").hidden = true; scanMessage("No readable text on this page."); return; }
  const known = getKnown();
  let flagged = 0;
  const seen = new Set();
  page.text
    .replace(/-\s*\n\s*/g, "") // re-join words hyphenated across lines
    .split(/\n\s*\n/)
    .map((p) => p.replace(/\s*\n\s*/g, " ").trim())
    .filter(Boolean)
    .forEach((para) => {
      const p = el("p");
      p.append(linkify(para, (word, idx, text) => {
        const lw = cleanWord(word);
        let start = true;
        if (/^[A-Z]/.test(word)) { const before = text.slice(0, idx).trimEnd(); start = !before || /[.!?:"“”]$/.test(before); }
        if (!isHard(word, known, page.conf ? page.conf.get(lw) || 0 : null, start)) return "";
        if (!seen.has(lw)) { seen.add(lw); flagged++; }
        return "hard";
      }));
      box.append(p);
    });
  $("scan-count").textContent = flagged ? `${flagged} word${flagged === 1 ? "" : "s"} flagged · tap any word` : "Nothing flagged. Try “Many”.";
  $("scan-controls").hidden = false;
}

async function showPages(list, opts = {}) {
  await Promise.all([loadCommon(), loadDictPromise]);
  if (opts.replace) { pages = []; cur = 0; bookName = opts.name || ""; bookKey = opts.key || ""; }
  const start = pages.length;
  pages.push(...list);
  if (opts.replace || opts.jump) cur = start;
  if (opts.replace && bookKey) { const bm = getBookmarks()[bookKey]; if (Number.isInteger(bm) && bm > 0 && bm < pages.length) cur = bm; }
  renderScan();
  persistRecent();
}
function scanMessage(text) {
  $("scan-empty").textContent = text;
  $("scan-empty").hidden = !text;
}

document.querySelectorAll(".seg button").forEach((b) => (b.onclick = () => {
  document.querySelectorAll(".seg button").forEach((x) => x.classList.toggle("on", x === b));
  scanLevel = Number(b.dataset.lvl);
  renderScan();
}));
$("scan-text").addEventListener("click", (e) => {
  const w = e.target.closest(".w");
  if (!w) return;
  openSheet(w.textContent, { known: (k) => { addKnown(k); renderScan(); } });
});
$("save-flagged").onclick = () => {
  const ws = [...new Set([...document.querySelectorAll("#scan-text .w.hard")].map((e) => cleanWord(e.textContent)))];
  ws.forEach((w) => saveWord(w, lookupOffline(w)));
  $("scan-count").textContent = ws.length ? `Saved ${ws.length} word${ws.length === 1 ? "" : "s"} to your notebook.` : "Nothing to save on this page.";
};

$("paste-toggle").onclick = () => { $("paste-box").hidden = !$("paste-box").hidden; if (!$("paste-box").hidden) $("paste").focus(); };
$("paste-go").onclick = () => {
  const t = $("paste").value;
  if (!t.trim()) return;
  showPages([{ text: t, conf: null }], { replace: true });
};

// ----- OCR: Tesseract, self-hosted under vendor/, downloaded on first scan only -----
function loadScript(src) {
  return new Promise((res, rej) => { const s = document.createElement("script"); s.src = src; s.onload = res; s.onerror = () => rej(new Error("load " + src)); document.head.append(s); });
}
let workerP = null, workerIdle = null, logHandler = null;
async function getWorker() {
  clearTimeout(workerIdle);
  if (!workerP) {
    workerP = (async () => {
      if (!window.Tesseract) { progress("Loading text reader (first time only)…", 10); await loadScript("vendor/tesseract/tesseract.min.js"); }
      const abs = (p) => new URL(p, location.href).href;
      return Tesseract.createWorker("eng", 1, {
        workerPath: abs("vendor/tesseract/worker.min.js"),
        corePath: abs("vendor/tesseract/"),
        langPath: abs("vendor/tesseract/"),
        gzip: false,
        logger: (m) => logHandler && logHandler(m),
      });
    })();
    workerP.catch(() => (workerP = null));
  }
  return workerP;
}
// Free the OCR engine's memory a little after we stop using it.
function releaseWorkerSoon() {
  clearTimeout(workerIdle);
  workerIdle = setTimeout(async () => {
    if (!workerP || liveOn) return;
    const w = await workerP.catch(() => null);
    workerP = null;
    try { w && (await w.terminate()); } catch {}
  }, 30000);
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
  const text = paras.length ? paras.join("\n\n") : "";
  return { text, conf, real: (text.match(WORD_RE) || []).filter((w) => w.length >= 3).length >= 3 };
}

// One or many photos; each becomes a page you can flip through.
async function scanFiles(files) {
  const list = [...files];
  if (!list.length) return;
  scanMessage("");
  let shown = false, failed = 0, noText = 0;
  try {
    for (let i = 0; i < list.length; i++) {
      const label = list.length > 1 ? `page ${i + 1} of ${list.length}` : "page";
      progress(`Preparing ${label}…`, 5);
      const worker = await getWorker();
      logHandler = (m) => {
        if (m.status === "recognizing text") progress(`Reading ${label}…`, 30 + Math.round(m.progress * 70));
        else if (m.status && m.status.startsWith("loading")) progress("Loading text reader (first time only)…", 15);
      };
      try {
        const img = await shrink(list[i]);
        progress(`Reading ${label}…`, 30);
        const { data } = await worker.recognize(img);
        const c = cleanOcr(data);
        if (!c.real) { noText++; continue; }
        await showPages([{ text: c.text, conf: c.conf }], { jump: !shown });
        shown = true;
      } catch (err) { console.error(err); failed++; }
    }
  } catch (err) {
    console.error(err);
    failed = list.length;
  }
  progress(null);
  releaseWorkerSoon();
  if (!shown) scanMessage(failed ? "Couldn't read that image" + (navigator.onLine ? "." : " (the text reader needs to download once while online).") : "Couldn't find any text. Try a sharper, well-lit photo.");
  else if (noText + failed) scanMessage(`${noText + failed} of ${list.length} photos had no readable text.`);
}
["file-cam", "file-pick"].forEach((id) => ($(id).onchange = (e) => { const f = [...e.target.files]; e.target.value = ""; scanFiles(f); }));

// ----- live camera: point at a page, hard words light up -----
let liveStream = null, liveOn = false, liveFrozen = false;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function openLive() {
  if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) return scanMessage("This browser can't open the camera here.");
  scanMessage("");
  try {
    liveStream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: { ideal: "environment" }, width: { ideal: 1280 }, height: { ideal: 720 } }, audio: false });
  } catch { return scanMessage("Camera access was blocked. Allow it in your browser settings and try again."); }
  const v = $("live-video");
  v.srcObject = liveStream;
  try { await v.play(); } catch {}
  $("live").hidden = false;
  document.body.style.overflow = "hidden";
  liveOn = true; liveFrozen = false;
  $("live-freeze").textContent = "Freeze";
  $("live-boxes").replaceChildren();
  $("live-status").textContent = "Starting…";
  await Promise.all([loadCommon(), loadDictPromise]);
  liveLoop();
}
function closeLive() {
  liveOn = false;
  if (liveStream) liveStream.getTracks().forEach((t) => t.stop());
  liveStream = null;
  $("live-video").srcObject = null;
  $("live").hidden = true;
  document.body.style.overflow = "";
  releaseWorkerSoon();
}
$("live-open").onclick = openLive;
$("live-close").onclick = closeLive;
$("live-freeze").onclick = () => {
  liveFrozen = !liveFrozen;
  const v = $("live-video");
  if (liveFrozen) v.pause(); else v.play();
  $("live-freeze").textContent = liveFrozen ? "Resume" : "Freeze";
};
document.addEventListener("visibilitychange", () => { if (document.hidden && liveOn) closeLive(); });
$("live-boxes").addEventListener("click", (e) => {
  const b = e.target.closest(".live-box");
  if (b) openSheet(b.dataset.w, { known: (k) => { addKnown(k); b.remove(); } });
});

function drawLiveBoxes(data, cw, ch) {
  const stage = $("live-stage"), v = $("live-video");
  const sw = stage.clientWidth, sh = stage.clientHeight;
  const va = v.videoWidth / v.videoHeight;
  let dw, dh, ox, oy;
  if (sw / sh > va) { dh = sh; dw = sh * va; ox = (sw - dw) / 2; oy = 0; } else { dw = sw; dh = sw / va; ox = 0; oy = (sh - dh) / 2; }
  const known = getKnown();
  const boxes = [];
  const seen = new Set();
  for (const line of data.lines || []) {
    (line.words || []).forEach((w, i) => {
      const tok = (w.text.match(WORD_RE) || [])[0];
      if (!tok || w.bbox.y1 - w.bbox.y0 < 9) return;
      const prev = i ? line.words[i - 1].text : "";
      const start = i === 0 || /[.!?:"“”]$/.test(prev);
      if (!isHard(tok, known, w.confidence, start)) return;
      const lw = cleanWord(tok);
      const d = el("div", "live-box");
      d.dataset.w = lw;
      d.style.left = ox + (w.bbox.x0 / cw) * dw - 3 + "px";
      d.style.top = oy + (w.bbox.y0 / ch) * dh - 3 + "px";
      d.style.width = ((w.bbox.x1 - w.bbox.x0) / cw) * dw + 6 + "px";
      d.style.height = ((w.bbox.y1 - w.bbox.y0) / ch) * dh + 6 + "px";
      boxes.push(d);
      seen.add(lw);
    });
  }
  $("live-boxes").replaceChildren(...boxes);
  $("live-status").textContent = seen.size ? `${seen.size} word${seen.size === 1 ? "" : "s"} · tap one` : "Point at a page of text";
}

async function liveLoop() {
  const v = $("live-video");
  const cvs = document.createElement("canvas");
  let worker;
  try {
    logHandler = (m) => { if (m.status && m.status.startsWith("loading")) $("live-status").textContent = "Loading text reader (first time only)…"; };
    worker = await getWorker();
  } catch { $("live-status").textContent = "Couldn't load the text reader."; return; }
  logHandler = null;
  while (liveOn) {
    if (liveFrozen || !sheet.hidden || v.readyState < 2 || !v.videoWidth) { await sleep(200); continue; }
    const k = Math.min(1, 1000 / v.videoWidth);
    cvs.width = Math.round(v.videoWidth * k);
    cvs.height = Math.round(v.videoHeight * k);
    const ctx = cvs.getContext("2d");
    ctx.filter = "grayscale(1) contrast(1.3)";
    ctx.drawImage(v, 0, 0, cvs.width, cvs.height);
    $("live-status").dataset.busy = "1";
    let data;
    try { ({ data } = await worker.recognize(cvs)); } catch { await sleep(600); continue; }
    delete $("live-status").dataset.busy;
    if (!liveOn) break;
    if (liveFrozen || !sheet.hidden) continue; // user paused or opened a word while we were reading
    drawLiveBoxes(data, cvs.width, cvs.height);
    await sleep(150);
  }
}

// ----- e-books: EPUB and plain text, read entirely on-device -----
async function zipEntries(buf) {
  const dv = new DataView(buf);
  let eocd = -1;
  for (let i = buf.byteLength - 22; i >= Math.max(0, buf.byteLength - 65557); i--) {
    if (dv.getUint32(i, true) === 0x06054b50) { eocd = i; break; }
  }
  if (eocd < 0) throw new Error("not a zip");
  const n = dv.getUint16(eocd + 10, true);
  let p = dv.getUint32(eocd + 16, true);
  const td = new TextDecoder();
  const map = new Map();
  for (let i = 0; i < n; i++) {
    if (dv.getUint32(p, true) !== 0x02014b50) break;
    const method = dv.getUint16(p + 10, true), csize = dv.getUint32(p + 20, true);
    const nlen = dv.getUint16(p + 28, true), elen = dv.getUint16(p + 30, true), clen = dv.getUint16(p + 32, true);
    const lho = dv.getUint32(p + 42, true);
    map.set(td.decode(new Uint8Array(buf, p + 46, nlen)), { method, csize, lho });
    p += 46 + nlen + elen + clen;
  }
  return map;
}
async function zipRead(buf, e) {
  const dv = new DataView(buf);
  const start = e.lho + 30 + dv.getUint16(e.lho + 26, true) + dv.getUint16(e.lho + 28, true);
  const data = new Uint8Array(buf, start, e.csize);
  if (e.method === 0) return data;
  const stream = new Blob([data]).stream().pipeThrough(new DecompressionStream("deflate-raw"));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}
function normPath(p) {
  const out = [];
  for (const s of p.split("/")) { if (s === "..") out.pop(); else if (s && s !== ".") out.push(s); }
  return out.join("/");
}
// Split paragraphs into reading pages of roughly 600 words.
function chunkParas(paras, size = 600) {
  const out = [];
  let cur = [], n = 0;
  for (const p of paras) {
    const wc = p.split(/\s+/).length;
    if (n && n + wc > size) { out.push(cur.join("\n\n")); cur = []; n = 0; }
    cur.push(p); n += wc;
  }
  if (cur.length) out.push(cur.join("\n\n"));
  return out;
}
async function epubPages(file) {
  const buf = await file.arrayBuffer();
  const files = await zipEntries(buf);
  const td = new TextDecoder();
  const read = async (name) => { const e = files.get(name); if (!e) throw new Error("missing " + name); return td.decode(await zipRead(buf, e)); };
  const xml = (s) => new DOMParser().parseFromString(s, "application/xml");
  const opfPath = xml(await read("META-INF/container.xml")).querySelector("rootfile").getAttribute("full-path");
  const opf = xml(await read(opfPath));
  const base = opfPath.includes("/") ? opfPath.slice(0, opfPath.lastIndexOf("/") + 1) : "";
  const manifest = new Map();
  opf.querySelectorAll("manifest > item").forEach((i) => manifest.set(i.getAttribute("id"), i.getAttribute("href")));
  const order = [...opf.querySelectorAll("spine > itemref")].map((r) => manifest.get(r.getAttribute("idref"))).filter(Boolean);
  const out = [];
  for (const href of order) {
    const path = normPath(base + decodeURIComponent(href.split("#")[0]));
    if (!files.has(path)) continue;
    const doc = new DOMParser().parseFromString(await read(path), "text/html");
    doc.querySelectorAll("script,style,nav").forEach((n) => n.remove());
    let paras = [...doc.body.querySelectorAll("p,h1,h2,h3,h4,h5,h6,li,blockquote")]
      .filter((n) => !n.querySelector("p,li,blockquote"))
      .map((n) => n.textContent.replace(/\s+/g, " ").trim())
      .filter(Boolean);
    if (!paras.length) paras = [doc.body.textContent.replace(/\s+/g, " ").trim()].filter(Boolean);
    out.push(...chunkParas(paras));
  }
  return out;
}
// ----- PDF: the reader (~1.4 MB) is only downloaded when you open a PDF, and shut down when you're done -----
let pdfDoc = null;
function closePdf() {
  if (pdfDoc) { try { pdfDoc.destroy(); } catch {} pdfDoc = null; }
}
async function openPdf(file) {
  if (!window.pdfjsLib) {
    progress("Loading PDF reader (first time only)…", 15);
    await loadScript("vendor/pdfjs/pdf.min.js");
    pdfjsLib.GlobalWorkerOptions.workerSrc = new URL("vendor/pdfjs/pdf.worker.min.js", location.href).href;
  }
  closePdf();
  const doc = await pdfjsLib.getDocument({ data: new Uint8Array(await file.arrayBuffer()) }).promise;
  pdfDoc = doc;
  return Array.from({ length: doc.numPages }, (_, i) => ({ text: null, conf: null, load: () => pdfPage(doc, i + 1) }));
}
// Turn a PDF text layer into paragraphs: lines by vertical position, a bigger gap starts a new paragraph.
function pdfText(tc) {
  const lines = [];
  let t = "", y = null;
  const flush = () => { if (t.trim()) lines.push({ t: t.trim(), y }); t = ""; };
  for (const it of tc.items) {
    if (!it.str && !it.hasEOL) continue;
    const iy = it.transform[5], h = Math.abs(it.transform[3]) || 10;
    if (y !== null && Math.abs(iy - y) > h * 0.5) flush();
    t += it.str;
    y = iy;
    if (it.hasEOL) { flush(); y = null; }
  }
  flush();
  const gaps = [];
  for (let i = 1; i < lines.length; i++) gaps.push(Math.abs(lines[i - 1].y - lines[i].y));
  gaps.sort((p, q) => p - q);
  const med = gaps.length ? gaps[gaps.length >> 1] : 0;
  const out = [];
  let para = [];
  lines.forEach((l, i) => {
    if (/^\d{1,4}$/.test(l.t)) return; // bare page numbers
    if (i && med && Math.abs(lines[i - 1].y - l.y) > med * 1.6 && para.length) { out.push(para.join("\n")); para = []; }
    para.push(l.t);
  });
  if (para.length) out.push(para.join("\n"));
  return out.join("\n\n");
}
async function pdfPage(doc, n) {
  const page = await doc.getPage(n);
  const text = pdfText(await page.getTextContent());
  if (text.replace(/\s/g, "").length >= 40) { page.cleanup(); return { text }; }
  // No text layer: it's a scanned page. Draw it and read it with OCR.
  progress(`Reading scanned page ${n}…`, 20);
  const vp0 = page.getViewport({ scale: 1 });
  const vp = page.getViewport({ scale: Math.min(3, 1700 / vp0.width) });
  const c = document.createElement("canvas");
  c.width = Math.round(vp.width); c.height = Math.round(vp.height);
  await page.render({ canvasContext: c.getContext("2d"), viewport: vp }).promise;
  page.cleanup();
  const worker = await getWorker();
  logHandler = (m) => { if (m.status === "recognizing text") progress(`Reading scanned page ${n}…`, 30 + Math.round(m.progress * 70)); };
  const { data } = await worker.recognize(c);
  progress(null);
  releaseWorkerSoon();
  const r = cleanOcr(data);
  return r.real ? { text: r.text, conf: r.conf } : { text: "" };
}

async function loadBook(file) {
  if (!file) return;
  scanMessage("");
  progress("Opening book…", 30);
  try {
    if (/\.pdf$/i.test(file.name)) {
      const list = await openPdf(file);
      progress(null);
      return showPages(list, { replace: true, name: file.name.replace(/\.[^.]+$/, "").slice(0, 28), key: file.name + "|" + file.size });
    }
    let texts;
    if (/\.epub$/i.test(file.name)) texts = await epubPages(file);
    else texts = chunkParas((await file.text()).split(/\r?\n\s*\r?\n|\r?\n/).map((s) => s.trim()).filter(Boolean));
    progress(null);
    if (!texts.length) return scanMessage("Couldn't find any text in that file.");
    await showPages(texts.map((t) => ({ text: t, conf: null })), { replace: true, name: file.name.replace(/\.[^.]+$/, "").slice(0, 28), key: file.name + "|" + file.size });
  } catch (err) {
    console.error(err);
    progress(null);
    scanMessage(/password/i.test(String(err && (err.name + err.message))) ? "This PDF is password-protected." : "Couldn't open that file. PDF, EPUB (without copy protection) and .txt are supported.");
  }
}
$("file-book").onchange = (e) => { const f = e.target.files[0]; e.target.value = ""; loadBook(f); };

// ---------- startup ----------
const loadDictPromise = loadDict();
renderHistory();
if ("serviceWorker" in navigator) navigator.serviceWorker.register("sw.js");
window.addEventListener("online", () => ($("status").dataset.net = "online"));
