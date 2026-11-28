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
  for (const e of res.entries) {
    card.append(el("div", "pos", e.pos));
    const ol = el("ol");
    e.defs.forEach((d) => ol.append(el("li", null, d)));
    card.append(ol);
  }
  card.append(el("div", "src", "Source: " + res.source));
  $("result").replaceChildren(card);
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
    b.onclick = () => { $("q").value = w; search(w); };
    return b;
  }));
}

// ---------- search flow ----------
let searchSeq = 0;
async function search(raw) {
  clearTimeout(debounceTimer);
  const word = raw.trim().toLowerCase();
  if (!word) return;
  const seq = ++searchSeq;
  if (!dict) await loadDictPromise;
  let res = lookupOffline(word);
  if (!res) {
    if (!navigator.onLine) return message(`"${word}" isn't in the offline dictionary, and you're offline.`);
    try {
      res = await lookupOnline(word);
    } catch {
      return message(`Couldn't reach the online dictionary for "${word}". Try again later.`);
    }
  }
  if (seq !== searchSeq) return; // a newer search superseded this one
  if (!res) return message(`No definition found for "${word}".`);
  render(res);
  addHistory(res.word);
}

$("clear").onclick = () => {
  try { localStorage.removeItem(HISTORY_KEY); } catch {}
  renderHistory();
};
// Auto-search after the user pauses typing.
const DEBOUNCE_MS = 1200;
let debounceTimer;
$("q").addEventListener("input", () => {
  clearTimeout(debounceTimer);
  const v = $("q").value.trim();
  if (v.length >= 2) debounceTimer = setTimeout(() => search(v), DEBOUNCE_MS);
});
$("search").addEventListener("submit", (e) => { e.preventDefault(); search($("q").value); });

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
      search(t);
    };
    rec.start();
  };
}

// ---------- startup ----------
const loadDictPromise = loadDict();
renderHistory();
if ("serviceWorker" in navigator) navigator.serviceWorker.register("sw.js");
window.addEventListener("online", () => ($("status").dataset.net = "online"));
