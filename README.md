# Neurophysiology

A bilingual (Persian/English) study portal for neurophysiology, based on the lectures of **Dr. Ali Rashidipour** and **Dr. Hossein Miladi Gorji**, Department of Physiology, School of Medicine, Semnan University of Medical Sciences (SEMUMS). Light-purple theme with falling snow.

**Live site:** https://shayanzahmatkesh.github.io/neurophysiology/

**Offline download (whole site as ZIP):** [GitHub Releases](https://github.com/shayanzahmatkesh/neurophysiology/releases) · archive: https://github.com/shayanzahmatkesh/neurophysiology/archive/refs/heads/main.zip

## Scope

Eight modules, matching Guyton & Hall chapters 55–62 — the part of the book the course actually covered. Chapters 46–54 are intentionally excluded, in the lessons and in the question bank alike.

| | |
| --- | --- |
| Modules | 8 |
| Sections | 94 |
| Figures | 341, each with its own bilingual title and caption |
| Questions | 503 with descriptive answer keys (211 faculty, 292 basic-science) |
| Summaries | Exam-eve summary for every module (307 points) |
| Flashcards | Spaced repetition (SM-2) over all 503 questions and the summary cards — `flashcards.html` |
| Videos | 32 curated YouTube videos, four per module |
| Extras | Interactive mindmap, games room (`games.html`: chess, backgammon, ludo, snakes & ladders), annotation/study tools, adjustable font size (readable mobile baseline) |

Points the instructors made out loud in class were checked against the written material and added where they were missing. Where a spoken statement and the reference disagree, both are shown and the difference is flagged rather than edited away.

## Print editions

In `exports/` (SEMUMS design studio, exact A4 portrait, clickable table of contents with Persian page numbers, PDF bookmarks):

- `neurophysiology_complete_guide_fa.pdf` — lessons, summaries, questions, and answer keys
- `neurophysiology_handout_fa.pdf` — lessons and summaries only
- `neurophysiology_questions_fa.pdf` — question bank with answer keys
- `neurophysiology-ch01.pdf` … `neurophysiology-ch08.pdf` — one file per module

## Running it locally

Static site, no build step. Download the ZIP above, unzip it, then:

```bash
python -m http.server 8000
```

Open `http://localhost:8000`. On Windows, the included `.bat` file starts a local server for you. Flashcards, games, fonts and figures work offline; YouTube videos need a connection.

## Repository layout

```
index.html      portal shell (light-purple theme, snow, font-size control)
flashcards.html spaced-repetition flashcards (SM-2)
games.html      games room; games/ holds the four games
mindmap.html    interactive mindmap
css/            theme, flashcards, font scaling, embedded Vazirmatn
js/             portal engine, flashcards, font scaling
js/modules/     one data file per module (mod01–mod08) plus catalog.js
figures/        captioned figures
exports/        print-ready PDFs
```

## Credits

- **Instructors:** Dr. Ali Rashidipour, Dr. Hossein Miladi Gorji
- **Authors:** Shayan Zahmatkesh, Ali Shenayan, Taha Shahcheragh, Sami Bozorgnia, Mersad Alizadeh, Ali Hafezi
- **Course notes channel:** [@semums_med59jozve](https://t.me/semums_med59jozve)

For educational use. Please credit the authors and instructors if you reuse any part of it.
