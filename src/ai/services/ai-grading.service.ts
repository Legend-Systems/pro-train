import {
    ForbiddenException,
    Inject,
    Injectable,
    Logger,
    NotFoundException,
} from '@nestjs/common';
import { OnEvent } from '@nestjs/event-emitter';
import { InjectRepository } from '@nestjs/typeorm';
import { In, Repository } from 'typeorm';
import { Answer } from '../../answers/entities/answer.entity';
import { TestAttemptSubmittedEvent } from '../../common/events';
import {
    Question,
    QuestionType,
} from '../../questions/entities/question.entity';
import {
    AI_PROVIDER_TOKEN,
    AiFeature,
} from '../ai.constants';
import type { AiProvider } from '../providers/ai-provider.interface';
import { GRADE_SUGGESTION_SCHEMA } from '../schemas/ai-json-schemas';
import { AiFeatureFlagsService } from './ai-feature-flags.service';
import { AiUsageService } from './ai-usage.service';

const OPEN_ENDED_TYPES: ReadonlySet<QuestionType> = new Set([
    QuestionType.SHORT_ANSWER,
    QuestionType.ESSAY,
    QuestionType.FILL_IN_BLANK,
]);

interface GradeSuggestionPayload {
    readonly suggestedPoints: number;
    readonly feedback: string;
    readonly needsAdminReview: boolean;
    readonly confidence: number;
}

/**
 * Suggests grades for open-ended answers and listens for attempt submissions.
 */
@Injectable()
export class AiGradingService {
    private readonly logger = new Logger(AiGradingService.name);

    constructor(
        @Inject(AI_PROVIDER_TOKEN)
        private readonly aiProvider: AiProvider,
        private readonly featureFlags: AiFeatureFlagsService,
        private readonly usageService: AiUsageService,
        @InjectRepository(Answer)
        private readonly answerRepository: Repository<Answer>,
        @InjectRepository(Question)
        private readonly questionRepository: Repository<Question>,
    ) {}

    /**
     * Suggests points + feedback for a single open-ended answer (does not auto-apply).
     */
    async suggestGrade(params: {
        readonly orgId: string;
        readonly userId: string;
        readonly answerId: number;
    }): Promise<{
        answerId: number;
        suggestedPoints: number;
        feedback: string;
        needsAdminReview: boolean;
        confidence: number;
    }> {
        const enabled = await this.featureFlags.isEnabled(
            params.orgId,
            AiFeature.GRADING,
        );
        if (!enabled) {
            throw new ForbiddenException(
                'AI grading assist is disabled for this organisation.',
            );
        }

        const answer = await this.answerRepository.findOne({
            where: { answerId: params.answerId, orgId: params.orgId },
        });
        if (!answer) {
            throw new NotFoundException(`Answer ${params.answerId} not found`);
        }

        const question = await this.questionRepository.findOne({
            where: { questionId: answer.questionId },
            relations: ['options'],
        });
        if (!question) {
            throw new NotFoundException(
                `Question ${answer.questionId} not found`,
            );
        }

        const suggestion = await this.gradeOpenEnded({
            orgId: params.orgId,
            actorUserId: params.userId,
            answer,
            question,
        });

        answer.aiSuggestedPoints = suggestion.suggestedPoints;
        answer.aiSuggestedFeedback = suggestion.feedback;
        answer.needsAdminReview = suggestion.needsAdminReview;
        await this.answerRepository.save(answer);

        return {
            answerId: answer.answerId,
            ...suggestion,
        };
    }

    /**
     * Applies or discards an AI grade suggestion. Does not redefine pass/fail rules —
     * marks the answer so existing result recalculation paths can run.
     */
    async applyGradeSuggestion(params: {
        readonly orgId: string;
        readonly userId: string;
        readonly branchId?: string | null;
        readonly answerId: number;
        readonly accept: boolean;
        readonly pointsAwarded?: number;
        readonly feedback?: string;
    }): Promise<{
        answerId: number;
        accepted: boolean;
        pointsAwarded?: number;
        feedback?: string | null;
        needsAdminReview: boolean;
    }> {
        const answer = await this.answerRepository.findOne({
            where: { answerId: params.answerId, orgId: params.orgId },
            relations: ['question'],
        });
        if (!answer) {
            throw new NotFoundException(`Answer ${params.answerId} not found`);
        }

        if (!params.accept) {
            await this.answerRepository
                .createQueryBuilder()
                .update(Answer)
                .set({
                    aiSuggestedPoints: null,
                    aiSuggestedFeedback: null,
                    needsAdminReview: false,
                })
                .where('answerId = :answerId', {
                    answerId: answer.answerId,
                })
                .execute();
            return {
                answerId: answer.answerId,
                accepted: false,
                needsAdminReview: false,
            };
        }

        const maxPoints = Number(answer.question?.points) || 1;
        const points =
            params.pointsAwarded ??
            (answer.aiSuggestedPoints != null
                ? Number(answer.aiSuggestedPoints)
                : 0);
        const clamped = Math.max(0, Math.min(maxPoints, points));
        const feedback =
            params.feedback?.trim() ||
            answer.aiSuggestedFeedback?.trim() ||
            undefined;

        answer.pointsAwarded = clamped;
        answer.feedback = feedback;
        answer.isMarked = true;
        answer.markedByUserId = params.userId;
        answer.markedAt = new Date();
        answer.isCorrect = clamped === maxPoints;
        answer.needsAdminReview = false;
        await this.answerRepository.save(answer);

        return {
            answerId: answer.answerId,
            accepted: true,
            pointsAwarded: clamped,
            feedback: feedback ?? null,
            needsAdminReview: false,
        };
    }

    /**
     * Listens for submitted attempts and drafts AI grades for unmarked open-ended answers.
     */
    @OnEvent('test.attempt.submitted')
    async handleAttemptSubmitted(
        event: TestAttemptSubmittedEvent,
    ): Promise<void> {
        try {
            const enabled = await this.featureFlags.isEnabled(
                event.orgId,
                AiFeature.GRADING,
            );
            if (!enabled) {
                return;
            }

            const answers = await this.answerRepository.find({
                where: {
                    attemptId: event.attemptId,
                    orgId: event.orgId,
                    isMarked: false,
                },
            });
            if (!answers.length) {
                return;
            }

            const questionIds = [...new Set(answers.map((a) => a.questionId))];
            const questions = await this.questionRepository.find({
                where: { questionId: In(questionIds) },
                relations: ['options'],
            });
            const byId = new Map(questions.map((q) => [q.questionId, q]));

            for (const answer of answers) {
                const question = byId.get(answer.questionId);
                if (!question || !OPEN_ENDED_TYPES.has(question.questionType)) {
                    continue;
                }
                if (!answer.textAnswer?.trim()) {
                    continue;
                }

                try {
                    const suggestion = await this.gradeOpenEnded({
                        orgId: event.orgId,
                        actorUserId: event.userId,
                        answer,
                        question,
                    });
                    answer.aiSuggestedPoints = suggestion.suggestedPoints;
                    answer.aiSuggestedFeedback = suggestion.feedback;
                    answer.needsAdminReview = suggestion.needsAdminReview;
                    await this.answerRepository.save(answer);
                } catch (innerError) {
                    this.logger.warn(
                        `AI grade suggestion failed for answer ${answer.answerId}: ${
                            innerError instanceof Error
                                ? innerError.message
                                : String(innerError)
                        }`,
                    );
                }
            }
        } catch (error) {
            this.logger.error(
                `AI grading listener failed for attempt ${event.attemptId}`,
                error instanceof Error ? error.stack : String(error),
            );
        }
    }

    private async gradeOpenEnded(params: {
        readonly orgId: string;
        readonly actorUserId: string;
        readonly answer: Answer;
        readonly question: Question;
    }): Promise<GradeSuggestionPayload> {
        await this.usageService.assertWithinQuota(params.orgId);
        const started = Date.now();
        const maxPoints = Number(params.question.points) || 1;

        const result =
            await this.aiProvider.generateStructured<GradeSuggestionPayload>({
                system: `You assist instructors grading open-ended training answers.
Suggest points from 0 to maxPoints inclusive.
Prefer needsAdminReview=true when confidence is low or the answer is ambiguous.
Never invent learner content.`,
                user: JSON.stringify({
                    questionText: params.question.questionText,
                    maxPoints,
                    modelAnswerHint: params.question.explanation ?? null,
                    learnerAnswer: params.answer.textAnswer ?? '',
                }),
                schema: GRADE_SUGGESTION_SCHEMA,
                schemaName: 'grade_suggestion',
            });

        await this.usageService.logUsage({
            orgId: params.orgId,
            userId: params.actorUserId,
            feature: AiFeature.GRADING,
            model: result.model,
            inputTokens: result.inputTokens,
            outputTokens: result.outputTokens,
            success: true,
            latencyMs: Date.now() - started,
        });

        const suggestedPoints = Math.max(
            0,
            Math.min(maxPoints, Number(result.output.suggestedPoints) || 0),
        );

        return {
            suggestedPoints,
            feedback: result.output.feedback?.trim() || 'No feedback provided.',
            needsAdminReview: Boolean(result.output.needsAdminReview),
            confidence: Number(result.output.confidence) || 0,
        };
    }
}
