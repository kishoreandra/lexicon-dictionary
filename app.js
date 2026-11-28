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
    b.onclick = () => { $("q").value = w; syncClear(); search(w); };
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
      syncClear();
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
