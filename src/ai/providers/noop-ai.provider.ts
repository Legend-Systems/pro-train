import { Injectable, Logger } from '@nestjs/common';
import { AI_DEFAULT_MODEL } from '../ai.constants';
import type {
    AiProvider,
    AiStructuredGenerationResult,
    AiTextGenerationResult,
} from './ai-provider.interface';

/**
 * Deterministic fixture provider for unit tests and CI (no network).
 */
@Injectable()
export class NoopAiProvider implements AiProvider {
    private readonly logger = new Logger(NoopAiProvider.name);

    /**
     * Returns a schema-shaped fixture object based on the schema name.
     */
    async generateStructured<T>(params: {
        readonly system: string;
        readonly user: string;
        readonly schema: Record<string, unknown>;
        readonly schemaName: string;
        readonly model?: string;
    }): Promise<AiStructuredGenerationResult<T>> {
        this.logger.debug(
            `Noop structured generation schema=${params.schemaName}`,
        );

        const model = params.model ?? AI_DEFAULT_MODEL;
        const output = this.buildFixture(params.schemaName, params.user) as T;

        return {
            output,
            inputTokens: 12,
            outputTokens: 24,
            model,
        };
    }

    /**
     * Returns a deterministic text response for narrative / tutor flows.
     */
    async generateText(params: {
        readonly system: string;
        readonly user: string;
        readonly model?: string;
    }): Promise<AiTextGenerationResult> {
        this.logger.debug('Noop text generation');
        const model = params.model ?? AI_DEFAULT_MODEL;
        return {
            text: `[noop] ${params.user.slice(0, 240)}`,
            inputTokens: 8,
            outputTokens: 16,
            model,
        };
    }

    private buildFixture(
        schemaName: string,
        userPrompt: string,
    ): Record<string, unknown> {
        const topic = userPrompt.slice(0, 80) || 'ProTrain topic';

        switch (schemaName) {
            case 'draft_questions':
            case 'practice_questions':
            case 'document_questions':
                return {
                    questions: [
                        {
                            questionText: `What is the key idea behind: ${topic}?`,
                            questionType: 'multiple_choice',
                            points: 1,
                            explanation:
                                'This is a noop fixture explanation for testing.',
                            hint: 'Think about the core concept.',
                            difficulty: 'medium',
                            tags: ['noop', 'fixture'],
                            options: [
                                {
                                    optionText: 'Correct fixture answer',
                                    isCorrect: true,
                                    orderIndex: 1,
                                },
                                {
                                    optionText: 'Incorrect fixture A',
                                    isCorrect: false,
                                    orderIndex: 2,
                                },
                                {
                                    optionText: 'Incorrect fixture B',
                                    isCorrect: false,
                                    orderIndex: 3,
                                },
                                {
                                    optionText: 'Incorrect fixture C',
                                    isCorrect: false,
                                    orderIndex: 4,
                                },
                            ],
                        },
                    ],
                };
            case 'explanations':
                return {
                    explanations: [
                        {
                            questionId: 0,
                            explanation:
                                'Noop explanation: the correct option follows from the course material.',
                        },
                    ],
                };
            case 'grade_suggestion':
                return {
                    suggestedPoints: 1,
                    feedback:
                        'Noop grading feedback: partial credit for a reasonable attempt.',
                    needsAdminReview: true,
                    confidence: 0.5,
                };
            case 'report_narrative':
                return {
                    narrative:
                        'Noop report narrative summarising org performance aggregates.',
                    highlights: ['Stable pass rate', 'Focus on weak topics'],
                };
            case 'at_risk_intervention':
                return {
                    intervention:
                        'Noop intervention: schedule a short coaching session and assign a practice quiz.',
                    suggestedActions: [
                        'Review failed exam results',
                        'Assign practice training quiz',
                    ],
                };
            case 'study_brief':
                return {
                    brief: 'Noop study brief: focus on missed tags and recent failed assessments.',
                };
            case 'quality_review':
                return {
                    score: 0.8,
                    issues: [],
                    suggestions: ['Clarify ambiguous wording'],
                };
            case 'tutor_reply':
                return {
                    reply: 'Noop tutor reply grounded in course content. I will not provide exam answers.',
                    refused: false,
                };
            default:
                return { ok: true, schemaName, note: 'noop fixture' };
        }
    }
}
