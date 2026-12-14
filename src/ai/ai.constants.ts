/**
 * Injection token and shared constants for the ProTrain AI module.
 */

/** DI token for the configured {@link AiProvider} implementation. */
export const AI_PROVIDER_TOKEN = 'AI_PROVIDER_TOKEN';

/** Product feature surfaces that consume the AI provider. */
export enum AiFeature {
    GENERATION = 'generation',
    EXPLANATION = 'explanation',
    GRADING = 'grading',
    INSIGHTS = 'insights',
    PERSONALISATION = 'personalisation',
    TUTOR = 'tutor',
    PRACTICE = 'practice',
    DOCUMENT_PARSE = 'document_parse',
    QUALITY_REVIEW = 'quality_review',
    TRANSLATION_POST_EDIT = 'translation_post_edit',
}

/** Async AI job lifecycle states. */
export enum AiJobStatus {
    PENDING = 'pending',
    PROCESSING = 'processing',
    COMPLETED = 'completed',
    FAILED = 'failed',
}

/** Default chat / structured-output model when OPENAI_MODEL_DEFAULT is unset. */
export const AI_DEFAULT_MODEL = 'gpt-4o-mini';

/** Default grading model when OPENAI_MODEL_GRADING is unset. */
export const AI_DEFAULT_GRADING_MODEL = 'gpt-4o-mini';

/** Cache TTL (seconds) for generated explanations. */
export const AI_EXPLANATION_CACHE_TTL_SECONDS = 60 * 60 * 24;

/** Soft monthly org token budget when AI_ORG_MONTHLY_TOKEN_CAP is unset. */
export const AI_DEFAULT_ORG_MONTHLY_TOKEN_CAP = 2_000_000;
