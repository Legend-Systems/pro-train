import {
    ForbiddenException,
    Inject,
    Injectable,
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
import { AiPersonalisationService } from './ai-personalisation.service';
import { AiUsageService } from './ai-usage.service';

/**
 * Generates draft practice quizzes from missed tags (never auto-publishes exams).
 */
@Injectable()
export class AiPracticeService {
    constructor(
        @Inject(AI_PROVIDER_TOKEN)
        private readonly aiProvider: AiProvider,
        private readonly featureFlags: AiFeatureFlagsService,
        private readonly usageService: AiUsageService,
        private readonly personalisationService: AiPersonalisationService,
    ) {}

    /**
     * Builds a draft practice training quiz from the learner's missed tags.
     */
    async generatePracticeTrainingQuiz(params: {
        readonly orgId: string;
        readonly userId: string;
        readonly count?: number;
    }): Promise<{
        questions: AiDraftQuestion[];
        metadata: {
            source: 'missed_tags';
            tags: string[];
            note: string;
        };
    }> {
        const enabled = await this.featureFlags.isEnabled(
            params.orgId,
            AiFeature.PRACTICE,
        );
        if (!enabled) {
            throw new ForbiddenException(
                'AI practice generation is disabled for this organisation.',
            );
        }

        await this.usageService.assertWithinQuota(params.orgId);

        const profile =
            await this.personalisationService.buildLearnerSkillProfile({
                orgId: params.orgId,
                userId: params.userId,
            });

        const tags = profile.missedTags.map((t) => t.tag).slice(0, 8);
        const count = Math.min(Math.max(params.count ?? 5, 1), 15);
        const started = Date.now();

        const result =
            await this.aiProvider.generateStructured<AiDraftQuestionsPayload>({
                system: `Create practice (non-exam) training quiz questions for workplace learners.
Focus on the provided weak tags. Do not frame these as live exam items.
Return draft questions only — never publish or assign.`,
                user: JSON.stringify({
                    tags,
                    digitalSkills: profile.digitalSkills,
                    count,
                }),
                schema: DRAFT_QUESTIONS_SCHEMA,
                schemaName: 'practice_questions',
            });

        await this.usageService.logUsage({
            orgId: params.orgId,
            userId: params.userId,
            feature: AiFeature.PRACTICE,
            model: result.model,
            inputTokens: result.inputTokens,
            outputTokens: result.outputTokens,
            success: true,
            latencyMs: Date.now() - started,
        });

        const questions = (result.output.questions ?? []).map((q, index) => ({
            questionText: q.questionText || `Practice question ${index + 1}`,
            questionType: q.questionType || 'multiple_choice',
            points: Number(q.points) > 0 ? Number(q.points) : 1,
            explanation: q.explanation,
            hint: q.hint,
            difficulty: q.difficulty ?? 'medium',
            tags: q.tags?.length ? q.tags : tags,
            options: (q.options ?? []).map((opt, optIndex) => ({
                optionText: opt.optionText,
                isCorrect: Boolean(opt.isCorrect),
                orderIndex: opt.orderIndex ?? optIndex + 1,
            })),
        }));

        return {
            questions,
            metadata: {
                source: 'missed_tags',
                tags,
                note: 'Draft practice quiz only — not published as an exam.',
            },
        };
    }
}
