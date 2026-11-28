# Offline Dictionary PWA

Installable dictionary that works offline (Wiktionary data via kaikki.org) with an online fallback (Free Dictionary API), last-10 history and voice input.

## Rebuild the dictionary
1. Download https://kaikki.org/dictionary/English/kaikki.org-dictionary-English.jsonl to `data/kaikki-en.jsonl`
2. Optional: a frequency list (one word per line, most common first), e.g. hermitdave/FrequencyWords en_50k.
3. `node scripts/build-dict.mjs data/kaikki-en.jsonl data/dictionary.json 50000 freq.txt`
4. Bump `CACHE` in `sw.js`, commit, push (GitHub Pages deploys from `main`).

`node scripts/make-icons.mjs` regenerates placeholder icons.

## Attribution
Definitions from Wiktionary (CC BY-SA 4.0), via kaikki.org. Share-alike applies to `data/dictionary.json`.
Word-frequency ranking: hermitdave/FrequencyWords (OpenSubtitles-derived).

## Size budget (target: whole app < 20 MB)
| Part | Size | When downloaded |
|---|---|---|
| App shell + common-word list | ~0.5 MB | install |
| `data/dictionary.json` (words + phrases) | ≤ 6 MB | install |
| OCR engine + English model (`vendor/tesseract`) | ~8 MB | first "Scan a page" only, then cached |
| PDF reader (`vendor/pdfjs`) | ~1.4 MB | first time a PDF is opened only; closed again when you clear the book |

## Features added later
- **Live camera** (Scan tab): OCR on video frames, hard words highlighted in place, tap to define.
- **Photos**: pick many images; each becomes a page. Last 10 OCR pages (text only, never images) are kept in localStorage.
- **E-book**: opens `.epub` (no DRM) and `.txt` entirely on-device using the browser's built-in ZIP decompression; no extra libraries.
- **Notebook**: save words, flashcard review, copy list.
