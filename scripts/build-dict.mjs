// Build a compact offline dictionary from kaikki.org English JSONL.
// Usage: node scripts/build-dict.mjs <in.jsonl> <out.json> [maxWords=50000] [freq.txt]
//   freq.txt (optional): one word per line, most common first. Used to pick words.
// Output: { "v":1, "words": { "word": [[pos, ipa, [def, ...]], ...] } }
import fs from "node:fs";
import path from "node:path";
import readline from "node:readline";

const [, , inFile, outFile, maxArg, freqFile] = process.argv;
if (!inFile || !outFile) {
  console.error("Usage: node scripts/build-dict.mjs <in.jsonl> <out.json> [maxWords] [freq.txt]");
  process.exit(1);
}
const MAX_WORDS = Number(maxArg) || 50000;
const MAX_POS_PER_WORD = 3;
const MAX_DEFS_PER_POS = 2;
const MAX_DEF_LEN = 130;

const freqRank = new Map();
if (freqFile) {
  fs.readFileSync(freqFile, "utf8").split(/\r?\n/).forEach((w, i) => {
    w = w.trim().toLowerCase();
    if (w && !freqRank.has(w)) freqRank.set(w, i);
  });
}

const SKIP_POS = new Set(["name", "character", "symbol", "phrase", "proverb", "prefix", "suffix", "infix", "affix", "contraction"]);
const SKIP_TAGS = new Set(["form-of", "alt-of", "alternative", "obsolete", "archaic", "misspelling", "abbreviation", "initialism", "rare", "dated", "nonstandard"]);
const WORD_RE = /^[a-z][a-z'-]*$/;
const PHRASE_RE = /^[a-z][a-z'-]*( [a-z][a-z'-]*){1,3}$/;
const MAX_PHRASE_WORDS = 4;
const PHRASE_POS = new Set(["phrase", "proverb", "noun", "verb", "adj", "adv", "intj", "prep_phrase", "conj", "prep"]);
const LOAN_RE = /(?:borrow|from|loan)[^.]{0,30}(?:Latin|French|Italian|Spanish|German|Yiddish|Greek|Hebrew|Arabic|Portuguese|Dutch|Japanese)/i;
const MAX_PHRASES = Number(process.env.MAX_PHRASES) || 6000;

function usableSense(s) {
  if (!s.glosses || !s.glosses.length) return false;
  if (s.form_of || s.alt_of) return false;
  if (s.tags && s.tags.some((t) => SKIP_TAGS.has(t))) return false;
  return true;
}

const words = new Map(); // word -> { entries: [], score }

const rl = readline.createInterface({ input: fs.createReadStream(inFile, "utf8"), crlfDelay: Infinity });
let lines = 0, bad = 0;
for await (const line of rl) {
  if (!line) continue;
  lines++;
  let e;
  try { e = JSON.parse(line); } catch { bad++; continue; }
  if (lines === 1) console.log("First entry keys:", Object.keys(e).join(", "));
  if (!e.word) continue;
  const isPhrase = /\s/.test(e.word);
  // Phrases: strip accents ("coup de grâce" -> "coup de grace"), must be all lowercase (no proper nouns).
  const word = isPhrase ? e.word.normalize("NFD").replace(/[̀-ͯ]/g, "") : e.word;
  if (isPhrase) {
    if (!PHRASE_RE.test(word) || word.split(" ").length > MAX_PHRASE_WORDS || !PHRASE_POS.has(e.pos)) continue;
  } else if (!WORD_RE.test(word) || SKIP_POS.has(e.pos)) continue;
  if (e.lang_code && e.lang_code !== "en") continue;
  const defs = (e.senses || []).filter(usableSense)
    .map((s) => s.glosses[s.glosses.length - 1].trim())
    .filter((d) => d.length > 2)
    .map((d) => (d.length > MAX_DEF_LEN ? d.slice(0, MAX_DEF_LEN - 1) + "…" : d));
  if (!defs.length) continue;
  const ipa = ((e.sounds || []).find((s) => s.ipa) || {}).ipa || "";
  let rec = words.get(word);
  if (!rec) words.set(word, (rec = { entries: [], score: 0 }));
  if (rec.entries.length >= MAX_POS_PER_WORD || rec.entries.some((x) => x[0] === e.pos)) continue;
  rec.entries.push([e.pos, ipa, defs.slice(0, MAX_DEFS_PER_POS)]);
  rec.score += defs.length;
  if (isPhrase) {
    rec.phrase = true;
    {
      // notability: loan-phrases (status quo, vice versa), idioms built from common words (break a leg), phrase-type POS
      const toks = word.split(" ");
      const loan = LOAN_RE.test(e.etymology_text || "");
      const common = freqRank.size && toks.every((t) => (freqRank.get(t) ?? Infinity) < 20000);
      rec.pscore = Math.max(rec.pscore ?? -1, (loan ? 10 : 0) + (common ? 3 : 0) + (["phrase", "proverb", "intj", "prep_phrase"].includes(e.pos) ? 4 : 0) + (ipa ? 1 : 0) + Math.min(defs.length, 3) - toks.length * 0.1);
    }
  }
}

// Rank single words: frequency list if given, else heuristic. Phrases ranked by notability, capped separately.
const singles = [...words.keys()].filter((w) => !words.get(w).phrase);
const phrases = [...words.keys()].filter((w) => words.get(w).phrase);
let ranked;
if (freqRank.size) {
  ranked = singles.filter((w) => freqRank.has(w)).sort((a, b) => freqRank.get(a) - freqRank.get(b));
} else {
  ranked = singles.sort((a, b) => words.get(b).score - words.get(a).score || a.length - b.length || (a < b ? -1 : 1));
}
const topPhrases = phrases.sort((a, b) => words.get(b).pscore - words.get(a).pscore || (a < b ? -1 : 1)).slice(0, MAX_PHRASES);
console.log(`Phrases: ${phrases.length} candidates, keeping ${topPhrases.length}; loan-scored: ${phrases.filter((w) => words.get(w).pscore >= 10).length}`);
const keep = [...ranked.slice(0, MAX_WORDS), ...topPhrases].sort();
const out = { v: 1, words: {} };
for (const w of keep) out.words[w] = words.get(w).entries;

fs.mkdirSync(path.dirname(path.resolve(outFile)), { recursive: true });
fs.writeFileSync(outFile, JSON.stringify(out));
const mb = (fs.statSync(outFile).size / 1048576).toFixed(2);
console.log(`Read ${lines} lines (${bad} bad). Candidates: ${words.size}. Wrote ${keep.length} words, ${mb} MB -> ${outFile}`);
if (mb > 6) console.warn("Warning: over the 6 MB dictionary budget (whole app must stay under ~20 MB); lower maxWords, MAX_PHRASES or definitions per word.");
