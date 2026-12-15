# ProTrain AI Implementation Status

**Status:** Implemented (Phases 0–3)  
**Date:** 10 December 2026  
**Related plans:** [openai-protrain.md](./openai-protrain.md), [key-problems-with-training-platforms.md](./key-problems-with-training-platforms.md), `.cursor/plans/protrain_ai_integration_08494109.plan.md`

---

## Architecture delivered

All generative AI traffic is owned by NestJS `src/ai/` (`AiModule`). Web (`protrain-client`) and mobile (`protrain-mobile`) call the same JWT-scoped APIs and never hold `OPENAI_API_KEY`.

| Layer | Location |
|---|---|
| Provider | `AiProvider` + `OpenAiResponsesProvider` + `NoopAiProvider` (`AI_PROVIDER=openai\|noop`) |
| Jobs / usage | `ai_jobs`, `ai_usage` tables + services |
| Tutor persistence | `ai_conversations`, `ai_messages` |
| Feature flags | `Organization.whiteLabelingConfig.ai.*` (+ `AI_FEATURES_DEFAULT_ENABLED`) |
| Quotas | `AI_ORG_MONTHLY_TOKEN_CAP` via `AiUsageService` |
| Migration | `src/migrations/1742400000000-CreateAiTables.ts` |

Env vars are documented in `.env-example` (`OPENAI_*`, `AI_*`).

---

## Enhancements shipped (Part A)

| ID | Feature | Backend | Web | Mobile |
|---|---|---|---|---|
| A1 | Question / explanation generation | `POST /admin/ai/generate-questions`, `generate-explanations` | Test form + document upload | Document upload Generate with AI |
| A2 | Document parse AI fallback | `POST /tests/parse-document?aiFallback=true`, `document-extract` | AI fallback toggle | AI fallback toggle |
| A3 | Post-attempt explanations | `POST /ai/explanations` | Explain this on results | Explain this + card |
| A4 | Personalised home next-steps | `recommendedActionItems` + learning path | Carousel links + learning path card | Carousel links + home learning path |
| A5 | Report narratives / at-risk coaching | `report-narrative`, `at-risk-intervention` | Summarise + Suggest intervention | Summarise with AI |
| A6 | Open-ended grading assist | Listener + `accept-grade-suggestion` + answer AI columns | Pending results Accept | AI grade suggestion card |
| A7 | Translation post-edit / simplify | `POST /admin/ai/translation-post-edit` | API via `ai-service` (admin) | API available in `ai-service` |

---

## New features shipped (Part B)

| ID | Feature | Backend | Clients |
|---|---|---|---|
| B1 | Adaptive learning paths | `GET /ai/learning-path`, `AiPersonalisationService` | Home learning-path cards (web + mobile) |
| B2 | Grounded course tutor | `POST /ai/tutor` | Ask ProTrain on course pages |
| B3 | Adaptive practice drills | `POST /ai/practice` | Practice weak areas on mobile results |
| B4 | Question quality review | `POST /admin/ai/quality-review` | Used from admin generation flows / API |
| B5 | AI usage / jobs | `GET /admin/ai/usage`, `GET /admin/ai/jobs` | `ai-service` methods |

---

## SA research alignment

| Research gap | How ProTrain AI addresses it |
|---|---|
| Personalised learning paths | Deterministic skill profile from tags/results/digital-skills + AI study brief |
| Rapid content creation | Generate questions + LLM document fallback with human review |
| Actionable analytics | Report narrative + at-risk interventions on existing KPIs |
| Continuous learning | Practice drills + post-attempt explanations + home next steps |
| Multilingual | Keep Google MT; AI post-edit/simplify for quality |
| Offline-first | Not an LLM feature; explanations/paths are cacheable for later offline packs |

---

## Enablement checklist

1. Run migration `1742400000000-CreateAiTables`.
2. Set `OPENAI_API_KEY`, `AI_PROVIDER=openai`, model pins, `OPENAI_STORE=false`.
3. Enable org flags under `whiteLabelingConfig.ai` (or set `AI_FEATURES_DEFAULT_ENABLED=true` in non-prod).
4. Verify with `AI_PROVIDER=noop` in CI / local without keys.

---

## Integrity rules (enforced)

- Explanations / tutor refuse in-progress **exam** help
- Generated questions and exam grades require human confirmation
- Submit path never blocks on OpenAI (grading is async via event listener)
- Google Translate and 80% pass mark remain source of truth
