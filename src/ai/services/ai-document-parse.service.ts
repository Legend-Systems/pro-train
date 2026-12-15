import {
    ForbiddenException,
    Inject,
    Injectable,
    Logger,
} from '@nestjs/common';
import {
    AI_PROVIDER_TOKEN,
    AiFeature,
} from '../ai.constants';
import type { AiProvider } from '../providers/ai-provider.interface';
import { DRAFT_QUESTIONS_SCHEMA } from '../schemas/ai-json-schemas';
import type {
    AiDraftQuestion,
    AiDraftQuestionsPayload,
} from '../types/ai-draft-question.type';
import { AiFeatureFlagsService } from './ai-feature-flags.service';
import { AiUsageService } from './ai-usage.service';

/**
 * LLM fallback when deterministic quiz document parsing finds no questions.
 */
@Injectable()
export class AiDocumentParseService {
    private readonly logger = new Logger(AiDocumentParseService.name);

    constructor(
        @Inject(AI_PROVIDER_TOKEN)
        private readonly aiProvider: AiProvider,
        private readonly featureFlags: AiFeatureFlagsService,
        private readonly usageService: AiUsageService,
    ) {}

    /**
     * Extracts draft questions from free-form quiz document text.
     */
    async extractQuestionsFromText(params: {
        readonly orgId: string;
        readonly userId: string;
        readonly rawText: string;
    }): Promise<{
        questions: AiDraftQuestion[];
        title?: string;
        description?: string;
    }> {
        const enabled = await this.featureFlags.isEnabled(
            params.orgId,
            AiFeature.DOCUMENT_PARSE,
        );
        if (!enabled) {
            throw new ForbiddenException(
                'AI document parse is disabled for this organisation.',
            );
        }

        await this.usageService.assertWithinQuota(params.orgId);
        const started = Date.now();
        const truncated = params.rawText.slice(0, 60_000);

        const result =
            await this.aiProvider.generateStructured<AiDraftQuestionsPayload>({
                system: `Extract quiz questions from unstructured training documents.
Prefer multiple_choice with 4 options and one correct answer.
Preserve wording when possible. Return JSON only.`,
                user: truncated,
                schema: DRAFT_QUESTIONS_SCHEMA,
                schemaName: 'document_questions',
            });

        await this.usageService.logUsage({
            orgId: params.orgId,
            userId: params.userId,
            feature: AiFeature.DOCUMENT_PARSE,
            model: result.model,
            inputTokens: result.inputTokens,
            outputTokens: result.outputTokens,
            success: true,
            latencyMs: Date.now() - started,
        });

        const questions = (result.output.questions ?? []).map((q, index) => ({
            questionText: q.questionText,
            questionType: q.questionType || 'multiple_choice',
            points: Number(q.points) > 0 ? Number(q.points) : 1,
            explanation: q.explanation,
            hint: q.hint,
            difficulty: q.difficulty ?? 'medium',
            tags: q.tags ?? [],
            options: (q.options ?? []).map((opt, optIndex) => ({
                optionText: opt.optionText,
                isCorrect: Boolean(opt.isCorrect),
                orderIndex: opt.orderIndex ?? optIndex + 1,
            })),
        }));

        this.logger.log(
            `AI document extract returned ${questions.length} questions for org ${params.orgId}`,
        );

        return {
            questions,
            title: 'Imported Test',
            description: 'Extracted via AI document fallback',
        };
    }
}
