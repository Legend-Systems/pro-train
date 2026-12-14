---
name: ProTrain AI Integration
overview: Integrate generative AI into ProTrain via a backend-only AiModule that enhances existing authoring, results, home insights, and admin reports—then adds personalised learning paths, grading assist, and grounded tutoring—prioritising SA market gaps around personalisation, content creation speed, and actionable analytics.
todos:
  - id: phase-0-aimodule
    content: "Backend AiModule foundation: provider interface, OpenAI Responses client, AiJob/AiUsage entities, org feature flags, quotas, Noop provider for tests"
    status: completed
  - id: phase-1-authoring
    content: Admin AI question generation + LLM document-parse fallback; bulk explanation/hint fill; wire into web/mobile test builder and document upload review UIs
    status: completed
  - id: phase-1-explanations
    content: Learner post-submit Explain this on web/mobile results with cache-by-content-hash and exam-integrity guards
    status: completed
  - id: phase-2-learning-paths
    content: LearnerSkillProfileService + structured next-step recommendations; upgrade home carousel DTOs; wire recommendations into training-progress and post-result CTAs
    status: completed
  - id: phase-2-admin-insights
    content: AI report narratives, at-risk intervention suggestions, scheduled email briefs on existing AdminInsightsReportsService aggregates
    status: completed
  - id: phase-2-grading
    content: AI grading suggestions for essay/short_answer/fill_in_blank with admin accept/reject; do not block attempt submit
    status: completed
  - id: phase-3-tutor-practice
    content: Grounded course tutor chat + adaptive practice training tests from missed tags; optional translation post-edit/simplify
    status: completed
  - id: write-plan-doc
    content: After approval, write/update docs/ai plan artifact aligning openai-protrain.md with SA research priorities and this phased backlog
    status: completed
isProject: false
---

# ProTrain AI Enhancement & Feature Plan

## Current state

ProTrain is a multi-tenant employee training platform (org → branch → users) across three repos:

- **Backend** (`pro-train`): NestJS — courses, materials, tests (`exam` / `quiz` / `training`), questions/options, attempts, answers, results, XP/rewards, leaderboards, home insights, admin reports, digital-skills plans, Google Translate (en → pt-PT), communications
- **Web** (`protrain-client`): Next.js — learner home/courses/tests/results + admin authoring, reports, document upload, pending grading
- **Mobile** (`protrain-mobile`): Expo — learner tabs + admin stack; limited offline (React Query persist for admin reports only)

**There is no generative AI today.** Surfaces that feel “AI-shaped” are rule-based:

| Surface | Reality today |
|---|---|
| Home `recommendedActions` | Hard-coded strings from score/streak thresholds in `home-insights.service.ts` |
| Admin at-risk / skill gaps / KPIs | Threshold + SQL heuristics in `admin-insights-reports.service.ts` |
| Document → quiz | Template parser only (`quiz-document-parser.ts`) |
| `Question.explanation` / `hint` / `tags` / `difficulty` | Fields exist; rarely authored; weakly shown on results |
| Essay / short-answer / fill-in-blank | Not auto-marked (`answers.service.ts`) |
| Course recommendations (web client) | Typed client method; unused in UI; no matching backend route found |
| Digital Skills plan | Rule-based weak-area → module assignment |
| Training progress `PersonalizedInsightsDto` | DTO shape exists; not LLM-backed |

**Core pipeline AI sits on (does not replace):**

```text
Course → Materials + Tests → Questions/Options → Attempts → Answers → Results
         + tags/difficulty/explanation   + XP/streaks   + admin reports
```

---

## Why these investments (SA research → ProTrain fit)

From `docs/ai/key-problems-with-training-platforms.md`:

| Research gap | Fit for ProTrain AI | Priority |
|---|---|---|
| Adaptive / personalised learning paths & AI recommendations | Strong — tags, results, digital-skills, home carousel, training progress exist | Highest |
| AI-assisted rapid content creation | Strong — test builder + document upload already framed as “Generate Quiz” | Highest |
| Deeper actionable analytics | Strong — KPIs, at-risk, skill gaps, challenging questions already computed | High |
| Engagement / continuous learning | Medium–High — XP, streaks, training type, exam windows | High |
| Multilingual / accessibility | Partial — Google MT en→pt-PT exists; AI post-edit later | Medium |
| True offline-first | Platform work first; cache AI outputs for later offline use | Complementary |
| SETA / B-BBEE / WSP / ATR engines | Product reporting; AI can narrate exports later | Out of core AI v1 |
| HR/ERP SSO | Not AI | Out of scope |

**Strategy:** One backend `AiModule` owns all OpenAI traffic. Clients send IDs only. Ground learner answers in ProTrain content. Keep 80% pass mark, at-risk rules, and Google Translate. Enhance existing screens before building a chatbot.

---

## Architecture (locked)

```mermaid
flowchart LR
  Web[Next.js web] --> API[NestJS JWT + OrgBranchScope]
  Mobile[Expo mobile] --> API
  API --> Domain[Courses Tests Results Reports HomeInsights]
  Domain --> AI[AiModule]
  AI --> Provider[AiProvider]
  Provider --> OpenAI[OpenAI Responses + Structured Outputs]
  AI --> Jobs[AiJob + AiUsage]
```

Rules:

1. No OpenAI keys in clients
2. Clients send IDs; server loads scoped rows and builds prompts
3. `AiProvider` mirrors `TranslationProvider` (OpenAI + Noop for tests)
4. Sync for short explain/narrative; async jobs for bulk generation, document parse, grading
5. No vector DB in Phase 1–2; retrieval for tutor in Phase 3
6. Org feature flags + token quotas; `store: false`; POPIA-minimised prompts; human review for published questions and exam grades

Backend layout: `pro-train/src/ai/` (module, providers, generation/explanation/grading/insights/personalisation services, `AiJob` / `AiUsage`, controllers).

---

## Part A — Enhancements to existing features

These improve what ProTrain already has. Highest ROI because UI, data, and workflows exist.

### A1. AI question and explanation generation (admin)

**Enhances:** Test form (`test-form.tsx`), document upload (web + mobile), `POST /questions`, `Question.explanation` / `hint` / `difficulty` / `tags`, translation events on save.

**How**

1. Admin chooses “Generate with AI” (topic, course/material IDs, count, types, locale)
2. Backend loads scoped materials and returns Structured Output matching `CreateQuestionDto`
3. Same preview/review list as document parse; admin edits, rejects weak items, saves
4. Optional bulk “Fill missing explanations/hints” for an existing test
5. On save, existing translation jobs continue as today

**Why best for ProTrain**

- Content production is a top SA pain; ProTrain already owns authoring UX and question schema
- Explanations/hints exist but are rarely filled — generation unlocks post-attempt coaching without a schema rewrite
- Admin stays in control (draft → review → publish), required for safety/compliance training

---

### A2. Smarter document → quiz import

**Enhances:** `POST /tests/parse-document`, `QuizDocumentParserService`, web/mobile upload UIs already branded “Generate Quiz”.

**How**

1. Template parser runs first (cheap, reliable for well-formed docs)
2. If confidence is low, enqueue AI extract job
3. Return the same preview DTO the UI already understands
4. Admin confirms before create — AI never publishes a live exam

**Why**

- Real SOPs/PDFs rarely match the quiz template; admins reformat by hand today
- Keeps upload → preview → create; only upgrades extraction

---

### A3. Post-attempt explanations (“why was this wrong?”)

**Enhances:** Result screens (web `test-results`, mobile `test-results/[testId].tsx`), `Question.explanation`, `Answer.feedback`.

**How**

1. After submit only (never during in-progress **exam**)
2. Prefer stored `explanation`; else `POST /ai/explanations` with `{ attemptId, questionId }`
3. Model returns grounded JSON: mistake, correct concept, what to review
4. Cache by `questionId + locale + content hash`; optional “helpful?”; admin can approve save-back onto the question

**Why**

- Highest learner ROI on existing screens: today results show score, not teaching
- Attacks low engagement and repeated failure after the 80% pass mark
- Cache supports SA connectivity constraints without on-device models

---

### A4. Personalised home next-steps

**Enhances:** `HomeInsightsService.buildRecommendedActions`, web/mobile home carousel, training-progress insight DTOs.

**How**

1. Replace string-only tips with structured actions: `{ label, reason, courseId?, testId?, materialId? }`
2. Rank from failed tags, incomplete tests, upcoming exams, digital-skills weak areas (deterministic first)
3. Optional LLM one-liner in `en` / `pt-PT`
4. Cache per user 6–12 hours; do not call OpenAI on every home open
5. Tap opens existing course/test routes

**Why**

- Addresses lack of personalisation using carousel UI and signals ProTrain already has
- Improves completion without a new navigation product

---

### A5. Admin report narratives and at-risk coaching

**Enhances:** `AdminInsightsReportsService`, reports hub, scheduled PDF/CSV emails, at-risk list, communications drafts.

**How**

1. “Summarise this period” turns existing KPI/at-risk/challenging-question DTOs into an executive brief
2. Scheduled runs optionally embed the narrative above attachments
3. At-risk rows keep deterministic rules; AI adds why + suggested intervention (assign training test, remind before exam, review material X)
4. Admin must confirm before any email send

**Why**

- Admins already get tables; they struggle to turn them into action
- AI explains and suggests; it does not redefine pass/fail or at-risk thresholds
- Fits owner weekly/monthly coaching workflows already in product

---

### A6. AI-assisted grading for open-ended answers

**Enhances:** `AnswersService.autoMark` (MC/TF only today), pending results / mark-answer UI, `Answer.feedback`.

**How**

1. On `test.attempt.submitted`, unmarked essay/short_answer/fill_in_blank → enqueue grading job
2. Store suggestions (`aiSuggestedPoints`, `aiSuggestedFeedback`, `needsAdminReview`) — do not auto-finalise exams unless org opts in for training/quiz
3. Admin accepts/edits → existing `Result` recalculation
4. Submit path never waits on OpenAI

**Why**

- Open-ended items create admin backlog and slow learner feedback
- Suggestion-then-confirm preserves exam integrity and marker accountability

---

### A7. Translation quality / plain-language (later)

**Enhances:** Google Cloud Translation pipeline (sidecar tables, admin translation UI).

**How:** Keep Google for bulk MT; add OpenAI post-edit / “simplify” with admin approve.

**Why:** Multilingual/accessibility is an SA gap; ProTrain already has the job/sidecar model — do not replace Google wholesale.

---

## Part B — New AI-powered features

Capabilities that do not meaningfully exist as product features today.

### B1. Adaptive / personalised learning paths (priority new feature)

**What:** A per-learner skill profile and next-best learning path from assessment results, digital-skills weak areas, and behaviour — not one-size-fits-all tips.

**How it fits ProTrain**

```mermaid
flowchart TD
  Results[Failed answers + scores] --> Profile[LearnerSkillProfileService]
  Tags[Question.tags + difficulty] --> Profile
  Digi[Digital Skills weak areas] --> Profile
  Exams[Upcoming exam windows] --> Profile
  Profile --> Rank[Deterministic ranker]
  Rank --> Path[LearningPath DTO]
  Path --> Home[Home carousel CTAs]
  Path --> Progress[Training progress insights]
  Path --> ResultsUI[Post-result study plan]
  Path --> Practice[Adaptive practice training tests]
  Path --> LLM[Optional AI study brief + micro materials]
```

1. **`LearnerSkillProfileService`** — Aggregate missed `Question.tags`, low scores by course/test, digital-skills assignments, incomplete materials, engagement. Cache compute-on-read.
2. **Deterministic path builder (primary)** — Ordered steps: review material → training quiz → retake → exam prep. Respect branch visibility and attempt limits. Prefer `testType: training` for safe practice.
3. **AI layer (secondary)** — Personalised study brief; remedial micro-quiz from missed tags (new training test, does not consume exam `maxAttempts`); locale-aware copy.
4. **Surfaces** — Home carousel; training progress `personalizedInsights` / `recommendedTopics`; post-result “Your study plan”; admin org skill-gap heat + who needs which remedial path.
5. **Not in v1** — Mid-exam adaptive question switching; unexplained black-box ranking; global chatbot as the path.

**Why best for ProTrain**

- Directly addresses the research highlight: strong adaptive / personalised learning paths and AI recommendations
- Reuses tags, results, digital-skills, home insights, training tests — no greenfield LMS path engine
- Hybrid design (rules rank, AI explains/teaches) stays auditable for corporate/compliance training
- Improves completion and pass rates for learners and targeted remediation for admins

---

### B2. Grounded course tutor

**New:** Scoped chat (`AiConversation` / `AiMessage`) over course materials + explanations + learner’s own attempt.

**How:** Entry from course detail and result screens. Refuse exam answers while `in_progress` or for upcoming exam items. Start without vector DB; add embeddings later if needed.

**Why:** 24/7 study clarification; reduces policy-meaning interruptions. Phase 3 because of abuse controls, quotas, and grounding — do not lead with unbounded chat.

---

### B3. Adaptive practice / drill mode

**New:** Short `training` tests from historically missed tags/questions, outside official exam attempt caps.

**How:** CTA from failed results and learning path; creates/opens a training test; XP via existing rewards where applicable.

**Why:** Continuous learning + engagement gap; ProTrain already distinguishes `training` vs `exam`.

---

### B4. Question quality review (admin)

**New:** Pre-publish review — ambiguous wording, dual correct options, missing explanation, difficulty mismatch.

**How:** Run on test activate / import preview; show warnings in builder; admin decides.

**Why:** Challenging-questions reports show what learners miss, not whether the item is poorly written.

---

### B5. Admin AI usage and coaching queue

**New:** Owner usage dashboard (tokens, features, errors) and coaching queue combining at-risk + interventions + deep links.

**Why:** Cost control and turns A5 into a workflow, not only a paragraph.

---

## Admin vs learner value

### Admin (monitor performance)

| Capability | Type | Value |
|---|---|---|
| Generate questions / explanations / import messy docs | Enhance | Faster content rollout from SOPs |
| Report narrative + scheduled brief | Enhance | Actionable KPIs without spreadsheet interpretation |
| At-risk interventions | Enhance | Coaching instead of a passive list |
| Grading suggestions | Enhance | Clear open-ended backlog |
| Org skill-gap + path assignment | New (B1) | Close gaps tied to real weak tags |
| Question quality gate | New | Fewer unfair/ambiguous exams |
| AI usage quotas | New | Controllable cost / POPIA posture |

### Learners (courses / tests)

| Capability | Type | Value |
|---|---|---|
| Explain missed questions | Enhance | Learn from failure, not just see a score |
| Personalised next steps on home | Enhance | Clear “what to do next” |
| Personalised learning path + study brief | New | Training matched to weak areas |
| Adaptive practice drills | New | Safe improvement before exams |
| Grounded tutor | New | Study help without cheating on live exams |
| Faster graded feedback on essays | Enhance | Less waiting on pending marks |

---

## Phased delivery

### Phase 0 — Foundation

`AiModule`, config, `AiProvider`, `AiJob` / `AiUsage`, org flags + quotas, Noop provider tests. No learner UX yet.

### Phase 1 — Authoring + learner explanations

A1, A2, A3 on web and mobile.

**Exit:** Admin generates a draft test from a course/doc; learner gets a post-submit explanation without exam leakage.

### Phase 2 — Personalisation, admin insights, grading

B1 + A4 + A5 + A6.

**Exit:** Home/path CTAs deep-link to real courses/tests; owners get monthly narrative; essays get suggested grades for review.

### Phase 3 — Tutor, practice, translation polish

B2, B3, A7, B4 as needed.

**Exit:** Grounded course Q&A with refusal rules; practice tests do not consume exam attempts.

### Phase 4 — Later

Vision/diagram questions, Azure OpenAI for residency, certificate summaries, compliance-narrative helpers. Offline pack caching of explanations/paths (platform + AI cache), not on-device LLMs.

---

## Non-goals (v1)

- Calling OpenAI from Next.js or Expo
- Replacing Google Translate or the 80% pass rule
- Blocking test submit on AI
- Global ChatGPT-style home chatbot
- Fine-tuning custom models before labelled eval data exists
- Full SETA/B-BBEE scoring engine as an “AI feature”
- True offline course packs (track separately; AI degrades gracefully offline)

---

## Success criteria

- Admins create usable assessments faster with human review still required
- Learners receive grounded post-attempt teaching and a clear next study step
- Admins act on at-risk/skill-gap insights with suggested interventions
- Every AI feature is org-flagged, usage-metered, tenant-scoped, and exam-safe
- Same APIs power web and mobile

---

## Key integration files

| Area | Path |
|---|---|
| Question fields | `pro-train/src/questions/entities/question.entity.ts` |
| Auto-mark | `pro-train/src/answers/answers.service.ts` |
| Home recommendations | `pro-train/src/home-insights/home-insights.service.ts` |
| At-risk / skill gaps | `pro-train/src/reports/services/admin-insights-reports.service.ts` |
| Document parse | `pro-train/src/test/utils/quiz-document-parser.ts` |
| Digital skills plan | `pro-train/src/digital-skills/services/digital-skills-plan.service.ts` |
| Progress insight DTOs | `pro-train/src/training_progress/dto/progress-analytics.dto.ts` |
| Prior AI notes | `pro-train/docs/ai/openai-protrain.md` |
| SA research | `pro-train/docs/ai/key-problems-with-training-platforms.md` |
