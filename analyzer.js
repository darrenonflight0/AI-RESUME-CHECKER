/*
 * analyzer.js — Instant heuristic resume analysis engine.
 *
 * Pure, dependency-free functions. Given raw resume text (and an optional job
 * description) it returns a structured report: an overall score, per-category
 * scores with status, prioritised suggestions, and a keyword match breakdown.
 *
 * This is the engine that runs with zero setup — no API key required — so the
 * tool is always demoable. The optional Claude-powered analysis lives in ai.js.
 *
 * Exposes: window.ResumeAnalyzer.analyze(resumeText, jobDescription?)
 */
(function () {
  "use strict";

  // Bullets that begin with one of these read as ownership + impact.
  const STRONG_VERBS = [
    "accelerated", "achieved", "acquired", "adapted", "administered", "advised",
    "analyzed", "architected", "automated", "boosted", "built", "centralized",
    "championed", "coached", "collaborated", "conceived", "consolidated",
    "constructed", "converted", "coordinated", "created", "cut", "decreased",
    "delivered", "deployed", "designed", "developed", "devised", "directed",
    "doubled", "drove", "earned", "eliminated", "enabled", "engineered",
    "enhanced", "established", "exceeded", "executed", "expanded", "expedited",
    "facilitated", "forecasted", "formulated", "founded", "generated", "grew",
    "guided", "headed", "identified", "implemented", "improved", "increased",
    "influenced", "initiated", "innovated", "instituted", "integrated",
    "introduced", "launched", "led", "leveraged", "maintained", "managed",
    "maximized", "mentored", "migrated", "modernized", "negotiated", "optimized",
    "orchestrated", "overhauled", "oversaw", "pioneered", "planned", "produced",
    "programmed", "propelled", "prototyped", "rearchitected", "rebuilt",
    "redesigned", "reduced", "refactored", "reengineered", "released",
    "resolved", "restructured", "revamped", "saved", "scaled", "secured",
    "shipped", "simplified", "slashed", "spearheaded", "standardized",
    "streamlined", "strengthened", "supervised", "tested", "trained",
    "transformed", "tripled", "unified", "upgraded", "won",
    "wrote", "authored", "owned", "ran", "conducted", "researched",
    "presented", "validated", "documented", "completed", "debugged", "processed"
  ];
  const STRONG_VERB_SET = new Set(STRONG_VERBS);

  // Phrases that signal passive, duty-listing language instead of achievement.
  const WEAK_PHRASES = [
    "responsible for", "worked on", "helped with", "duties included",
    "tasked with", "in charge of", "assisted with", "involved in",
    "participated in", "contributed to", "experience with", "responsibilities included"
  ];

  // Overused filler that recruiters are trained to ignore.
  const CLICHES = [
    "team player", "hard worker", "hard-working", "go-getter", "go getter",
    "synergy", "think outside the box", "results-driven", "results driven",
    "detail-oriented", "detail oriented", "self-starter", "self starter",
    "best of breed", "hit the ground running", "value add", "value-add",
    "fast-paced", "proven track record", "dynamic", "proactive", "guru",
    "ninja", "rockstar", "wheelhouse", "win-win", "thought leader"
  ];

  const STOPWORDS = new Set([
    "the", "and", "for", "with", "you", "your", "are", "our", "will", "have",
    "has", "this", "that", "from", "they", "their", "them", "but", "not", "all",
    "can", "who", "what", "when", "where", "how", "why", "which", "into", "out",
    "about", "over", "under", "than", "then", "such", "more", "most", "some",
    "any", "each", "other", "able", "must", "should", "would", "could", "may",
    "etc", "per", "via", "use", "used", "using", "work", "working", "role",
    "team", "teams", "years", "year", "experience", "strong", "good", "great",
    "ability", "skills", "skill", "knowledge", "including", "include", "across",
    "within", "well", "new", "also", "both", "plus", "looking", "seeking",
    "ideal", "candidate", "candidates", "job", "company", "position", "preferred",
    "required", "requirements", "responsibilities", "qualifications", "you'll",
    "we", "us", "is", "to", "of", "in", "on", "an", "as", "at", "be", "by",
    "or", "it", "a", "i", "e", "g"
  ]);

  // Known multi-word / acronym skills help keyword detection where simple
  // tokenisation would split or miss them.
  const TECH_SKILLS = [
    "machine learning", "deep learning", "data science", "natural language processing",
    "computer vision", "ci/cd", "rest api", "graphql", "node.js", "react native",
    "ruby on rails", "spring boot", "version control", "unit testing",
    "test automation", "agile", "scrum", "kanban", "kubernetes", "docker",
    "terraform", "aws", "azure", "gcp", "javascript", "typescript", "python",
    "java", "golang", "rust", "kotlin", "swift", "php", "sql", "postgresql",
    "mongodb", "redis", "kafka", "spark", "hadoop", "tableau", "power bi",
    "figma", "git", "linux", "microservices", "tensorflow", "pytorch",
    "flutter", "django", "flask", "express", "next.js", "vue", "angular"
  ];

  // ---- Small text helpers --------------------------------------------------

  function wordCount(text) {
    const m = text.trim().match(/\S+/g);
    return m ? m.length : 0;
  }

  function clamp(n, lo, hi) {
    return Math.max(lo, Math.min(hi, n));
  }

  // Pull out the lines that carry experience content. Prefer real bullet
  // markers; if the resume was pasted without them, fall back to substantial
  // sentence-like lines so the verb/metric analysis still has something to read.
  function getContentLines(text) {
    const lines = text.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
    const bulletRe = /^([•\-\*–•●▪▪◦‣·]|\d+[.)])\s+/;
    const bullets = lines
      .filter((l) => bulletRe.test(l))
      .map((l) => l.replace(bulletRe, "").trim())
      .filter((l) => l.length > 0);

    if (bullets.length >= 3) return { lines: bullets, hadBullets: true };

    const sentences = lines.filter((l) => wordCount(l) >= 5 && /[a-z]/i.test(l));
    return { lines: sentences, hadBullets: bullets.length > 0 };
  }

  function firstWord(line) {
    const m = line.toLowerCase().match(/[a-z']+/);
    return m ? m[0] : "";
  }

  const METRIC_RE = /(\$\s?\d|\d+\s?%|\b\d+(?:\.\d+)?\s?(?:x|k|m|bn|billion|million|thousand)\b|\b\d{1,3}(?:,\d{3})+\b|\b\d{2,}\b)/i;

  function hasMetric(line) {
    return METRIC_RE.test(line);
  }

  function countOccurrences(haystack, needles) {
    let count = 0;
    const found = [];
    for (const n of needles) {
      const re = new RegExp("\\b" + n.replace(/[.*+?^${}()|[\]\\]/g, "\\$&") + "\\b", "i");
      if (re.test(haystack)) {
        count++;
        found.push(n);
      }
    }
    return { count, found };
  }

  // ---- Category scorers ----------------------------------------------------
  // Each returns { score 0-100, status, detail, items: [] }.

  function statusFor(score) {
    if (score >= 75) return "pass";
    if (score >= 50) return "warn";
    return "fail";
  }

  function scoreContact(text) {
    const items = [];
    let score = 0;
    const hasEmail = /[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/i.test(text);
    const hasPhone = /(\+?\d[\d\s().-]{7,}\d)/.test(text);
    const hasLinkedIn = /linkedin\.com\//i.test(text);
    const hasGitHub = /github\.com\//i.test(text);
    const hasSite = /(https?:\/\/|www\.)[^\s]+/i.test(text);

    if (hasEmail) { score += 40; items.push("Email address found"); }
    else items.push("No email address detected");
    if (hasPhone) { score += 20; items.push("Phone number found"); }
    else items.push("No phone number detected");
    if (hasLinkedIn) { score += 20; items.push("LinkedIn profile linked"); }
    else items.push("No LinkedIn profile linked");
    if (hasGitHub || hasSite) { score += 20; items.push("Portfolio / GitHub link found"); }
    else items.push("No portfolio or GitHub link");

    return {
      score,
      status: statusFor(score),
      detail: "Recruiters need a fast way to reach you and verify your work.",
      items
    };
  }

  function scoreActionVerbs(content) {
    const lines = content.lines;
    if (lines.length === 0) {
      return { score: 0, status: "fail", detail: "No experience bullets detected.", items: ["Add bulleted accomplishments under each role."] };
    }
    let strong = 0;
    for (const l of lines) {
      if (STRONG_VERB_SET.has(firstWord(l))) strong++;
    }
    const ratio = strong / lines.length;
    const weak = countOccurrences(content.joined, WEAK_PHRASES);

    let score = Math.round(ratio * 100);
    score -= Math.min(20, weak.count * 6); // passive phrasing drags the score, but never zeroes a resume with real verbs
    score = clamp(score, 0, 100);

    const items = [
      `${strong} of ${lines.length} bullets start with a strong action verb (${Math.round(ratio * 100)}%)`
    ];
    if (weak.count) items.push(`Passive phrasing found: "${weak.found.slice(0, 3).join('", "')}"`);
    else items.push("No passive 'responsible for' style phrasing");

    return {
      score,
      status: statusFor(score),
      detail: "Lead each bullet with a verb that shows ownership and outcome.",
      items
    };
  }

  function scoreQuantified(content) {
    const lines = content.lines;
    if (lines.length === 0) {
      return { score: 0, status: "fail", detail: "No bullets to measure.", items: ["Add measurable accomplishments."] };
    }
    let withMetric = 0;
    for (const l of lines) if (hasMetric(l)) withMetric++;
    const ratio = withMetric / lines.length;

    // Most resumes don't need every bullet quantified — reward reaching ~half.
    const score = clamp(Math.round((ratio / 0.5) * 100), 0, 100);
    const items = [
      `${withMetric} of ${lines.length} bullets include a number, %, or $ amount (${Math.round(ratio * 100)}%)`
    ];
    if (ratio < 0.3) items.push("Aim for measurable impact in most bullets, e.g. 'cut load time by 40%'.");
    else if (ratio < 0.5) items.push("Good start — quantify a few more accomplishments.");
    else items.push("Strong use of measurable impact.");

    return {
      score,
      status: statusFor(score),
      detail: "Numbers turn claims into evidence a recruiter can trust.",
      items
    };
  }

  function scoreSections(text) {
    const lower = text.toLowerCase();
    const checks = [
      { key: "experience", re: /\b(experience|employment|work history|professional background)\b/, label: "Experience" },
      { key: "education", re: /\b(education|academic|degree|university|bachelor|master)\b/, label: "Education" },
      { key: "skills", re: /\b(skills|technologies|technical skills|competencies|tools)\b/, label: "Skills" },
      { key: "summary", re: /\b(summary|profile|objective|about)\b/, label: "Summary / Profile" },
      { key: "projects", re: /\b(projects|portfolio|publications|certifications?)\b/, label: "Projects / Certs" }
    ];
    const present = [];
    const missing = [];
    for (const c of checks) (c.re.test(lower) ? present : missing).push(c.label);

    // Experience, Education and Skills are the core; the others are bonus.
    let score = 0;
    if (/\b(experience|employment|work history)\b/.test(lower)) score += 40;
    if (/\b(education|degree|university|bachelor|master)\b/.test(lower)) score += 25;
    if (/\b(skills|technologies|competencies|tools)\b/.test(lower)) score += 25;
    if (present.includes("Summary / Profile")) score += 5;
    if (present.includes("Projects / Certs")) score += 5;
    score = clamp(score, 0, 100);

    const items = [];
    if (present.length) items.push("Found: " + present.join(", "));
    if (missing.length) items.push("Missing: " + missing.join(", "));

    return {
      score,
      status: statusFor(score),
      detail: "Clear, standard headings help both recruiters and ATS parsers.",
      items
    };
  }

  function scoreBrevity(text, content) {
    const words = wordCount(text);
    const items = [`Resume length: ${words} words`];
    let score = 100;

    if (words < 200) { score -= 45; items.push("Too short — add detail to your experience and skills."); }
    else if (words < 350) { score -= 15; items.push("On the short side for most roles."); }
    else if (words > 1200) { score -= 35; items.push("Quite long — tighten to the most relevant 1–2 pages."); }
    else if (words > 900) { score -= 12; items.push("Slightly long — trim weaker bullets."); }
    else items.push("Length is in a healthy range.");

    // Penalise very long bullets that bury the achievement.
    const longBullets = content.lines.filter((l) => wordCount(l) > 32).length;
    if (longBullets > 0) {
      score -= Math.min(20, longBullets * 6);
      items.push(`${longBullets} overly long bullet${longBullets > 1 ? "s" : ""} (>32 words) — split or trim.`);
    }
    score = clamp(score, 0, 100);

    return {
      score,
      status: statusFor(score),
      detail: "Tight, scannable writing respects a recruiter's 6-second first pass.",
      items
    };
  }

  function scoreHygiene(text, content) {
    const items = [];
    let score = 100;

    const pronouns = (text.match(/\b(i|me|my|myself)\b/gi) || []).length;
    if (pronouns > 2) {
      score -= Math.min(20, pronouns * 3);
      items.push(`First-person pronouns used ${pronouns}× — resumes usually omit "I/my".`);
    } else {
      items.push("No overuse of first-person pronouns");
    }

    const cliche = countOccurrences(text, CLICHES);
    if (cliche.count) {
      score -= Math.min(30, cliche.count * 10);
      items.push(`Cliché buzzwords: "${cliche.found.slice(0, 3).join('", "')}"`);
    } else {
      items.push("No tired buzzwords detected");
    }

    const hasDates = /\b(19|20)\d{2}\b/.test(text);
    if (hasDates) items.push("Dates present for timeline context");
    else { score -= 15; items.push("No years/dates found — add timeframes to roles."); }

    if (!content.hadBullets) {
      score -= 15;
      items.push("Few or no bullet points — use bullets for accomplishments.");
    }

    score = clamp(score, 0, 100);
    return {
      score,
      status: statusFor(score),
      detail: "Clean, parser-friendly formatting keeps you out of the reject pile.",
      items
    };
  }

  function scoreKeywords(text, jd) {
    const resumeLower = text.toLowerCase();
    const jdLower = jd.toLowerCase();

    // Frequency-ranked single words from the job description.
    const freq = new Map();
    const tokens = jdLower.match(/[a-z][a-z.+#-]{2,}/g) || [];
    for (const t of tokens) {
      const w = t.replace(/[.\-]+$/, "");
      if (w.length < 3 || STOPWORDS.has(w)) continue;
      freq.set(w, (freq.get(w) || 0) + 1);
    }
    const ranked = [...freq.entries()]
      .sort((a, b) => b[1] - a[1])
      .slice(0, 20)
      .map((e) => e[0]);

    // Multi-word / acronym skills explicitly named in the JD.
    const multi = TECH_SKILLS.filter((s) => jdLower.includes(s));

    const candidates = [...new Set([...multi, ...ranked])].slice(0, 24);
    const matched = [];
    const missing = [];
    for (const k of candidates) {
      if (resumeLower.includes(k)) matched.push(k);
      else missing.push(k);
    }

    const matchRate = candidates.length ? Math.round((matched.length / candidates.length) * 100) : 0;
    return {
      provided: true,
      matched,
      missing,
      matchRate,
      score: matchRate,
      status: statusFor(matchRate)
    };
  }

  // ---- Suggestion synthesis ------------------------------------------------

  // Purpose-built advice per category — never reuses positive findings.
  function adviceFor(c) {
    switch (c.id) {
      case "contact": {
        const gaps = c.items
          .filter((i) => /^No /.test(i))
          .map((i) => i.replace(/^No /, "").replace(/ (detected|found|linked)$/, ""));
        return gaps.length
          ? "Add the contact details you're missing: " + gaps.join(", ") + "."
          : "Make sure your email, phone, and a portfolio/LinkedIn link are all present.";
      }
      case "verbs":
        return "Replace passive phrasing like “responsible for” and “worked on” — start each bullet with a strong verb such as led, built, or shipped.";
      case "impact":
        return "Quantify more bullets: add a number, %, or $ amount so each line shows the scale of your impact.";
      case "sections":
        return "Use clear, standard headings (Experience, Education, Skills) so recruiters and ATS parsers can find everything.";
      case "brevity":
        return "Tighten the resume — aim for roughly 400–800 words and keep each bullet to one or two lines.";
      case "hygiene": {
        const cl = c.items.find((i) => /^Cliché buzzwords/i.test(i));
        return cl
          ? "Cut filler buzzwords and let achievements speak — drop " + cl.replace(/^Cliché buzzwords:\s*/i, "") + "."
          : "Drop first-person pronouns and cliché buzzwords, and add dates to every role.";
      }
      default:
        return c.detail || ("Improve " + c.label + ".");
    }
  }

  function buildSuggestions(categories, keywords) {
    const out = [];
    const sorted = [...categories].sort(
      (a, b) => b.weight * (100 - b.score) - a.weight * (100 - a.score)
    );

    for (const c of sorted) {
      if (c.id === "keywords") continue; // handled with specifics below
      if (c.score >= 82) continue;
      let priority = "low";
      if (c.score < 50 && c.weight >= 14) priority = "high";
      else if (c.score < 70) priority = "medium";

      out.push({ priority, category: c.label, text: adviceFor(c) });
    }

    if (keywords && keywords.provided && keywords.missing.length) {
      out.push({
        priority: keywords.matchRate < 50 ? "high" : "medium",
        category: "Keyword match",
        text: `Weave in missing job keywords where you genuinely have the experience: ${keywords.missing.slice(0, 6).join(", ")}.`
      });
    }

    const order = { high: 0, medium: 1, low: 2 };
    out.sort((a, b) => order[a.priority] - order[b.priority]);
    return out.slice(0, 7);
  }

  function ratingFor(score) {
    if (score >= 85) return "Excellent";
    if (score >= 70) return "Strong";
    if (score >= 50) return "Fair";
    return "Needs work";
  }

  // ---- Public entry point --------------------------------------------------

  function analyze(resumeText, jobDescription) {
    const text = (resumeText || "").trim();
    const jd = (jobDescription || "").trim();

    const content = getContentLines(text);
    content.joined = content.lines.join("\n").toLowerCase();

    const cats = [];
    cats.push({ id: "contact", label: "Contact & links", weight: 10, ...scoreContact(text) });
    cats.push({ id: "verbs", label: "Action verbs", weight: 16, ...scoreActionVerbs(content) });
    cats.push({ id: "impact", label: "Quantified impact", weight: 20, ...scoreQuantified(content) });
    cats.push({ id: "sections", label: "Section structure", weight: 12, ...scoreSections(text) });
    cats.push({ id: "brevity", label: "Length & readability", weight: 12, ...scoreBrevity(text, content) });
    cats.push({ id: "hygiene", label: "ATS hygiene", weight: 13, ...scoreHygiene(text, content) });

    let keywords = { provided: false, matched: [], missing: [], matchRate: 0 };
    if (jd) {
      const kw = scoreKeywords(text, jd);
      keywords = kw;
      cats.push({ id: "keywords", label: "Job keyword match", weight: 17, ...kw });
    }

    // Weighted overall, renormalised across whatever categories are present.
    const totalWeight = cats.reduce((s, c) => s + c.weight, 0);
    const overall = Math.round(cats.reduce((s, c) => s + c.score * c.weight, 0) / totalWeight);

    const metricsCount = content.lines.filter(hasMetric).length;

    return {
      engine: "instant",
      overall,
      rating: ratingFor(overall),
      categories: cats,
      keywords,
      suggestions: buildSuggestions(cats, keywords),
      stats: {
        words: wordCount(text),
        bullets: content.lines.length,
        metrics: metricsCount
      }
    };
  }

  window.ResumeAnalyzer = { analyze };
})();
