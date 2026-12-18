---
name: Private practice tests
overview: Persist AI “Practice weak areas” as a real takeable training test owned by one learner. The owner and admins can see and review it; other learners cannot. Practice stays off official exams, maxAttempts, leaderboards, and KPIs, but still creates a labelled Results row.
todos:
  - id: schema-visibility
    content: Migration + Test entity/DTOs (isPersonalPractice, ownerUserId, sourceTestId); enforce visibility in findAll, findOne, getTestForAttempt
    status: completed
  - id: ai-persist
    content: Extend POST /ai/practice to persist a training test for the caller and return testId
    status: completed
  - id: metrics-exclusions
    content: Exclude personal practice from eligible tests, leaderboard, knowledge %, admin KPIs, reminders, XP
    status: completed
  - id: mobile-ux
    content: Start practice CTA, Home Practice for you section, Practice badge on results
    status: completed
  - id: web-ux
    content: Past Results practice CTA, home split, admin list badge + owner
    status: completed
isProject: false
---

# User-private practice tests

## Why invitations are not enough

[`TestInvitation`](c:\Users\chris\OneDrive\Documents\Work\Projects\Legend\ProTrain\pro-train\src\test\entities\test-invitation.entity.ts) only narrows **exam reminder recipients**. Learner catalogs use [`TestService.findAll`](c:\Users\chris\OneDrive\Documents\Work\Projects\Legend\ProTrain\pro-train\src\test\test.service.ts) (org/branch + exam window + Digital Skills assignment). [`getTestForAttempt`](c:\Users\chris\OneDrive\Documents\Work\Projects\Legend\ProTrain\pro-train\src\test\test.service.ts) only checks org/branch — anyone who knows `testId` can start it.

The working pattern is Digital Skills: **metadata on the test + enforce it in list, detail, and start-attempt**.

```mermaid
flowchart LR
  Fail[Failed official result]
  AI[POST /ai/practice]
  Persist[Create training test ownerUserId]
  Home[Home Practice for you]
  Take["/test/:id attempt"]
  Result[Results labelled Practice]
  Fail --> AI --> Persist
  Persist --> Home --> Take --> Result
```

## Data model

Add columns on `tests` (migration; `synchronize` is off):

- `isPersonalPractice` boolean not null default false
- `ownerUserId` uuid null (required when personal)
- `sourceTestId` int null (the official exam being practised)

Defaults when publishing from AI:

- `testType`: `training` (existing enum; not a new exam type)
- `examStartDate` / `examEndDate`: null (no exam window, no reminder cron)
- `maxAttempts`: high (e.g. 99) on **this row only** so official exam attempts are untouched
- `isActive`: true
- `courseId`: same course as `sourceTestId`

Do **not** add `TestType.PRACTICE`. A flag is cheaper than touching every `testType` filter.

## Backend: generate + visibility

**Publish from existing AI path** — extend [`AiPracticeService.generatePracticeTrainingQuiz`](c:\Users\chris\OneDrive\Documents\Work\Projects\Legend\ProTrain\pro-train\src\ai\services\ai-practice.service.ts) (called by [`POST /ai/practice`](c:\Users\chris\OneDrive\Documents\Work\Projects\Legend\ProTrain\pro-train\src\ai\ai.controller.ts)):

1. Generate draft questions from missed tags (current behaviour).
2. Create a `tests` row via [`TestService.create`](c:\Users\chris\OneDrive\Documents\Work\Projects\Legend\ProTrain\pro-train\src\test\test.service.ts) with nested questions, `isPersonalPractice`, `ownerUserId = scope.userId`, `sourceTestId` from the result the learner came from (add optional `sourceTestId` / `resultId` on [`GeneratePracticeDto`](c:\Users\chris\OneDrive\Documents\Work\Projects\Legend\ProTrain\pro-train\src\ai\dto)).
3. Return `{ testId, questions, metadata }` so clients can navigate to `/test/{testId}`.
4. Skip org-wide “new test” emails. Do not treat this as an official exam publish.

Reuse one latest practice test per `(ownerUserId, sourceTestId)` (update questions) to avoid clutter.

**Central visibility helper** used by `findAll`, `findOne`, and `getTestForAttempt`:

- Learner: personal practice only if `ownerUserId === scope.userId`
- Learner: org tests as today, **excluding** `isPersonalPractice` owned by others
- Admin / owner / master_admin: see personal practice in the org (filterable)

**Results / my-results:** exclude other learners’ practice results; include owner’s with a `isPersonalPractice` flag. Admins see them in admin results.

**Keep official metrics clean** (defensive even though dates are null):

- [`EligibleTestService`](c:\Users\chris\OneDrive\Documents\Work\Projects\Legend\ProTrain\pro-train\src\ranking\services\eligible-test.service.ts): `isPersonalPractice = false`
- [`leaderboard.service.ts` `updateUserScore`](c:\Users\chris\OneDrive\Documents\Work\Projects\Legend\ProTrain\pro-train\src\leaderboard\leaderboard.service.ts): skip practice results
- [`course.service.ts` knowledge %](c:\Users\chris\OneDrive\Documents\Work\Projects\Legend\ProTrain\pro-train\src\course\course.service.ts): skip practice
- Admin insights / pass rates / hardest tests: skip practice
- [`test-notification.service.ts`](c:\Users\chris\OneDrive\Documents\Work\Projects\Legend\ProTrain\pro-train\src\test\services\test-notification.service.ts): skip practice
- XP / Digital Skills plan listener: skip practice

## Mobile

[`test-results/[testId].tsx`](c:\Users\chris\OneDrive\Documents\Work\Projects\Legend\ProTrain\protrain-mobile\src\app\test-results\[testId].tsx): after generate, replace **Go to Training** with **Start practice** → `/test/{testId}`. Pass `sourceTestId` / `resultId`. Training stays progress-only.

[`(tabs)/index.tsx`](c:\Users\chris\OneDrive\Documents\Work\Projects\Legend\ProTrain\protrain-mobile\src\app\(tabs)\index.tsx): split `useTests` into **Practice for you** (`isPersonalPractice`) vs **Available tests** (official). Badge on [`test-card.tsx`](c:\Users\chris\OneDrive\Documents\Work\Projects\Legend\ProTrain\protrain-mobile\src\components\learner\test-card.tsx): Practice · Private. No exam dates; no “no attempts remaining” from the official exam.

[`results.tsx`](c:\Users\chris\OneDrive\Documents\Work\Projects\Legend\ProTrain\protrain-mobile\src\app\(tabs)\results.tsx) / result card: **Practice** badge; copy that it does not count toward compliance.

Reuse existing attempt UI in [`test/[testId].tsx`](c:\Users\chris\OneDrive\Documents\Work\Projects\Legend\ProTrain\protrain-mobile\src\app\test\[testId].tsx); backend access control is the gate.

## Web

[`past-results/page.tsx`](c:\Users\chris\OneDrive\Documents\Work\Projects\Legend\ProTrain\protrain-client\app\past-results\page.tsx): add the same Practice CTA (web has `generatePractice` in [`ai-service.ts`](c:\Users\chris\OneDrive\Documents\Work\Projects\Legend\ProTrain\protrain-client\services\ai-service.ts) with **no callers**).

Home [`tests-section.tsx`](c:\Users\chris\OneDrive\Documents\Work\Projects\Legend\ProTrain\protrain-client\components\tests-section.tsx): same split as mobile. Admin [`test-management.tsx`](c:\Users\chris\OneDrive\Documents\Work\Projects\Legend\ProTrain\protrain-client\components\tests\test-management.tsx): show owner name + Practice badge; do not mix into “publish exam” flows.

Types: add `isPersonalPractice`, `ownerUserId`, `sourceTestId` on `Test` in web + mobile `types`.

## Out of scope

- Changing exam 80% pass mark or official `maxAttempts`
- Auto-publishing practice as an org exam
- Using Training tab as the quiz catalog
