# Neurophysiology

A bilingual (Persian/English) study portal for neurophysiology, based on the lectures of **Dr. Ali Rashidipour** and **Dr. Hossein Miladi Gorji**, Department of Physiology, School of Medicine, Semnan University of Medical Sciences (SEMUMS).

**Live site:** https://shayanzahmatkesh.github.io/neurophysiology/

## Scope

Eight modules, matching Guyton & Hall chapters 55–62 — the part of the book the course actually covered. Chapters 46–54 are intentionally excluded, in the lessons and in the question bank alike.

| | |
| --- | --- |
| Modules | 8 |
| Sections | 94 |
| Figures | 353, each with its own bilingual title and caption |
| Questions | 503 with descriptive answer keys (211 faculty, 292 basic-science) |
| Summaries | Exam-eve summary for every module |
| Extras | Interactive mindmap, curated lecture videos |

Points the instructors made out loud in class were checked against the written material and added where they were missing, so a remark from the lecture hall does not quietly disappear from the notes. Where a spoken statement and the reference disagree, both are shown and the difference is flagged rather than edited away.

## Print editions

In `exports/`:

- `neurophysiology_complete_guide_fa.pdf` — lessons, questions, and answer keys
- `neurophysiology_handout_fa.pdf` — lessons only
- `neurophysiology_questions_fa.pdf` — question bank with answer keys

## Running it locally

Static site, no build step:

```bash
git clone https://github.com/shayanzahmatkesh/neurophysiology.git
cd neurophysiology
python -m http.server 8000
```

Open `http://localhost:8000`. On Windows, the included `.bat` file starts a local server for you.

## Repository layout

```
index.html     portal shell
mindmap.html   interactive mindmap
css/           light-purple theme, light/dark
js/modules/    one data file per module (mod01–mod08)
figures/       captioned figures
exports/       print-ready PDFs
```

## Credits

- **Instructors:** Dr. Ali Rashidipour, Dr. Hossein Miladi Gorji
- **Authors:** Shayan Zahmatkesh, Ali Shenayan, Taha Shahcheragh, Sami Bozorgnia, Mersad Alizadeh, Ali Hafezi
- **Course notes channel:** [@semums_med59jozve](https://t.me/semums_med59jozve)

For educational use. Please credit the authors and instructors if you reuse any part of it.
