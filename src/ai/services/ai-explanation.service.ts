import {
    ForbiddenException,
    Inject,
    Injectable,
    Logger,
    NotFoundException,
} from '@nestjs/common';
import { CACHE_MANAGER } from '@nestjs/cache-manager';
import type { Cache } from 'cache-manager';
import { createHash } from 'crypto';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { Question } from '../../questions/entities/question.entity';
import { Test } from '../../test/entities/test.entity';
import {
    AttemptStatus,
    TestAttempt,
} from '../../test_attempts/entities/test_attempt.entity';
import {
    AI_EXPLANATION_CACHE_TTL_SECONDS,
    AI_PROVIDER_TOKEN,
    AiFeature,
} from '../ai.constants';
import type { AiProvider } from '../providers/ai-provider.interface';
import { AiFeatureFlagsService } from './ai-feature-flags.service';
import { AiUsageService } from './ai-usage.service';

export type ExplanationScope = 'question' | 'attempt';

export interface GetExplanationParams {
    readonly orgId: string;
    readonly userId: string;
    readonly attemptId: number;
    readonly questionId: number;
    readonly scope?: ExplanationScope;
}

/**
 * Learner-facing explanations after submitted attempts (never mid-exam).
 */
@Injectable()
export class AiExplanationService {
    private readonly logger = new Logger(AiExplanationService.name);

    constructor(
        @Inject(AI_PROVIDER_TOKEN)
        private readonly aiProvider: AiProvider,
        private readonly featureFlags: AiFeatureFlagsService,
        private readonly usageService: AiUsageService,
        @InjectRepository(TestAttempt)
        private readonly attemptRepository: Repository<TestAttempt>,
        @InjectRepository(Question)
        private readonly questionRepository: Repository<Question>,
        @InjectRepository(Test)
        private readonly testRepository: Repository<Test>,
        @Inject(CACHE_MANAGER)
        private readonly cache: Cache,
    ) {}

    /**
     * Returns a stored or generated explanation for one question after attempt submit.
     */
    async getExplanation(params: GetExplanationParams): Promise<{
        explanation: string;
        source: 'question' | 'ai' | 'cache';
        questionId: number;
        attemptId: number;
    }> {
        const enabled = await this.featureFlags.isEnabled(
            params.orgId,
            AiFeature.EXPLANATION,
        );
        if (!enabled) {
            throw new ForbiddenException(
                'AI explanations are disabled for this organisation.',
            );
        }

        const attempt = await this.attemptRepository.findOne({
            where: { attemptId: params.attemptId },
        });
        if (!attempt) {
            throw new NotFoundException(
                `Attempt ${params.attemptId} not found`,
            );
        }
        if (attempt.userId !== params.userId) {
            throw new ForbiddenException('You do not own this attempt');
        }
        if (attempt.status === AttemptStatus.IN_PROGRESS) {
            throw new ForbiddenException(
                'Explanations are unavailable while an attempt is in progress.',
            );
        }
        if (
            attempt.status !== AttemptStatus.SUBMITTED &&
            attempt.status !== AttemptStatus.EXPIRED
        ) {
            throw new ForbiddenException(
                'Explanations are only available after submission.',
            );
        }

        const test = await this.testRepository.findOne({
            where: { testId: attempt.testId },
        });
        if (!test) {
            throw new NotFoundException(`Test ${attempt.testId} not found`);
        }

        const question = await this.questionRepository.findOne({
            where: { questionId: params.questionId, testId: attempt.testId },
            relations: ['options'],
        });
        if (!question) {
            throw new NotFoundException(
                `Question ${params.questionId} not found on this attempt's test`,
            );
        }

        if (question.explanation?.trim()) {
            return {
                explanation: question.explanation.trim(),
                source: 'question',
                questionId: question.questionId,
                attemptId: attempt.attemptId,
            };
        }

        const contentHash = this.hashQuestionContent(question);
        const cacheKey = `ai:explanation:${params.orgId}:${contentHash}`;
        const cached = await this.cache.get<string>(cacheKey);
        if (cached) {
            return {
                explanation: cached,
                source: 'cache',
                questionId: question.questionId,
                attemptId: attempt.attemptId,
            };
        }

        await this.usageService.assertWithinQuota(params.orgId);
        const started = Date.now();

        const result = await this.aiProvider.generateText({
            system: `You explain quiz answers for adult learners after they submit.
Be concise, educational, and never provide live exam cheating advice.`,
            user: JSON.stringify({
                questionText: question.questionText,
                questionType: question.questionType,
                options: (question.options ?? []).map((o) => ({
                    optionText: o.optionText,
                    isCorrect: o.isCorrect,
                })),
                scope: params.scope ?? 'question',
            }),
        });

        await this.usageService.logUsage({
            orgId: params.orgId,
            userId: params.userId,
            feature: AiFeature.EXPLANATION,
            model: result.model,
            inputTokens: result.inputTokens,
            outputTokens: result.outputTokens,
            success: true,
            latencyMs: Date.now() - started,
        });

        const explanation = result.text.trim();
        await this.cache.set(
            cacheKey,
            explanation,
            AI_EXPLANATION_CACHE_TTL_SECONDS * 1000,
        );

        this.logger.debug(
            `Generated explanation for question ${question.questionId}`,
        );

        return {
            explanation,
            source: 'ai',
            questionId: question.questionId,
            attemptId: attempt.attemptId,
        };
    }

    private hashQuestionContent(question: Question): string {
        const payload = JSON.stringify({
            questionText: question.questionText,
            questionType: question.questionType,
            explanation: question.explanation ?? null,
            options: (question.options ?? []).map((o) => ({
                optionText: o.optionText,
                isCorrect: o.isCorrect,
                orderIndex: o.orderIndex,
            })),
        });
        return createHash('sha256').update(payload).digest('hex');
    }
}
