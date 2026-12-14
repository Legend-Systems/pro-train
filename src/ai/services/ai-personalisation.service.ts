import { Inject, Injectable, Logger } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { In, Repository } from 'typeorm';
import { Answer } from '../../answers/entities/answer.entity';
import { DigitalSkillsAssignment } from '../../digital-skills/entities/digital-skills-assignment.entity';
import { Question } from '../../questions/entities/question.entity';
import { Result } from '../../results/entities/result.entity';
import {
    AI_PROVIDER_TOKEN,
    AiFeature,
} from '../ai.constants';
import type { AiProvider } from '../providers/ai-provider.interface';
import { STUDY_BRIEF_SCHEMA } from '../schemas/ai-json-schemas';
import { AiFeatureFlagsService } from './ai-feature-flags.service';
import { AiUsageService } from './ai-usage.service';

export interface LearnerSkillProfile {
    readonly userId: string;
    readonly missedTags: Array<{ tag: string; missCount: number }>;
    readonly failedResults: number;
    readonly passedResults: number;
    readonly digitalSkills: Array<{
        skillKey: string;
        skillTitle: string;
        level: number;
        materialId?: number | null;
        testId?: number | null;
    }>;
}

export interface LearningPathItem {
    readonly label: string;
    readonly reason: string;
    readonly courseId?: number;
    readonly testId?: number;
    readonly materialId?: number;
    readonly priority: number;
}

export interface RecommendedActionItem {
    readonly label: string;
    readonly reason: string;
    readonly courseId?: number;
    readonly testId?: number;
    readonly materialId?: number;
}

/**
 * Deterministic personalisation ranking with optional AI study brief.
 */
@Injectable()
export class AiPersonalisationService {
    private readonly logger = new Logger(AiPersonalisationService.name);

    constructor(
        @Inject(AI_PROVIDER_TOKEN)
        private readonly aiProvider: AiProvider,
        private readonly featureFlags: AiFeatureFlagsService,
        private readonly usageService: AiUsageService,
        @InjectRepository(Result)
        private readonly resultRepository: Repository<Result>,
        @InjectRepository(Answer)
        private readonly answerRepository: Repository<Answer>,
        @InjectRepository(Question)
        private readonly questionRepository: Repository<Question>,
        @InjectRepository(DigitalSkillsAssignment)
        private readonly digitalSkillsRepository: Repository<DigitalSkillsAssignment>,
    ) {}

    /**
     * Builds a skill profile from missed tags, failed results, and digital skills.
     */
    async buildLearnerSkillProfile(params: {
        readonly orgId: string;
        readonly userId: string;
    }): Promise<LearnerSkillProfile> {
        const [results, incorrectAnswers, digitalSkills] = await Promise.all([
            this.resultRepository.find({
                where: { userId: params.userId },
                order: { createdAt: 'DESC' },
                take: 100,
            }),
            this.answerRepository.find({
                where: {
                    userId: params.userId,
                    orgId: params.orgId,
                    isCorrect: false,
                },
                take: 200,
                order: { createdAt: 'DESC' },
            }),
            this.digitalSkillsRepository.find({
                where: { userId: params.userId },
                order: { level: 'ASC' },
                take: 20,
            }),
        ]);

        const questionIds = [
            ...new Set(incorrectAnswers.map((a) => a.questionId)),
        ];
        const questions = questionIds.length
            ? await this.questionRepository.find({
                  where: { questionId: In(questionIds) },
              })
            : [];
        const tagCounts = new Map<string, number>();
        for (const question of questions) {
            for (const tag of question.tags ?? []) {
                const normalised = tag.trim().toLowerCase();
                if (!normalised) continue;
                tagCounts.set(
                    normalised,
                    (tagCounts.get(normalised) ?? 0) + 1,
                );
            }
        }

        const missedTags = [...tagCounts.entries()]
            .map(([tag, missCount]) => ({ tag, missCount }))
            .sort((a, b) => b.missCount - a.missCount)
            .slice(0, 12);

        return {
            userId: params.userId,
            missedTags,
            failedResults: results.filter((r) => !r.passed).length,
            passedResults: results.filter((r) => r.passed).length,
            digitalSkills: digitalSkills.map((row) => ({
                skillKey: row.skillKey,
                skillTitle: row.skillTitle,
                level: row.level,
                materialId: row.materialId,
                testId: row.testId,
            })),
        };
    }

    /**
     * Ranks next learning actions from the skill profile (deterministic).
     */
    async buildLearningPath(params: {
        readonly orgId: string;
        readonly userId: string;
        readonly includeStudyBrief?: boolean;
    }): Promise<{
        profile: LearnerSkillProfile;
        path: LearningPathItem[];
        studyBrief?: string;
        recommendedActionItems: RecommendedActionItem[];
    }> {
        const profile = await this.buildLearnerSkillProfile(params);
        const path: LearningPathItem[] = [];

        for (const skill of profile.digitalSkills.slice(0, 5)) {
            path.push({
                label: `Strengthen ${skill.skillTitle}`,
                reason: `Digital skills self-assessment level ${skill.level}`,
                materialId: skill.materialId ?? undefined,
                testId: skill.testId ?? undefined,
                priority: 100 - skill.level,
            });
        }

        for (const tag of profile.missedTags.slice(0, 5)) {
            path.push({
                label: `Review topic: ${tag.tag}`,
                reason: `Missed on ${tag.missCount} recent answer(s)`,
                priority: 50 + tag.missCount,
            });
        }

        if (profile.failedResults > 0) {
            path.push({
                label: 'Retake a failed assessment when attempts remain',
                reason: `${profile.failedResults} failed result(s) on record`,
                priority: 40 + profile.failedResults,
            });
        }

        path.sort((a, b) => b.priority - a.priority);
        const trimmed = path.slice(0, 8);

        const recommendedActionItems: RecommendedActionItem[] = trimmed.map(
            (item) => ({
                label: item.label,
                reason: item.reason,
                courseId: item.courseId,
                testId: item.testId,
                materialId: item.materialId,
            }),
        );

        let studyBrief: string | undefined;
        const personalisationOn = await this.featureFlags.isEnabled(
            params.orgId,
            AiFeature.PERSONALISATION,
        );

        if (params.includeStudyBrief && personalisationOn) {
            try {
                await this.usageService.assertWithinQuota(params.orgId);
                const started = Date.now();
                const result = await this.aiProvider.generateStructured<{
                    brief: string;
                }>({
                    system: 'Write a short, motivating study brief for an employee learner.',
                    user: JSON.stringify({ profile, path: trimmed }),
                    schema: STUDY_BRIEF_SCHEMA,
                    schemaName: 'study_brief',
                });
                studyBrief = result.output.brief;
                await this.usageService.logUsage({
                    orgId: params.orgId,
                    userId: params.userId,
                    feature: AiFeature.PERSONALISATION,
                    model: result.model,
                    inputTokens: result.inputTokens,
                    outputTokens: result.outputTokens,
                    success: true,
                    latencyMs: Date.now() - started,
                });
            } catch (error) {
                this.logger.warn(
                    `Study brief skipped: ${
                        error instanceof Error ? error.message : String(error)
                    }`,
                );
            }
        }

        return {
            profile,
            path: trimmed,
            studyBrief,
            recommendedActionItems,
        };
    }
}
