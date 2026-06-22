# ScanCV — AI Resume Checker

A resume analysis tool that scores a CV the way a recruiter and an applicant‑tracking
system (ATS) actually screen it — then tells you exactly what to fix.

Two engines, one interface:

- **Instant scan** — a dependency‑free heuristic engine that runs entirely in the
  browser. No sign‑up, no key, nothing leaves the device. Great for a live demo.
- **Claude AI** — a deep, recruiter‑grade review powered by the Anthropic API using
  your own key (stored only in your browser).

> Built as a portfolio project by **Darren Owusu**.

## What it checks

| Category | What it measures |
|---|---|
| Contact & links | Email, phone, LinkedIn, portfolio/GitHub |
| Action verbs | Bullets that lead with strong verbs vs. passive "responsible for" phrasing |
| Quantified impact | Bullets backed by numbers, %, or $ amounts |
| Section structure | Presence of Experience, Education, Skills, etc. |
| Length & readability | Word count and overly long bullets |
| ATS hygiene | First‑person pronouns, cliché buzzwords, missing dates, formatting |
| Job keyword match | Overlap with a pasted job description (matched vs. missing) |

Output: an overall score, a per‑category scorecard, a prioritised list of fixes, a
keyword‑match breakdown, and — in AI mode — a before/after rewrite of your weakest bullet.

## Run it

It's a static site with no build step.

```bash
# any static server works, e.g.
python -m http.server 8000
# then open http://localhost:8000
```

Or just open `index.html` directly. (Uploading PDF/DOCX works best when served over
`http://` so the parsing libraries load cleanly.)

To try the AI engine, add an Anthropic API key from
[console.anthropic.com](https://console.anthropic.com/settings/keys), pick a model
(Opus 4.8 / Sonnet 4.6 / Haiku 4.5), and analyse.

## How the AI mode works

The browser calls the Anthropic Messages API directly with the
`anthropic-dangerous-direct-browser-access` header and **structured outputs**
(a JSON schema), so the response is a reliable shape that maps onto the same report
the instant engine produces. The key is sent straight to `api.anthropic.com` and
stored only in `localStorage` — there is no backend.

## Tech

Vanilla JavaScript · the Anthropic Claude API · [pdf.js](https://mozilla.github.io/pdf.js/)
for PDF text extraction · [mammoth.js](https://github.com/mwilliamson/mammoth.js) for DOCX
· no framework, no bundler.

```
index.html      markup + layout
styles.css      instrument-panel visual design
analyzer.js     instant heuristic engine (pure functions)
ai.js           Claude API integration + structured output
app.js          UI wiring, file parsing, rendering
```

## Notes

The instant engine is intentionally transparent and rule‑based — it explains every
score so the feedback is actionable, not a black box. The AI engine adds judgement,
context against a specific job, and rewrites. Resume text is never uploaded to any
server in instant mode; in AI mode it is sent only to Anthropic.
