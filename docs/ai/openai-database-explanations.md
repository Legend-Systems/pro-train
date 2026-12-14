# OpenAI, ProTrain APIs, and Database Manipulation

**Purpose:** Exact explanation of how ProTrain AI uses APIs and how (and when) it reads/writes the MySQL database.  
**Scope:** NestJS backend (`pro-train`), consumed by Next.js (`protrain-client`) and Expo (`protrain-mobile`).  
**Code root:** `src/ai/`

---

## 1. Short answer

| Layer | What happens |
|---|---|
| **OpenAI** | Called only from the Nest backend over the **OpenAI Responses HTTP API** (`openai` SDK → `client.responses.create`). OpenAI never connects to ProTrain’s MySQL database. |
| **ProTrain HTTP APIs** | Web/mobile call Nest routes under `/ai/*` and `/admin/ai/*` (plus `POST /tests/parse-document` with `aiFallback`). Clients never call OpenAI. |
| **Database** | Nest AI **services** use **TypeORM repositories** inside the same process. They **read** domain tables to build prompts, and **write** only specific AI/audit/suggestion tables (and grade fields when an admin accepts). They do **not** publish live questions/tests by inserting into `questions` / `tests` from the model output alone. |

```text
Web / Mobile
    │  JWT + JSON (IDs / prompts only)
    ▼
Nest Controllers  (/ai, /admin/ai, /tests/parse-document)
    │
    ▼
Ai*Service  (feature flags, quotas, prompt build)
    │                          │
    │ TypeORM read/write       │ HTTP
    ▼                          ▼
MySQL (ProTrain DB)        OpenAI Responses API
```

OpenAI sees **prompt text** built on the server. It does **not** execute SQL.

---

## 2. Two different “APIs”

### 2.1 ProTrain REST API (app → backend)

Authenticated with JWT (`JwtAuthGuard` + org/branch scope).

**Learner** — `AiController` (`src/ai/ai.controller.ts`), base path `/ai`:

| Method | Path | Service | Typical DB effect |
|---|---|---|---|
| `POST` | `/ai/explanations` | `AiExplanationService` | **Read** `test_attempts`, `tests`, `questions`. **Write** `ai_usage`. Explanation text returned in response (cache in memory/CacheModule, not a permanent `questions.explanation` write). |
| `GET` | `/ai/learning-path` | `AiPersonalisationService` | **Read** results, tags, digital-skills, etc. Optional OpenAI study brief. **Write** `ai_usage` if LLM used. Path returned in JSON only. |
| `POST` | `/ai/tutor` | `AiTutorService` | **Write** `ai_conversations` / `ai_messages`. **Read** course/materials for grounding. **Write** `ai_usage`. |
| `POST` | `/ai/practice` | `AiPracticeService` | **Read** history/tags. OpenAI draft quiz. **Write** `ai_usage` (and jobs if used). Does **not** insert a published `tests` / `questions` row by itself. |

**Admin / owner** — `AiAdminController` (`src/ai/ai-admin.controller.ts`), base path `/admin/ai`:

| Method | Path | Service | Typical DB effect |
|---|---|---|---|
| `POST` | `/admin/ai/generate-questions` | `AiGenerationService` | **Read** materials. **Write** `ai_jobs` + `ai_usage`. Returns **draft** questions in JSON. |
| `POST` | `/admin/ai/generate-explanations` | `AiGenerationService` | **Read** `questions`. **Write** `ai_jobs` + `ai_usage`. Returns draft explanation text (does not auto-update `questions.explanation`). |
| `POST` | `/admin/ai/document-extract` | `AiDocumentParseService` | OpenAI extract → draft questions JSON. Usage logged. |
| `POST` | `/admin/ai/report-narrative` | `AiInsightsService` | Aggregates in request body → narrative JSON. Usage logged. |
| `POST` | `/admin/ai/at-risk-intervention` | `AiInsightsService` | Learner row in body → intervention JSON. Usage logged. |
| `POST` | `/admin/ai/quality-review` | `AiGenerationService` | Draft questions in body → review JSON. Usage logged. |
| `POST` | `/admin/ai/accept-grade-suggestion` | `AiGradingService.applyGradeSuggestion` | **Writes** `answers` (apply or clear suggestions / final marks). |
| `POST` | `/admin/ai/translation-post-edit` | `AiTranslationPostEditService` | Rewritten text in JSON only. Usage logged. |
| `GET` | `/admin/ai/usage` | `AiUsageService` | **Read** `ai_usage`. |
| `GET` | `/admin/ai/jobs` | `AiJobService` | **Read** `ai_jobs`. |

**Related non-`/ai` endpoint:**

| Method | Path | Behaviour |
|---|---|---|
| `POST` | `/tests/parse-document?aiFallback=true` (or form field) | Template parser first. If zero questions and fallback enabled, Nest calls `AiDocumentParseService` and returns the same preview DTO. Still a **preview** until admin creates a test via the normal test-create API. |

Clients (`services/ai-service.ts` on web/mobile) only talk to these Nest routes.

### 2.2 OpenAI Responses API (backend → OpenAI)

Implemented in `src/ai/providers/openai-responses.provider.ts`.

- Config: `OPENAI_API_KEY`, `OPENAI_MODEL_DEFAULT`, `OPENAI_MODEL_GRADING`, `OPENAI_STORE` (documented in `.env-example`).
- Provider selection: `AI_PROVIDER=openai` or `noop` (`NoopAiProvider` for tests/CI — no network).
- Call shape:

```ts
await client.responses.create({
  model,
  store: false,   // do not retain prompts for OpenAI storage/training dashboards
  input: [
    { role: 'system', content: system },
    { role: 'user', content: user },
  ],
  text: {
    format: {
      type: 'json_schema',
      name: schemaName,
      strict: true,
      schema,
    },
  },
});
```

- Structured features use JSON Schema (`src/ai/schemas/ai-json-schemas.ts`).
- Free-text features (tutor reply, translation post-edit) use `generateText` → same Responses API without schema.
- Token counts from the response are passed to `AiUsageService.logUsage`.

**Important:** OpenAI never receives a database connection string. It only receives server-built prompt strings (question text, material titles/snippets, aggregates, learner answer text for grading, etc.).

---

## 3. How the backend builds a prompt (read path)

Typical pattern inside every `Ai*Service`:

1. **Auth / scope** — Controller injects `OrgBranchScope` (`orgId`, `userId`, `branchId`, role).
2. **Feature flag** — `AiFeatureFlagsService.isEnabled(orgId, feature)` reads `organizations.whiteLabelingConfig.ai.*` (defaults from `AI_FEATURES_DEFAULT_ENABLED`).
3. **Quota** — `AiUsageService.assertWithinQuota(orgId)` sums this month’s tokens from `ai_usage` vs `AI_ORG_MONTHLY_TOKEN_CAP`.
4. **Load rows with TypeORM** — e.g. attempt + question for explanations; materials for generation; unmarked answers for grading.
5. **Build system + user messages in Nest** — clients send IDs or short prompts, not full answer keys from the client for explanations.
6. **Call `AiProvider.generateStructured` / `generateText`**.
7. **Log usage** (and often an `ai_jobs` row for longer admin jobs).
8. **Return `StandardResponse` JSON** to the client.

Example (explanations):

1. Client: `POST /ai/explanations` `{ attemptId, questionId }`.
2. Service loads attempt; rejects if not owned / not submitted / in-progress **exam**.
3. If `questions.explanation` already set → return it (`source: 'question'`) — **no OpenAI call**.
4. Else check CacheModule by content hash → may skip OpenAI.
5. Else OpenAI call → return explanation in HTTP response; log `ai_usage`. Does **not** automatically `UPDATE questions SET explanation = ...` (save-back would be a separate admin-approved step if added later).

---

## 4. What the AI layer writes to MySQL (write path)

Migration: `src/migrations/1742400000000-CreateAiTables.ts`.

### 4.1 Dedicated AI tables (always owned by AiModule)

| Table | Entity | Written by | Contents |
|---|---|---|---|
| `ai_jobs` | `AiJob` | `AiJobService` via generation/document-style flows | Job lifecycle: `pending` → `processing` → `completed` / `failed`; `inputPayload` / `resultPayload` JSON; token counts; `orgId`, `userId`, `feature`. |
| `ai_usage` | `AiUsage` | `AiUsageService.logUsage` after nearly every provider call | Per-call meter: feature, model, input/output tokens, success, latency, optional `jobId`. |
| `ai_conversations` | `AiConversation` | `AiTutorService.createConversation` | Org-scoped tutor thread metadata (`courseId`, `resultId`, title). |
| `ai_messages` | `AiMessage` | `AiTutorService.ask` | User and assistant message rows for that conversation. |

These tables are **observability, metering, and tutor history**. They are not the course catalogue.

### 4.2 Domain table writes that AI *does* perform

#### `answers` — grading assist only

Columns added by the AI migration:

- `aiSuggestedPoints` (nullable decimal)
- `aiSuggestedFeedback` (nullable text)
- `needsAdminReview` (boolean)

**Automatic suggestion write** (`AiGradingService`):

1. Domain event `test.attempt.submitted` fires after a normal submit (submit itself does **not** wait on OpenAI).
2. Listener loads unmarked open-ended answers (`essay` / `short_answer` / `fill_in_blank`).
3. For each, calls OpenAI → then **`answerRepository.save`** with suggestion fields only.
4. Does **not** set `isMarked` / final `pointsAwarded` here.

**Human apply / discard** (`POST /admin/ai/accept-grade-suggestion`):

- `accept: false` → clears suggestion columns via TypeORM update.
- `accept: true` → sets `pointsAwarded`, `feedback`, `isMarked = true`, `markedByUserId`, `markedAt`, `isCorrect`, clears `needsAdminReview`.

So final scoring is still an **admin-confirmed DB write** through the AI admin API (TypeORM), not OpenAI writing scores.

### 4.3 Domain tables AI reads but does **not** auto-publish into

| Table / area | AI read? | AI auto-insert/update published content? |
|---|---|---|
| `questions` / options | Yes (generation context, explanations, grading rubric) | **No** — drafts returned to UI; admin saves via existing test/question create APIs |
| `tests` | Yes (type, integrity checks) | **No** for practice drafts / generated quizzes |
| `course_materials` | Yes (titles/descriptions for prompts) | **No** |
| `results` / attempts | Yes (personalisation, integrity) | Submit/result creation remains the normal attempt pipeline |
| `organizations` | Yes (feature flags JSON) | AI does not rewrite org config as part of generation |

When an admin clicks “save” on generated questions in the web/mobile UI, that uses the **existing** test/question creation endpoints/services — the same path as manual authoring — not a silent OpenAI→`INSERT INTO questions` pipeline inside the provider.

---

## 5. End-to-end examples

### 5.1 Admin: Generate questions

```text
1. UI → POST /admin/ai/generate-questions { prompt, materialIds?, count? }
2. AiGenerationService:
   - flag + quota
   - SELECT course_materials (scoped)
   - INSERT ai_jobs (pending → processing)
   - OpenAI Responses API (structured draft questions)
   - INSERT ai_usage
   - UPDATE ai_jobs completed + resultPayload
3. HTTP response: { questions: [...] }  // drafts only
4. Admin edits in UI → existing create-test / create-question APIs
   → INSERT into tests / questions / question_options (normal product path)
   → translation events as today
```

### 5.2 Learner: Explain this

```text
1. UI → POST /ai/explanations { attemptId, questionId }
2. AiExplanationService:
   - SELECT attempt, test, question
   - Guard: must be submitted; block in-progress exam
   - If question.explanation present → return (no OpenAI)
   - Else cache miss → OpenAI → INSERT ai_usage → return JSON
3. UI renders explanation
4. questions.explanation row unchanged unless a separate admin save-back exists
```

### 5.3 Learner submit → AI grade suggestion → admin accept

```text
1. UI → normal POST submit attempt (existing TestAttempts flow)
2. Auto-mark MC/TF; create Result as today
3. Event test.attempt.submitted
4. AiGradingService listener (async):
   - OpenAI for each unmarked open-ended answer
   - UPDATE answers SET aiSuggestedPoints, aiSuggestedFeedback, needsAdminReview
5. Admin UI → POST /admin/ai/accept-grade-suggestion { answerId, accept: true, ... }
6. UPDATE answers SET pointsAwarded, isMarked, feedback, markedByUserId, ...
```

### 5.4 Tutor chat

```text
1. POST /ai/tutor { courseId } → INSERT ai_conversations
2. POST /ai/tutor { conversationId, message }
   - INSERT ai_messages (user)
   - SELECT course materials for grounding
   - OpenAI generateText (refuse exam cheating in policy)
   - INSERT ai_messages (assistant)
   - INSERT ai_usage
```

---

## 6. What is *not* happening

- OpenAI is **not** given direct MySQL access.
- The `openai` package is **not** imported in Next.js or Expo.
- Generated questions are **not** live exams until an admin persists them through normal APIs.
- Test **submit** does **not** block on OpenAI; grading suggestions are event-driven.
- Google Cloud Translation remains a separate pipeline; AI translation post-edit only returns rewritten text for admin use (`POST /admin/ai/translation-post-edit`).
- Pass mark (80%) and deterministic at-risk rules are **not** redefined by the model; AI narrates/suggests around them.

---

## 7. Configuration that controls API + DB behaviour

| Variable | Role |
|---|---|
| `AI_PROVIDER` | `openai` (live API) or `noop` (fixtures, no OpenAI HTTP) |
| `OPENAI_API_KEY` | Auth for OpenAI Responses API |
| `OPENAI_MODEL_DEFAULT` / `OPENAI_MODEL_GRADING` | Model selection |
| `OPENAI_STORE` | Documented; Responses calls use `store: false` |
| `AI_ORG_MONTHLY_TOKEN_CAP` | Soft cap enforced via `ai_usage` sums |
| `AI_FEATURES_DEFAULT_ENABLED` | Default when org JSON flags unset |
| `whiteLabelingConfig.ai.*` | Per-org feature toggles (explanations, generation, gradingAssist, tutor, etc.) |

---

## 8. File map (for implementers)

| Concern | Path |
|---|---|
| Learner HTTP API | `src/ai/ai.controller.ts` |
| Admin HTTP API | `src/ai/ai-admin.controller.ts` |
| OpenAI HTTP client | `src/ai/providers/openai-responses.provider.ts` |
| Provider contract | `src/ai/providers/ai-provider.interface.ts` |
| DB entities (AI) | `src/ai/entities/*` |
| Migration | `src/migrations/1742400000000-CreateAiTables.ts` |
| Grading DB writes | `src/ai/services/ai-grading.service.ts` |
| Tutor DB writes | `src/ai/services/ai-tutor.service.ts` |
| Jobs / usage | `src/ai/services/ai-job.service.ts`, `ai-usage.service.ts` |
| Answer suggestion columns | `src/answers/entities/answer.entity.ts` |
| Implementation status | `docs/ai/ai-implementation-status.md` |

---

## 9. One-line summary

**ProTrain calls OpenAI over the Responses API from Nest; Nest reads MySQL to ground prompts and writes only AI audit/tutor/suggestion rows (plus final grades when an admin accepts). Publishing courses and tests still goes through the normal ProTrain create/update APIs after human review.**
