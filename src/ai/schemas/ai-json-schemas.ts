/**
 * Shared JSON Schema objects for OpenAI structured outputs (strict mode).
 */

const draftQuestionSchema = {
    type: 'object',
    additionalProperties: false,
    properties: {
        questionText: { type: 'string' },
        questionType: {
            type: 'string',
            enum: [
                'multiple_choice',
                'true_false',
                'short_answer',
                'essay',
                'fill_in_blank',
            ],
        },
        points: { type: 'number' },
        explanation: { type: 'string' },
        hint: { type: 'string' },
        difficulty: { type: 'string' },
        tags: {
            type: 'array',
            items: { type: 'string' },
        },
        options: {
            type: 'array',
            items: {
                type: 'object',
                additionalProperties: false,
                properties: {
                    optionText: { type: 'string' },
                    isCorrect: { type: 'boolean' },
                    orderIndex: { type: 'number' },
                },
                required: ['optionText', 'isCorrect', 'orderIndex'],
            },
        },
    },
    required: [
        'questionText',
        'questionType',
        'points',
        'explanation',
        'hint',
        'difficulty',
        'tags',
        'options',
    ],
} as const;

export const DRAFT_QUESTIONS_SCHEMA: Record<string, unknown> = {
    type: 'object',
    additionalProperties: false,
    properties: {
        questions: {
            type: 'array',
            items: draftQuestionSchema,
        },
    },
    required: ['questions'],
};

/**
 * Practice weak-area quizzes are taken in the existing selectable-option UI
 * (multiple choice / true-false). Open-ended types are excluded so generated
 * private practice tests never include short_answer, essay, or fill_in_blank.
 */
const practiceQuestionSchema = {
    type: 'object',
    additionalProperties: false,
    properties: {
        questionText: { type: 'string' },
        questionType: {
            type: 'string',
            enum: ['multiple_choice', 'true_false'],
        },
        points: { type: 'number' },
        explanation: { type: 'string' },
        hint: { type: 'string' },
        difficulty: { type: 'string' },
        tags: {
            type: 'array',
            items: { type: 'string' },
        },
        options: {
            type: 'array',
            items: {
                type: 'object',
                additionalProperties: false,
                properties: {
                    optionText: { type: 'string' },
                    isCorrect: { type: 'boolean' },
                    orderIndex: { type: 'number' },
                },
                required: ['optionText', 'isCorrect', 'orderIndex'],
            },
        },
    },
    required: [
        'questionText',
        'questionType',
        'points',
        'explanation',
        'hint',
        'difficulty',
        'tags',
        'options',
    ],
} as const;

export const PRACTICE_QUESTIONS_SCHEMA: Record<string, unknown> = {
    type: 'object',
    additionalProperties: false,
    properties: {
        questions: {
            type: 'array',
            items: practiceQuestionSchema,
        },
    },
    required: ['questions'],
};

export const EXPLANATIONS_SCHEMA: Record<string, unknown> = {
    type: 'object',
    additionalProperties: false,
    properties: {
        explanations: {
            type: 'array',
            items: {
                type: 'object',
                additionalProperties: false,
                properties: {
                    questionId: { type: 'number' },
                    explanation: { type: 'string' },
                },
                required: ['questionId', 'explanation'],
            },
        },
    },
    required: ['explanations'],
};

export const GRADE_SUGGESTION_SCHEMA: Record<string, unknown> = {
    type: 'object',
    additionalProperties: false,
    properties: {
        suggestedPoints: { type: 'number' },
        feedback: { type: 'string' },
        needsAdminReview: { type: 'boolean' },
        confidence: { type: 'number' },
    },
    required: [
        'suggestedPoints',
        'feedback',
        'needsAdminReview',
        'confidence',
    ],
};

export const REPORT_NARRATIVE_SCHEMA: Record<string, unknown> = {
    type: 'object',
    additionalProperties: false,
    properties: {
        narrative: { type: 'string' },
        highlights: {
            type: 'array',
            items: { type: 'string' },
        },
    },
    required: ['narrative', 'highlights'],
};

export const AT_RISK_INTERVENTION_SCHEMA: Record<string, unknown> = {
    type: 'object',
    additionalProperties: false,
    properties: {
        intervention: { type: 'string' },
        suggestedActions: {
            type: 'array',
            items: { type: 'string' },
        },
    },
    required: ['intervention', 'suggestedActions'],
};

export const STUDY_BRIEF_SCHEMA: Record<string, unknown> = {
    type: 'object',
    additionalProperties: false,
    properties: {
        brief: { type: 'string' },
    },
    required: ['brief'],
};

export const QUALITY_REVIEW_SCHEMA: Record<string, unknown> = {
    type: 'object',
    additionalProperties: false,
    properties: {
        score: { type: 'number' },
        issues: {
            type: 'array',
            items: { type: 'string' },
        },
        suggestions: {
            type: 'array',
            items: { type: 'string' },
        },
    },
    required: ['score', 'issues', 'suggestions'],
};

export const TUTOR_REPLY_SCHEMA: Record<string, unknown> = {
    type: 'object',
    additionalProperties: false,
    properties: {
        reply: { type: 'string' },
        refused: { type: 'boolean' },
    },
    required: ['reply', 'refused'],
};
