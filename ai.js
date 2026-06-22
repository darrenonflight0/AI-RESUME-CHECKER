/*
 * ai.js — Genuine AI analysis powered by the Claude API.
 *
 * Calls Anthropic's Messages API directly from the browser using the user's own
 * key (stored only in their browser's localStorage). Structured outputs keep the
 * response a reliable JSON shape, which is then normalised into the same report
 * structure the instant engine produces so the UI can render either one.
 *
 * Browser calls require the `anthropic-dangerous-direct-browser-access` header.
 * The key is sent straight to api.anthropic.com — never to any server of ours,
 * because there is no server. This is a static page.
 *
 * Exposes: window.ResumeAI.analyze({ resume, jobDescription, apiKey, model })
 */
(function () {
  "use strict";

  const ENDPOINT = "https://api.anthropic.com/v1/messages";
  const API_VERSION = "2023-06-01";

  const SYSTEM_PROMPT = [
    "You are a senior technical recruiter and professional resume reviewer with",
    "15 years of experience screening candidates and coaching applicants.",
    "You give specific, honest, actionable feedback — never generic praise.",
    "Judge the resume the way a hiring manager skimming 200 applications would:",
    "reward measurable impact, strong action verbs, clarity, and relevance;",
    "penalise vague duty-listing, clichés, and noise. When a target job",
    "description is provided, assess fit against it. Score strictly: a 90+ is a",
    "resume you would forward to a hiring manager without edits."
  ].join(" ");

  // Structured-output schema. additionalProperties:false is required throughout.
  const SCHEMA = {
    type: "object",
    properties: {
      overall: { type: "integer", description: "Overall score 0-100" },
      rating: { type: "string", enum: ["Excellent", "Strong", "Fair", "Needs work"] },
      summary: { type: "string", description: "1-2 sentence verdict in the recruiter's voice" },
      categories: {
        type: "array",
        items: {
          type: "object",
          properties: {
            label: { type: "string" },
            score: { type: "integer" },
            assessment: { type: "string", description: "One concrete sentence" }
          },
          required: ["label", "score", "assessment"],
          additionalProperties: false
        }
      },
      strengths: { type: "array", items: { type: "string" } },
      improvements: {
        type: "array",
        items: {
          type: "object",
          properties: {
            priority: { type: "string", enum: ["high", "medium", "low"] },
            suggestion: { type: "string" }
          },
          required: ["priority", "suggestion"],
          additionalProperties: false
        }
      },
      keyword_analysis: {
        type: "object",
        properties: {
          matched: { type: "array", items: { type: "string" } },
          missing: { type: "array", items: { type: "string" } }
        },
        required: ["matched", "missing"],
        additionalProperties: false
      },
      bullet_rewrite: {
        type: "object",
        properties: {
          before: { type: "string", description: "A weak bullet quoted from the resume" },
          after: { type: "string", description: "A stronger rewrite with impact" }
        },
        required: ["before", "after"],
        additionalProperties: false
      }
    },
    required: [
      "overall", "rating", "summary", "categories", "strengths",
      "improvements", "keyword_analysis", "bullet_rewrite"
    ],
    additionalProperties: false
  };

  function buildUserMessage(resume, jd) {
    let msg = "Review the following resume.\n\n<resume>\n" + resume + "\n</resume>\n\n";
    if (jd) {
      msg += "Assess fit against this target job description, and base the keyword " +
        "analysis on it:\n\n<job_description>\n" + jd + "\n</job_description>";
    } else {
      msg += "No job description was provided. Leave keyword_analysis.matched and " +
        "keyword_analysis.missing as empty arrays, and judge the resume on general best practice.";
    }
    msg += "\n\nReturn your full analysis as JSON matching the required schema. " +
      "Pick the single weakest real bullet from the resume for bullet_rewrite.";
    return msg;
  }

  // Map the AI's JSON into the report shape app.js renders.
  function normalize(ai, hadJD) {
    const statusFor = (s) => (s >= 75 ? "pass" : s >= 50 ? "warn" : "fail");
    return {
      engine: "ai",
      overall: ai.overall,
      rating: ai.rating,
      summary: ai.summary,
      categories: (ai.categories || []).map((c) => ({
        id: c.label.toLowerCase().replace(/\s+/g, "-"),
        label: c.label,
        score: c.score,
        status: statusFor(c.score),
        detail: c.assessment,
        items: []
      })),
      strengths: ai.strengths || [],
      suggestions: (ai.improvements || []).map((i) => ({
        priority: i.priority,
        category: "AI",
        text: i.suggestion
      })),
      keywords: {
        provided: hadJD,
        matched: ai.keyword_analysis ? ai.keyword_analysis.matched : [],
        missing: ai.keyword_analysis ? ai.keyword_analysis.missing : [],
        matchRate: ai.keyword_analysis && (ai.keyword_analysis.matched.length + ai.keyword_analysis.missing.length)
          ? Math.round(
              (ai.keyword_analysis.matched.length /
                (ai.keyword_analysis.matched.length + ai.keyword_analysis.missing.length)) * 100
            )
          : 0
      },
      rewrite: ai.bullet_rewrite || null
    };
  }

  function friendlyError(status, body) {
    if (status === 401) return "Invalid API key. Check the key and try again.";
    if (status === 403) return "This key doesn't have access to the selected model.";
    if (status === 429) return "Rate limited by the API. Wait a moment and retry.";
    if (status === 400) {
      const m = body && body.error && body.error.message;
      return "Request rejected: " + (m || "bad request") + ".";
    }
    if (status >= 500) return "Anthropic's API had a server error. Try again shortly.";
    return "Request failed (HTTP " + status + ").";
  }

  async function analyze(opts) {
    const { resume, jobDescription, apiKey, model } = opts;
    const jd = (jobDescription || "").trim();

    const body = {
      model: model || "claude-opus-4-8",
      max_tokens: 4000,
      system: SYSTEM_PROMPT,
      messages: [{ role: "user", content: buildUserMessage(resume.trim(), jd) }],
      output_config: { format: { type: "json_schema", schema: SCHEMA } }
    };

    let res;
    try {
      res = await fetch(ENDPOINT, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-api-key": apiKey,
          "anthropic-version": API_VERSION,
          "anthropic-dangerous-direct-browser-access": "true"
        },
        body: JSON.stringify(body)
      });
    } catch (e) {
      throw new Error("Network error reaching the API. Check your connection.");
    }

    if (!res.ok) {
      let parsed = null;
      try { parsed = await res.json(); } catch (e) { /* ignore */ }
      throw new Error(friendlyError(res.status, parsed));
    }

    const data = await res.json();
    const textBlock = (data.content || []).find((b) => b.type === "text");
    if (!textBlock) throw new Error("The model returned no analysis. Try again.");

    let ai;
    try {
      ai = JSON.parse(textBlock.text);
    } catch (e) {
      throw new Error("Could not parse the model's response. Try again.");
    }

    return normalize(ai, !!jd);
  }

  window.ResumeAI = { analyze };
})();
