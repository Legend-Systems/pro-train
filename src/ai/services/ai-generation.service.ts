import {
    BadRequestException,
    ForbiddenException,
    Inject,
    Injectable,
    Logger,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { In, Repository } from 'typeorm';
import { CourseMaterial } from '../../course-materials/entities/course-material.entity';
import { Question } from '../../questions/entities/question.entity';
import { AI_PROVIDER_TOKEN, AiFeature } from '../ai.constants';
import type { AiProvider } from '../providers/ai-provider.interface';
import {
    DRAFT_QUESTIONS_SCHEMA,
    EXPLANATIONS_SCHEMA,
    QUALITY_REVIEW_SCHEMA,
} from '../schemas/ai-json-schemas';
import type {
    AiDraftQuestion,
    AiDraftQuestionsPayload,
} from '../types/ai-draft-question.type';
import { AiFeatureFlagsService } from './ai-feature-flags.service';
import { AiJobService } from './ai-job.service';
import { AiUsageService } from './ai-usage.service';

export interface GenerateQuestionsParams {
    readonly orgId: string;
    readonly branchId?: string | null;
    readonly userId: string;
    readonly prompt: string;
    readonly materialIds?: number[];
    readonly count?: number;
}

export interface GenerateExplanationsParams {
    readonly orgId: string;
    readonly branchId?: string | null;
    readonly userId: string;
    readonly testId: number;
}

interface ExplanationBatchPayload {
    readonly explanations: Array<{
        readonly questionId: number;
        readonly explanation: string;
    }>;
}

/**
 * Admin question generation and bulk explanation drafting.
 */
@Injectable()
export class AiGenerationService {
    private readonly logger = new Logger(AiGenerationService.name);

    constructor(
        @Inject(AI_PROVIDER_TOKEN)
        private readonly aiProvider: AiProvider,
        private readonly featureFlags: AiFeatureFlagsService,
        private readonly usageService: AiUsageService,
        private readonly jobService: AiJobService,
        @InjectRepository(CourseMaterial)
        private readonly materialRepository: Repository<CourseMaterial>,
        @InjectRepository(Question)
        private readonly questionRepository: Repository<Question>,
    ) {}

    /**
     * Generates draft questions from a prompt and optional course materials.
     */
    async generateQuestions(
        params: GenerateQuestionsParams,
    ): Promise<{
        questions: AiDraftQuestion[];
        jobId: string;
    }> {
        await this.assertFeature(params.orgId, AiFeature.GENERATION);
        await this.usageService.assertWithinQuota(params.orgId);

        const count = Math.min(Math.max(params.count ?? 5, 1), 20);
        const materialContext = await this.loadMaterialContext(
            params.materialIds ?? [],
            params.orgId,
        );

        const job = await this.jobService.create({
            orgId: params.orgId,
            branchId: params.branchId,
            userId: params.userId,
            feature: AiFeature.GENERATION,
            inputPayload: {
                prompt: params.prompt,
                materialIds: params.materialIds ?? [],
                count,
            },
        });

        await this.jobService.markProcessing(job.jobId);
        const started = Date.now();

        try {
            const result =
                await this.aiProvider.generateStructured<AiDraftQuestionsPayload>(
                    {
                        system: `You are an enterprise training content author for ProTrain.
Generate clear, fair assessment questions with exactly one correct option for multiple_choice / true_false.
Return JSON only.`,
                        user: JSON.stringify({
                            prompt: params.prompt,
                            count,
                            materials: materialContext,
                        }),
                        schema: DRAFT_QUESTIONS_SCHEMA,
                        schemaName: 'draft_questions',
                    },
                );

            const questions = this.normaliseQuestions(result.output.questions);

            await this.usageService.logUsage({
                orgId: params.orgId,
                userId: params.userId,
                feature: AiFeature.GENERATION,
                model: result.model,
                inputTokens: result.inputTokens,
                outputTokens: result.outputTokens,
                success: true,
                latencyMs: Date.now() - started,
                jobId: job.jobId,
            });

            await this.jobService.markCompleted(job.jobId, {
                resultPayload: { questions },
                model: result.model,
                inputTokens: result.inputTokens,
                outputTokens: result.outputTokens,
            });

            return { questions, jobId: job.jobId };
        } catch (error) {
            const message =
                error instanceof Error ? error.message : String(error);
            this.logger.error(`generateQuestions failed: ${message}`);
            await this.jobService.markFailed(job.jobId, message);
            await this.usageService.logUsage({
                orgId: params.orgId,
                userId: params.userId,
                feature: AiFeature.GENERATION,
                model: 'unknown',
                inputTokens: 0,
                outputTokens: 0,
                success: false,
                latencyMs: Date.now() - started,
                jobId: job.jobId,
            });
            throw error;
        }
    }

    /**
     * Drafts explanations for questions on a test that lack one.
     */
    async generateExplanationsForTest(
        params: GenerateExplanationsParams,
    ): Promise<{
        explanations: ExplanationBatchPayload['explanations'];
        jobId: string;
    }> {
        await this.assertFeature(params.orgId, AiFeature.GENERATION);
        await this.usageService.assertWithinQuota(params.orgId);

        const questions = await this.questionRepository.find({
            where: { testId: params.testId },
            relations: ['options'],
            order: { orderIndex: 'ASC' },
        });

        if (!questions.length) {
            throw new BadRequestException(
                `No questions found for test ${params.testId}`,
            );
        }

        const job = await this.jobService.create({
            orgId: params.orgId,
            branchId: params.branchId,
            userId: params.userId,
            feature: AiFeature.GENERATION,
            inputPayload: { testId: params.testId },
        });
        await this.jobService.markProcessing(job.jobId);
        const started = Date.now();

        try {
            const result =
                await this.aiProvider.generateStructured<ExplanationBatchPayload>(
                    {
                        system: `You write concise learner-facing explanations for quiz questions.
Explain why the correct answer is correct without revealing unrelated exam content.`,
                        user: JSON.stringify({
                            questions: questions.map((q) => ({
                                questionId: q.questionId,
                                questionText: q.questionText,
                                questionType: q.questionType,
                                existingExplanation: q.explanation ?? null,
                                options: (q.options ?? []).map((o) => ({
                                    optionText: o.optionText,
                                    isCorrect: o.isCorrect,
                                })),
                            })),
                        }),
                        schema: EXPLANATIONS_SCHEMA,
                        schemaName: 'explanations',
                    },
                );

            await this.usageService.logUsage({
                orgId: params.orgId,
                userId: params.userId,
                feature: AiFeature.GENERATION,
                model: result.model,
                inputTokens: result.inputTokens,
                outputTokens: result.outputTokens,
                success: true,
                latencyMs: Date.now() - started,
                jobId: job.jobId,
            });

            await this.jobService.markCompleted(job.jobId, {
                resultPayload: result.output as unknown as Record<
                    string,
                    unknown
                >,
                model: result.model,
                inputTokens: result.inputTokens,
                outputTokens: result.outputTokens,
            });

            return {
                explanations: result.output.explanations,
                jobId: job.jobId,
            };
        } catch (error) {
            const message =
                error instanceof Error ? error.message : String(error);
            await this.jobService.markFailed(job.jobId, message);
            throw error;
        }
    }

    /**
     * Runs a lightweight quality review over draft questions.
     */
    async qualityReview(
        orgId: string,
        userId: string,
        branchId: string | null | undefined,
        questions: AiDraftQuestion[],
    ): Promise<Record<string, unknown>> {
        await this.assertFeature(orgId, AiFeature.QUALITY_REVIEW);
        await this.usageService.assertWithinQuota(orgId);

        const started = Date.now();
        const result = await this.aiProvider.generateStructured<
            Record<string, unknown>
        >({
            system: 'Review assessment questions for clarity, fairness, and single correct answers.',
            user: JSON.stringify({ questions }),
            schema: QUALITY_REVIEW_SCHEMA,
            schemaName: 'quality_review',
        });

        await this.usageService.logUsage({
            orgId,
            userId,
            feature: AiFeature.QUALITY_REVIEW,
            model: result.model,
            inputTokens: result.inputTokens,
            outputTokens: result.outputTokens,
            success: true,
            latencyMs: Date.now() - started,
        });

        return result.output;
    }

    private async assertFeature(
        orgId: string,
        feature: AiFeature,
    ): Promise<void> {
        const enabled = await this.featureFlags.isEnabled(orgId, feature);
        if (!enabled) {
            throw new ForbiddenException(
                `AI feature "${feature}" is disabled for this organisation.`,
            );
        }
    }

    private async loadMaterialContext(
        materialIds: number[],
        orgId: string,
    ): Promise<Array<{ materialId: number; title: string; description?: string }>> {
        if (!materialIds.length) {
            return [];
        }

        const materials = await this.materialRepository.find({
            where: { materialId: In(materialIds) },
        });

        return materials.map((m) => ({
            materialId: m.materialId,
            title: m.title,
            description: m.description,
            orgHint: orgId,
        }));
    }

    private normaliseQuestions(
        questions: AiDraftQuestion[] | undefined,
    ): AiDraftQuestion[] {
        if (!questions?.length) {
            throw new BadRequestException('AI returned no draft questions');
        }

        return questions.map((q, index) => ({
            questionText: q.questionText?.trim() || `Draft question ${index + 1}`,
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
    }
}
