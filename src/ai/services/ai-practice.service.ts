import {
    BadRequestException,
    ForbiddenException,
    Inject,
    Injectable,
    NotFoundException,
    forwardRef,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';

import type { OrgBranchScope } from '../../auth/decorators/org-branch-scope.decorator';
import { Result } from '../../results/entities/result.entity';
import { QuestionType } from '../../questions/entities/question.entity';
import { CreateTestQuestionDto } from '../../test/dto/create-test.dto';
import { PERSONAL_PRACTICE_TITLE_PREFIX } from '../../test/constants/personal-practice.constant';
import { Test } from '../../test/entities/test.entity';
import { TestService } from '../../test/test.service';
import {
    AI_PROVIDER_TOKEN,
    AiFeature,
} from '../ai.constants';
import type { AiProvider } from '../providers/ai-provider.interface';
import { PRACTICE_QUESTIONS_SCHEMA } from '../schemas/ai-json-schemas';
import type {
    AiDraftQuestion,
    AiDraftQuestionsPayload,
} from '../types/ai-draft-question.type';
import { normalizePracticeQuestions } from '../utils/normalize-practice-questions.util';
import { AiFeatureFlagsService } from './ai-feature-flags.service';
import { AiPersonalisationService } from './ai-personalisation.service';
import { AiUsageService } from './ai-usage.service';

/** Practice weak areas only persist selectable types used by the attempt UI. */
const PRACTICE_QUESTION_TYPES = new Set<string>([
    QuestionType.MULTIPLE_CHOICE,
    QuestionType.TRUE_FALSE,
]);

/**
 * Generates a takeable private practice training test from missed tags.
 * Persists one test per (owner, source exam) and never publishes an org exam.
 */
@Injectable()
export class AiPracticeService {
    constructor(
        @Inject(AI_PROVIDER_TOKEN)
        private readonly aiProvider: AiProvider,
        private readonly featureFlags: AiFeatureFlagsService,
        private readonly usageService: AiUsageService,
        private readonly personalisationService: AiPersonalisationService,
        @Inject(forwardRef(() => TestService))
        private readonly testService: TestService,
        @InjectRepository(Result)
        private readonly resultRepository: Repository<Result>,
        @InjectRepository(Test)
        private readonly testRepository: Repository<Test>,
    ) {}

    /**
     * Builds and persists a practice training quiz from the learner's missed tags.
     * Restricted to multiple_choice and true_false so every persisted question
     * has selectable options in the practice attempt UI.
     */
    async generatePracticeTrainingQuiz(params: {
        readonly orgId: string;
        readonly userId: string;
        readonly scope: OrgBranchScope;
        readonly count?: number;
        readonly sourceTestId?: number;
        readonly resultId?: number;
    }): Promise<{
        testId: number;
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

        const source = await this.resolvePracticeSource(params);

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
Return draft questions only — never publish or assign.
Every question MUST be multiple_choice or true_false with at least two selectable options and exactly one correct option.
Never generate short_answer, essay, or fill_in_blank — those types cannot be taken in the practice attempt UI.`,
                user: JSON.stringify({
                    tags,
                    digitalSkills: profile.digitalSkills,
                    count,
                }),
                schema: PRACTICE_QUESTIONS_SCHEMA,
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

        const questions = normalizePracticeQuestions(
            (result.output.questions ?? []).map((q, index) => ({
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
            })),
        );

        if (questions.length === 0) {
            throw new BadRequestException(
                'Practice generation did not return any multiple-choice or true/false questions. Please try again.',
            );
        }

        const persisted = await this.testService.createOrUpdatePersonalPractice({
            ownerUserId: params.userId,
            courseId: source.courseId,
            title: `${PERSONAL_PRACTICE_TITLE_PREFIX}${source.title}`,
            description:
                'Private practice quiz from missed topics. This does not count toward compliance, leaderboards, or official attempts.',
            questions: questions.map((question, index) =>
                this.toCreateQuestionDto(question, index),
            ),
            scope: params.scope,
            sourceTestId: source.testId,
        });

        return {
            testId: persisted.testId,
            questions,
            metadata: {
                source: 'missed_tags',
                tags,
                note: 'Private practice test ready — it does not count toward compliance.',
            },
        };
    }

    private async resolvePracticeSource(params: {
        readonly userId: string;
        readonly sourceTestId?: number;
        readonly resultId?: number;
    }): Promise<{ testId: number; courseId: number; title: string }> {
        if (params.resultId) {
            const resultRow = await this.resultRepository.findOne({
                where: { resultId: params.resultId },
                relations: ['test'],
            });
            if (!resultRow || resultRow.userId !== params.userId) {
                throw new NotFoundException('Result not found');
            }
            return {
                testId: resultRow.testId,
                courseId: resultRow.courseId,
                title: resultRow.test?.title ?? 'Practice',
            };
        }

        if (params.sourceTestId) {
            const sourceTest = await this.testRepository.findOne({
                where: { testId: params.sourceTestId },
            });
            if (!sourceTest) {
                throw new NotFoundException('Source test not found');
            }
            return {
                testId: sourceTest.testId,
                courseId: sourceTest.courseId,
                title: sourceTest.title,
            };
        }

        throw new BadRequestException(
            'A source test or result is required to create a practice quiz.',
        );
    }

    private toCreateQuestionDto(
        question: AiDraftQuestion,
        index: number,
    ): CreateTestQuestionDto {
        const dto = new CreateTestQuestionDto();
        dto.questionText = question.questionText;
        dto.questionType = PRACTICE_QUESTION_TYPES.has(question.questionType)
            ? (question.questionType as QuestionType)
            : QuestionType.MULTIPLE_CHOICE;
        dto.points = question.points;
        dto.orderIndex = index + 1;
        dto.explanation = question.explanation;
        dto.hint = question.hint;
        dto.difficulty = question.difficulty;
        dto.tags = question.tags;
        dto.options = question.options.map((option, optionIndex) => ({
            optionText: option.optionText,
            isCorrect: option.isCorrect,
            orderIndex: option.orderIndex ?? optionIndex + 1,
        }));
        return dto;
    }
}
