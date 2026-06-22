/*
 * app.js — UI wiring for ScanCV.
 *
 * Responsibilities: tab + engine switching, local file parsing (PDF/DOCX/TXT),
 * API-key persistence, running the chosen analysis engine, and rendering the
 * report (gauge, scorecard, fixes, keywords, AI rewrite).
 *
 * Both engines (analyzer.js, ai.js) return the same report shape, so a single
 * render path handles either.
 */
(function () {
  "use strict";

  const $ = (id) => document.getElementById(id);
  const KEY_STORE = "scancv.apikey";
  const MODEL_STORE = "scancv.model";

  // ---- Element refs --------------------------------------------------------
  const el = {
    tabPaste: $("tab-paste"), tabUpload: $("tab-upload"),
    panePaste: $("pane-paste"), paneUpload: $("pane-upload"),
    resume: $("resume-input"), jd: $("jd-input"),
    dropzone: $("dropzone"), fileInput: $("file-input"), fileStatus: $("file-status"),
    aiSettings: $("ai-settings"), apiKey: $("api-key"), model: $("model-select"),
    remember: $("remember-key"),
    analyzeBtn: $("analyze-btn"), formError: $("form-error"),
    loadSample: $("load-sample"),
    results: $("results"), gaugeFill: $("gauge-fill"), gaugeScore: $("gauge-score"),
    ratingPill: $("rating-pill"), engineBadge: $("engine-badge"),
    summary: $("summary-text"), statRow: $("stat-row"),
    catList: $("cat-list"), fixList: $("fix-list"),
    sideTitle: $("side-title"), sidePanel: $("side-panel"),
    rewritePanel: $("rewrite-panel"), rewriteBefore: $("rewrite-before"), rewriteAfter: $("rewrite-after"),
    rescanBtn: $("rescan-btn")
  };

  const GAUGE_CIRCUMFERENCE = 2 * Math.PI * 86; // r = 86 in the SVG
  const reduceMotion = window.matchMedia("(prefers-reduced-motion: reduce)").matches;

  let uploadedText = ""; // text parsed from an uploaded file

  // ---- Tab + engine switching ---------------------------------------------
  function setTab(which) {
    const paste = which === "paste";
    el.tabPaste.classList.toggle("is-active", paste);
    el.tabUpload.classList.toggle("is-active", !paste);
    el.tabPaste.setAttribute("aria-selected", String(paste));
    el.tabUpload.setAttribute("aria-selected", String(!paste));
    el.panePaste.classList.toggle("is-hidden", !paste);
    el.paneUpload.classList.toggle("is-hidden", paste);
  }
  el.tabPaste.addEventListener("click", () => setTab("paste"));
  el.tabUpload.addEventListener("click", () => setTab("upload"));

  function currentEngine() {
    const checked = document.querySelector('input[name="engine"]:checked');
    return checked ? checked.value : "instant";
  }
  document.querySelectorAll('input[name="engine"]').forEach((r) =>
    r.addEventListener("change", () => {
      el.aiSettings.classList.toggle("is-hidden", currentEngine() !== "ai");
    })
  );

  // ---- File parsing (lazy-load libraries on demand) ------------------------
  const loaded = {};
  function loadScript(url) {
    if (loaded[url]) return loaded[url];
    loaded[url] = new Promise((resolve, reject) => {
      const s = document.createElement("script");
      s.src = url;
      s.onload = resolve;
      s.onerror = () => reject(new Error("Failed to load " + url));
      document.head.appendChild(s);
    });
    return loaded[url];
  }

  async function parsePDF(file) {
    await loadScript(window.__libs.pdf);
    window.pdfjsLib.GlobalWorkerOptions.workerSrc = window.__libs.pdfWorker;
    const buf = await file.arrayBuffer();
    const pdf = await window.pdfjsLib.getDocument({ data: buf }).promise;
    let text = "";
    for (let p = 1; p <= pdf.numPages; p++) {
      const page = await pdf.getPage(p);
      const content = await page.getTextContent();
      // Reconstruct line breaks from the y-position of each text run.
      let lastY = null;
      for (const item of content.items) {
        const y = item.transform[5];
        if (lastY !== null && Math.abs(y - lastY) > 4) text += "\n";
        text += item.str + " ";
        lastY = y;
      }
      text += "\n";
    }
    return text;
  }

  async function parseDOCX(file) {
    await loadScript(window.__libs.mammoth);
    const buf = await file.arrayBuffer();
    const result = await window.mammoth.extractRawText({ arrayBuffer: buf });
    return result.value;
  }

  function parseTXT(file) {
    return file.text();
  }

  async function handleFile(file) {
    if (!file) return;
    const name = file.name.toLowerCase();
    el.fileStatus.className = "file-status";
    el.fileStatus.textContent = "Parsing " + file.name + "…";
    try {
      let text = "";
      if (name.endsWith(".pdf")) text = await parsePDF(file);
      else if (name.endsWith(".docx")) text = await parseDOCX(file);
      else if (name.endsWith(".txt")) text = await parseTXT(file);
      else throw new Error("Unsupported file type. Use PDF, DOCX or TXT.");

      uploadedText = text.replace(/[ \t]+\n/g, "\n").trim();
      if (uploadedText.length < 40) throw new Error("Couldn't read enough text from that file. Try pasting instead.");

      const words = (uploadedText.match(/\S+/g) || []).length;
      el.fileStatus.className = "file-status ok";
      el.fileStatus.textContent = "✓ " + file.name + " — " + words + " words ready";
    } catch (e) {
      uploadedText = "";
      el.fileStatus.className = "file-status err";
      el.fileStatus.textContent = "✕ " + e.message;
    }
  }

  el.fileInput.addEventListener("change", (e) => handleFile(e.target.files[0]));
  ["dragover", "dragenter"].forEach((ev) =>
    el.dropzone.addEventListener(ev, (e) => { e.preventDefault(); el.dropzone.classList.add("is-drag"); })
  );
  ["dragleave", "drop"].forEach((ev) =>
    el.dropzone.addEventListener(ev, (e) => { e.preventDefault(); el.dropzone.classList.remove("is-drag"); })
  );
  el.dropzone.addEventListener("drop", (e) => {
    if (e.dataTransfer.files && e.dataTransfer.files[0]) handleFile(e.dataTransfer.files[0]);
  });

  // ---- API key persistence -------------------------------------------------
  (function restoreKey() {
    const saved = localStorage.getItem(KEY_STORE);
    if (saved) { el.apiKey.value = saved; el.remember.checked = true; }
    const savedModel = localStorage.getItem(MODEL_STORE);
    if (savedModel) el.model.value = savedModel;
  })();
  el.remember.addEventListener("change", () => {
    if (el.remember.checked) localStorage.setItem(KEY_STORE, el.apiKey.value.trim());
    else localStorage.removeItem(KEY_STORE);
  });
  el.apiKey.addEventListener("input", () => {
    if (el.remember.checked) localStorage.setItem(KEY_STORE, el.apiKey.value.trim());
  });
  el.model.addEventListener("change", () => localStorage.setItem(MODEL_STORE, el.model.value));

  // ---- Run analysis --------------------------------------------------------
  function getResumeText() {
    const isUpload = !el.paneUpload.classList.contains("is-hidden");
    return (isUpload ? uploadedText : el.resume.value).trim();
  }

  function setBusy(on) {
    el.analyzeBtn.classList.toggle("is-busy", on);
    el.analyzeBtn.disabled = on;
  }

  async function runAnalysis() {
    el.formError.textContent = "";
    const resume = getResumeText();
    const jd = el.jd.value.trim();
    const engine = currentEngine();

    if (resume.length < 40) {
      el.formError.textContent = "Add your resume first — paste the text or upload a file.";
      return;
    }

    if (engine === "ai") {
      const key = el.apiKey.value.trim();
      if (!key) { el.formError.textContent = "Enter your Anthropic API key, or switch to the Instant engine."; return; }
      setBusy(true);
      try {
        const report = await window.ResumeAI.analyze({ resume, jobDescription: jd, apiKey: key, model: el.model.value });
        render(report);
      } catch (e) {
        el.formError.textContent = e.message || "Something went wrong.";
      } finally {
        setBusy(false);
      }
      return;
    }

    // Instant engine — synchronous, but show the busy state briefly for feedback.
    setBusy(true);
    setTimeout(() => {
      try {
        const report = window.ResumeAnalyzer.analyze(resume, jd);
        render(report);
      } catch (e) {
        el.formError.textContent = "Analysis failed: " + e.message;
      } finally {
        setBusy(false);
      }
    }, reduceMotion ? 0 : 350);
  }
  el.analyzeBtn.addEventListener("click", runAnalysis);

  // ---- Rendering -----------------------------------------------------------
  function bandClass(status) {
    return status === "pass" ? "pass" : status === "warn" ? "warn" : "fail";
  }

  function animateGauge(score) {
    const band = score >= 75 ? "var(--pass)" : score >= 50 ? "var(--warn)" : "var(--fail)";
    el.gaugeFill.style.stroke = band;
    el.ratingPill.style.color = band;
    const offset = GAUGE_CIRCUMFERENCE * (1 - score / 100);

    // Skip the animation when motion is reduced or the page is hidden
    // (rAF is throttled while hidden, which would leave the number stuck).
    if (reduceMotion || document.hidden) {
      el.gaugeFill.style.transition = reduceMotion ? "none" : "";
      el.gaugeFill.style.strokeDashoffset = offset;
      el.gaugeScore.textContent = score;
      return;
    }

    el.gaugeFill.style.transition = "";
    el.gaugeFill.style.strokeDashoffset = GAUGE_CIRCUMFERENCE;
    requestAnimationFrame(() => { el.gaugeFill.style.strokeDashoffset = offset; });
    // Count the number up to match the arc.
    const start = performance.now();
    const dur = 1100;
    (function step(now) {
      const t = Math.min(1, (now - start) / dur);
      const eased = 1 - Math.pow(1 - t, 3);
      el.gaugeScore.textContent = Math.round(score * eased);
      if (t < 1) requestAnimationFrame(step);
      else el.gaugeScore.textContent = score; // guarantee exact final value
    })(start);
  }

  function renderStats(report) {
    el.statRow.innerHTML = "";
    const stats = report.stats || {};
    const chips = [];
    if (typeof stats.words === "number") chips.push(["Words", stats.words]);
    if (typeof stats.bullets === "number") chips.push(["Bullets", stats.bullets]);
    if (typeof stats.metrics === "number") chips.push(["Metrics", stats.metrics]);
    if (report.keywords && report.keywords.provided) chips.push(["Keyword fit", report.keywords.matchRate + "%"]);
    for (const [label, num] of chips) {
      const c = document.createElement("div");
      c.className = "stat-chip";
      c.innerHTML = `<span class="stat-num">${num}</span><span class="stat-label">${label}</span>`;
      el.statRow.appendChild(c);
    }
    el.statRow.style.display = chips.length ? "flex" : "none";
  }

  function renderCategories(report) {
    el.catList.innerHTML = "";
    report.categories.forEach((c, i) => {
      const band = bandClass(c.status);
      const row = document.createElement("div");
      row.className = "cat";
      const items = (c.items || []).slice(0, 3)
        .map((it) => `<li>${escapeHTML(it)}</li>`).join("");
      row.innerHTML = `
        <div class="cat-head">
          <span class="cat-status bg-${band}"></span>
          <span class="cat-name">${escapeHTML(c.label)}</span>
        </div>
        <div class="cat-bar"><div class="cat-bar-fill bg-${band}" data-score="${c.score}"></div></div>
        <div class="cat-score s-${band}">${c.score}</div>
        ${c.detail ? `<p class="cat-detail">${escapeHTML(c.detail)}</p>` : ""}
        ${items ? `<ul class="cat-items">${items}</ul>` : ""}
      `;
      el.catList.appendChild(row);
      const fill = row.querySelector(".cat-bar-fill");
      const apply = () => { fill.style.width = c.score + "%"; };
      if (reduceMotion) apply();
      else setTimeout(apply, 120 + i * 70);
    });
  }

  function renderFixes(report) {
    el.fixList.innerHTML = "";
    if (!report.suggestions || !report.suggestions.length) {
      el.fixList.innerHTML = `<li class="empty-note">No major issues — this resume is in good shape.</li>`;
      return;
    }
    for (const s of report.suggestions) {
      const li = document.createElement("li");
      li.className = "fix-item";
      li.innerHTML = `<span class="fix-pri pri-${s.priority}">${s.priority}</span><span class="fix-text">${escapeHTML(s.text)}</span>`;
      el.fixList.appendChild(li);
    }
  }

  function renderSide(report) {
    const kw = report.keywords;
    if (kw && kw.provided) {
      el.sideTitle.textContent = "Keyword match";
      const onChips = kw.matched.map((k) => `<span class="chip chip-on">${escapeHTML(k)}</span>`).join("");
      const offChips = kw.missing.map((k) => `<span class="chip chip-off">${escapeHTML(k)}</span>`).join("");
      el.sidePanel.innerHTML = `
        <p class="kw-meta">${kw.matchRate}% of target keywords present (${kw.matched.length}/${kw.matched.length + kw.missing.length}).</p>
        ${onChips ? `<div class="kw-group"><p class="kw-group-label">Matched</p><div class="chips">${onChips}</div></div>` : ""}
        ${offChips ? `<div class="kw-group"><p class="kw-group-label">Missing — add where true</p><div class="chips">${offChips}</div></div>` : ""}
      `;
      return;
    }

    // No JD: show strengths (AI) or top-scoring categories (instant).
    el.sideTitle.textContent = "What's working";
    let strengths = report.strengths;
    if (!strengths || !strengths.length) {
      strengths = report.categories
        .filter((c) => c.score >= 82)
        .map((c) => `${c.label} — ${c.score >= 95 ? "excellent" : "strong"}`);
    }
    if (strengths.length) {
      el.sidePanel.innerHTML =
        `<ul class="strength-list">${strengths.map((s) => `<li><span class="tick">✓</span>${escapeHTML(s)}</li>`).join("")}</ul>
         <p class="empty-note" style="margin-top:14px">Add a job description above to score keyword fit against a specific role.</p>`;
    } else {
      el.sidePanel.innerHTML = `<p class="empty-note">Add a job description above to score keyword fit against a specific role.</p>`;
    }
  }

  function renderRewrite(report) {
    if (report.rewrite && report.rewrite.before && report.rewrite.after) {
      el.rewriteBefore.textContent = report.rewrite.before;
      el.rewriteAfter.textContent = report.rewrite.after;
      el.rewritePanel.classList.remove("is-hidden");
    } else {
      el.rewritePanel.classList.add("is-hidden");
    }
  }

  function render(report) {
    el.ratingPill.textContent = report.rating;
    el.engineBadge.textContent = report.engine === "ai"
      ? "analysed by Claude" : "instant heuristic scan";
    el.summary.textContent = report.summary
      || `This resume scores ${report.overall}/100 — ${report.rating.toLowerCase()}. See the scorecard and fixes below.`;

    renderStats(report);
    renderCategories(report);
    renderFixes(report);
    renderSide(report);
    renderRewrite(report);

    el.results.classList.remove("is-hidden");
    animateGauge(report.overall);
    el.results.scrollIntoView({ behavior: reduceMotion ? "auto" : "smooth", block: "start" });
  }

  function escapeHTML(s) {
    return String(s).replace(/[&<>"']/g, (c) =>
      ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  }

  // ---- Sample resume (mixed quality, so the demo surfaces real findings) ---
  const SAMPLE = `JORDAN AVERY
Senior Software Engineer
jordan.avery@email.com  ·  (555) 281-4470  ·  linkedin.com/in/jordanavery  ·  San Francisco, CA

SUMMARY
Software engineer responsible for building web applications across the stack. Hard worker
and team player looking for a new role where I can grow.

EXPERIENCE
Software Engineer — Brightpath Labs (2021–Present)
• Built and shipped a customer analytics dashboard in React that increased daily active users by 32%.
• Reduced API p95 response time by 40% by introducing Redis caching and optimising N+1 queries.
• Led the migration of a Rails monolith to 6 microservices, cutting deploy time from 45 to 8 minutes.
• Responsible for code reviews and release management across a team of five engineers.
• Worked on the internal design system adopted by 12 product teams.
• Mentored two junior engineers, both promoted within a year.

Junior Developer — Nimbus Software (2019–2021)
• Helped with feature work and bug fixes across the Node.js and PostgreSQL backend.
• Shipped a new billing system serving 5,000 customers with zero downtime at launch.
• Wrote an automated test suite that lifted coverage from 45% to 82%.
• Automated nightly data exports, saving roughly 6 hours of manual work each week.

EDUCATION
B.Sc. Computer Science — State University (2019)

SKILLS
JavaScript, TypeScript, React, Node.js, PostgreSQL, Redis, Docker, AWS, Git`;

  el.loadSample.addEventListener("click", () => {
    setTab("paste");
    el.resume.value = SAMPLE;
    el.resume.focus();
    el.resume.scrollTop = 0;
  });

  // ---- Reset ---------------------------------------------------------------
  el.rescanBtn.addEventListener("click", () => {
    el.results.classList.add("is-hidden");
    window.scrollTo({ top: 0, behavior: reduceMotion ? "auto" : "smooth" });
  });
})();
