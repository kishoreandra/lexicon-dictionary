"use strict";
const $ = (id) => document.getElementById(id);
const HISTORY_KEY = "dict-history";
const HISTORY_MAX = 10;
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
    e.defs.forEach((d) => ol.append(el("li", null, d)));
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
  const word = raw.trim().toLowerCase();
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

// ---------- startup ----------
const loadDictPromise = loadDict();
renderHistory();
if ("serviceWorker" in navigator) navigator.serviceWorker.register("sw.js");
window.addEventListener("online", () => ($("status").dataset.net = "online"));
