import {
    BadRequestException,
    Injectable,
    Logger,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository, SelectQueryBuilder } from 'typeorm';

import { OrgBranchScope } from '../../auth/decorators/org-branch-scope.decorator';
import { Answer } from '../../answers/entities/answer.entity';
import { Leaderboard } from '../../leaderboard/entities/leaderboard.entity';
import { Result } from '../../results/entities/result.entity';
import { TrainingSession } from '../../training-hours/entities/training-session.entity';
import { Test } from '../../test/entities/test.entity';
import {
    isExamWindowClosed,
    isExamWindowPending,
} from '../../test/utils/exam-window.util';
import {
    AttemptStatus,
    TestAttempt,
} from '../../test_attempts/entities/test_attempt.entity';
import { User, UserStatus } from '../../user/entities/user.entity';
import { REPORT_LEARNER_ROLES } from '../constants/report-user-exclusions.constant';
import {
    AdminAtRiskUserDto,
    AdminBranchComparisonDto,
    AdminBranchTopPerformersDto,
    AdminChallengingQuestionDto,
    AdminEffectivenessTrendPointDto,
    AdminHighPotentialUserDto,
    AdminKeyAreaDto,
    AdminKnowledgeImprovementDto,
    AdminLeaderboardEntryDto,
    AdminLeaderboardInsightsDto,
    AdminOverviewReportDto,
    AdminPassRateDto,
    AdminPerformerDto,
    AdminRankingEntryDto,
    AdminReportFiltersDto,
    AdminReportSortOrder,
    AdminReportTimeframe,
    AdminSkillGapDto,
    AdminTestCompletionSummaryDto,
    AdminAttemptResultItemDto,
    AdminAttemptsResultsBreakdownReportDto,
    AdminImprovementTrend,
    AdminIncompleteAttemptItemDto,
    AdminLearnerAttemptsBreakdownDto,
    AdminLearnerTestBreakdownDto,
    AdminTestPassFailDto,
    AdminTestsNotCompletedReportDto,
    AdminTestsNotCompletedUserDto,
    AdminTopScorerDto,
    AdminTrainingHoursUserDto,
} from '../dto/admin-insights.dto';
import { EligibleTestService } from '../../ranking/services/eligible-test.service';
import { LearnerRankingService } from '../../ranking/services/learner-ranking.service';
import { ReportAudienceService } from './report-audience.service';
import { LearnerRankingStats } from '../../ranking/types/learner-ranking-stats.type';
import { compareLearnerRankingStats } from '../../ranking/utils/ranking-comparator.util';

/** Minutes in one hour for display conversion. */
const MINUTES_PER_HOUR = 60;

/** Default ranked-list size. */
const DEFAULT_LIMIT = 10;

/** Hub overview uses a compact top-N. */
const OVERVIEW_LIMIT = 5;

/** Scores at or below this are treated as weak knowledge. */
const LOW_SCORE_THRESHOLD = 60;

/** Pass rates at or below this signal high failure. */
const HIGH_FAILURE_PASS_RATE = 60;

/** Minimum results required before ranking a learner. */
const MIN_RESULTS_FOR_RANKING = 1;

/** Improvement threshold (percentage points) for high-potential users. */
const HIGH_POTENTIAL_IMPROVEMENT = 5;

/** Absolute score threshold for high-potential users. */
const HIGH_POTENTIAL_SCORE = 75;

/** At-risk: low engagement ceiling for results in the current window. */
const AT_RISK_MAX_RESULTS = 2;

/** Hard ceiling on full-org ranking rows so a PDF stays deliverable by email. */
const MAX_RANKING_ROWS = 1000;

/** Score-delta threshold (percentage points) used to label improving/declining. */
const TREND_DELTA_THRESHOLD = 5;

/** Milliseconds in one hour for span metrics. */
const MS_PER_HOUR = 60 * 60 * 1000;

/** Hard ceiling so a dense breakdown stays deliverable by email. */
const MAX_BREAKDOWN_LEARNERS = 500;

/** Learners celebrated per branch in the leaderboard report. */
const BRANCH_TOP_PERFORMER_COUNT = 3;

/** Default number of highest-scoring test results to celebrate. */
const TOP_SCORER_LIMIT = 10;

/** Date window derived from timeframe or explicit start/end. */
interface DateWindow {
    start: Date;
    end: Date;
    previousStart: Date;
    previousEnd: Date;
    label: AdminReportTimeframe;
}

/** Active test that was available during the selected report month. */
interface RelevantReportTest {
    readonly testId: number;
    readonly testTitle: string;
    readonly courseTitle: string | null;
    readonly testBranchId: string | null;
    readonly courseBranchId: string | null;
    readonly examStartDate: Date | null;
    readonly examEndDate: Date | null;
}

/** Best attempt outcome for a learner+test as of month-end. */
type AttemptOutcome = 'submitted' | 'incomplete' | 'none';

/** Graded result row used while assembling the attempts/results breakdown. */
interface BreakdownResultRow {
    readonly resultId: number;
    readonly attemptId: number;
    readonly attemptNumber: number;
    readonly userId: string;
    readonly firstName: string;
    readonly lastName: string;
    readonly branchName: string | null;
    readonly branchAlias: string | null;
    readonly testId: number;
    readonly testTitle: string;
    readonly courseTitle: string | null;
    readonly score: number;
    readonly maxScore: number;
    readonly percentage: number;
    readonly passed: boolean;
    readonly submittedAt: Date;
}

/** Attempt row used while assembling the attempts/results breakdown. */
interface BreakdownAttemptRow {
    readonly attemptId: number;
    readonly attemptNumber: number;
    readonly userId: string;
    readonly firstName: string;
    readonly lastName: string;
    readonly branchName: string | null;
    readonly branchAlias: string | null;
    readonly testId: number;
    readonly testTitle: string;
    readonly courseTitle: string | null;
    readonly status: AttemptStatus;
    readonly startTime: Date;
    readonly submitTime: Date | null;
    readonly progressPercentage: number;
}

/** Per-test accumulator used while grouping breakdown rows. */
interface BreakdownTestBucket {
    testId: number;
    testTitle: string;
    courseTitle: string | null;
    results: AdminAttemptResultItemDto[];
    incompleteAttempts: AdminIncompleteAttemptItemDto[];
    attemptIds: Set<number>;
}

/** A roster learner on the leaderboard, with their display details. */
interface RosterLearner {
    readonly userId: string;
    readonly firstName: string;
    readonly lastName: string;
    readonly branchId: string | null;
    readonly branchName: string | null;
    readonly branchAlias: string | null;
}

/** A roster learner joined to their participation-aware ranking metrics. */
interface RankedLearner {
    readonly learner: RosterLearner;
    readonly stats: LearnerRankingStats;
}

/** Per-learner accumulator used while grouping breakdown rows. */
interface BreakdownLearnerBucket {
    profile: {
        userId: string;
        firstName: string;
        lastName: string;
        branchName: string | null;
        branchAlias: string | null;
    };
    tests: Map<number, BreakdownTestBucket>;
}

/**
 * Org-scoped admin reporting catalogue for owner / admin / master_admin.
 * All queries require organization context and optionally filter by branch.
 */
@Injectable()
export class AdminInsightsReportsService {
    private readonly logger = new Logger(AdminInsightsReportsService.name);

    constructor(
        @InjectRepository(Result)
        private readonly resultRepository: Repository<Result>,
        @InjectRepository(TrainingSession)
        private readonly sessionRepository: Repository<TrainingSession>,
        @InjectRepository(Leaderboard)
        private readonly leaderboardRepository: Repository<Leaderboard>,
        @InjectRepository(Answer)
        private readonly answerRepository: Repository<Answer>,
        @InjectRepository(User)
        private readonly userRepository: Repository<User>,
        @InjectRepository(Test)
        private readonly testRepository: Repository<Test>,
        @InjectRepository(TestAttempt)
        private readonly testAttemptRepository: Repository<TestAttempt>,
        private readonly eligibleTestService: EligibleTestService,
        private readonly learnerRankingService: LearnerRankingService,
        private readonly reportAudienceService: ReportAudienceService,
    ) {}

    /** Executive hub payload combining KPIs and actionable slices. */
    async getOverview(
        scope: OrgBranchScope,
        filters: AdminReportFiltersDto = {},
    ): Promise<AdminOverviewReportDto> {
        const orgId = this.requireOrg(scope);
        const timeframe = filters.timeframe ?? 'month';
        const branchId = filters.branchId;
        const limit = OVERVIEW_LIMIT;

        const [
            topPerformers,
            worstPerformers,
            passFail,
            branchComparison,
            atRiskUsers,
            highPotentialUsers,
            keyAreas,
            effectivenessTrends,
            trainingHours,
        ] = await Promise.all([
            this.getPerformers(scope, {
                ...filters,
                order: 'desc',
                limit,
            }),
            this.getPerformers(scope, {
                ...filters,
                order: 'asc',
                limit,
            }),
            this.getPassFailRanking(scope, { ...filters, limit }),
            this.getBranchComparison(scope, filters),
            this.getAtRiskUsers(scope, { ...filters, limit }),
            this.getHighPotentialUsers(scope, { ...filters, limit }),
            this.getKeyAreas(scope, { ...filters, limit }),
            this.getEffectivenessTrends(scope, filters),
            this.getTrainingHours(scope, { ...filters, limit: 100 }),
        ]);

        const window = this.resolveWindow(filters);
        const [kpiRows, activeLearnerNames] = await Promise.all([
            (
                await this.buildScopedResultsQuery(orgId, branchId)
            )
                .andWhere('result.calculatedAt >= :start', { start: window.start })
                .andWhere('result.calculatedAt < :end', { end: window.end })
                .select('AVG(result.percentage)', 'averageScore')
                .addSelect('COUNT(result.resultId)', 'resultsCount')
                .addSelect(
                    'SUM(CASE WHEN result.passed = true THEN 1 ELSE 0 END)',
                    'passedCount',
                )
                .addSelect('COUNT(DISTINCT result.userId)', 'activeLearners')
                .getRawOne<{
                    averageScore: string;
                    resultsCount: string;
                    passedCount: string;
                    activeLearners: string;
                }>(),
            this.listActiveLearnerNames(orgId, branchId, window),
        ]);

        const totalResults = Number(kpiRows?.resultsCount) || 0;
        const passedCount = Number(kpiRows?.passedCount) || 0;
        const totalTrainingHours = this.round(
            trainingHours.reduce((sum, row) => sum + row.totalHours, 0),
        );

        return {
            kpis: {
                averageKnowledgeScore: this.round(
                    Number(kpiRows?.averageScore) || 0,
                ),
                overallPassRate:
                    totalResults > 0
                        ? this.round((passedCount / totalResults) * 100)
                        : 0,
                totalResults,
                activeLearners: Number(kpiRows?.activeLearners) || 0,
                activeLearnerNames,
                totalTrainingHours,
                atRiskUserCount: atRiskUsers.length,
                highPotentialUserCount: highPotentialUsers.length,
                keyAreaCount: keyAreas.length,
            },
            topPerformers,
            worstPerformers,
            mostFailedTests: passFail.mostFailed,
            mostPassedTests: passFail.mostPassed,
            branchComparison,
            atRiskUsers,
            highPotentialUsers,
            keyAreas,
            effectivenessTrends,
            generatedAt: new Date(),
            timeframe,
            trainingHours,
        };
    }

    /**
     * Top or worst performers, ranked on the shared participation-aware score.
     *
     * Only eligible tests count — active tests whose exam window closed inside
     * the selected timeframe (bucketed by `examEndDate`). Each test contributes
     * one result (the learner's latest attempt), so retries no longer inflate
     * `resultsCount` or drag `averageScore` down.
     *
     * `order=desc` (top performers) drops learners who completed no eligible
     * test — a blank row is not an achievement. `order=asc` (needs support)
     * keeps them, because non-participation is the strongest coaching signal.
     */
    async getPerformers(
        scope: OrgBranchScope,
        filters: AdminReportFiltersDto = {},
    ): Promise<AdminPerformerDto[]> {
        const order: AdminReportSortOrder =
            filters.order === 'asc' ? 'asc' : 'desc';
        const limit = this.resolveLimit(filters.limit);
        const ranked = await this.rankLearnersForWindow(scope, filters);

        const eligible =
            order === 'desc'
                ? ranked.filter(
                      entry =>
                          entry.stats.testsCompleted >=
                          MIN_RESULTS_FOR_RANKING,
                  )
                : ranked;

        const ordered = order === 'desc' ? eligible : [...eligible].reverse();

        return ordered.slice(0, limit).map(entry => this.mapPerformer(entry));
    }

    /**
     * Ranks every active learner in scope over the eligible tests whose exam
     * window closed inside the selected timeframe. Returned best-first.
     */
    private async rankLearnersForWindow(
        scope: OrgBranchScope,
        filters: AdminReportFiltersDto,
    ): Promise<RankedLearner[]> {
        const orgId = this.requireOrg(scope);
        const window = this.resolveWindow(filters);

        const [roster, eligibleTests] = await Promise.all([
            this.getLearnerRoster(orgId, filters.branchId),
            this.eligibleTestService.resolveEligibleTests({
                orgId,
                branchId: filters.branchId,
                periodStart: window.start,
                periodEnd: window.end,
            }),
        ]);

        const statsByUser =
            await this.learnerRankingService.buildLearnerRankingStats({
                orgId,
                branchId: filters.branchId,
                eligibleTests,
                learners: roster,
            });

        return roster
            .map(learner => ({
                learner,
                stats: statsByUser.get(learner.userId),
            }))
            .filter(
                (entry): entry is RankedLearner => entry.stats !== undefined,
            )
            .sort(
                (left, right) =>
                    compareLearnerRankingStats(left.stats, right.stats) ||
                    `${left.learner.lastName} ${left.learner.firstName}`.localeCompare(
                        `${right.learner.lastName} ${right.learner.firstName}`,
                    ),
            );
    }

    /** Current training hours per user for a month (default: current UTC month). */
    async getTrainingHours(
        scope: OrgBranchScope,
        filters: AdminReportFiltersDto = {},
    ): Promise<AdminTrainingHoursUserDto[]> {
        const orgId = this.requireOrg(scope);
        const yearMonth = filters.yearMonth ?? this.currentYearMonth();
        const { monthStartDate, monthEndDate } =
            this.getMonthDateStrings(yearMonth);
        const limit = this.resolveLimit(filters.limit ?? 50);

        const query = this.sessionRepository
            .createQueryBuilder('session')
            .innerJoin(User, 'user', 'user.id = session.userId')
            .leftJoin('user.branchId', 'userBranch')
            .where('session.orgId = :orgId', { orgId })
            .andWhere('session.activityDate >= :monthStartDate', {
                monthStartDate,
            })
            .andWhere('session.activityDate < :monthEndDate', { monthEndDate })
            .andWhere('user.role IN (:...learnerRoles)', {
                learnerRoles: REPORT_LEARNER_ROLES,
            });

        await this.reportAudienceService.omitFromQuery(
            query,
            'session.userId',
            orgId,
        );

        if (filters.branchId) {
            query.andWhere('session.branchId = :branchId', {
                branchId: filters.branchId,
            });
        }

        const rows = await query
            .select('session.userId', 'userId')
            .addSelect('user.firstName', 'firstName')
            .addSelect('user.lastName', 'lastName')
            .addSelect('MAX(userBranch.name)', 'branchName')
            .addSelect('MAX(userBranch.alias)', 'branchAlias')
            .addSelect('SUM(session.durationMinutes)', 'totalMinutes')
            .addSelect('COUNT(session.id)', 'sessionCount')
            .groupBy('session.userId')
            .addGroupBy('user.firstName')
            .addGroupBy('user.lastName')
            .orderBy('totalMinutes', 'DESC')
            .limit(limit)
            .getRawMany<{
            userId: string;
            firstName: string;
            lastName: string;
            branchName: string | null;
            branchAlias: string | null;
            totalMinutes: string;
            sessionCount: string;
        }>();

        return rows.map(row => {
            const totalMinutes = Number(row.totalMinutes) || 0;
            return {
                userId: row.userId,
                firstName: row.firstName,
                lastName: row.lastName,
                branchName: row.branchName ?? null,
                branchAlias: row.branchAlias ?? null,
                totalMinutes,
                totalHours: this.minutesToHours(totalMinutes),
                sessionCount: Number(row.sessionCount) || 0,
            };
        });
    }

    /** Top failed and passed tests by volume / rate. */
    async getPassFailRanking(
        scope: OrgBranchScope,
        filters: AdminReportFiltersDto = {},
    ): Promise<{
        mostFailed: AdminTestPassFailDto[];
        mostPassed: AdminTestPassFailDto[];
    }> {
        const rankings = await this.getTestRankings(scope, filters);
        const limit = this.resolveLimit(filters.limit ?? OVERVIEW_LIMIT);

        const mostFailed = [...rankings]
            .filter(row => row.failedCount > 0)
            .sort((a, b) => b.failedCount - a.failedCount || a.passRate - b.passRate)
            .slice(0, limit);

        const mostPassed = [...rankings]
            .filter(row => row.passedCount > 0)
            .sort((a, b) => b.passedCount - a.passedCount || b.passRate - a.passRate)
            .slice(0, limit);

        return { mostFailed, mostPassed };
    }

    /** Average pass rate per test and course. */
    async getPassRates(
        scope: OrgBranchScope,
        filters: AdminReportFiltersDto = {},
    ): Promise<AdminPassRateDto[]> {
        const testRows = await this.getTestRankings(scope, filters);
        const courseMap = new Map<
            number,
            {
                title: string;
                totalAttempts: number;
                passedCount: number;
                scoreSum: number;
            }
        >();

        testRows.forEach(row => {
            if (row.courseId == null) {
                return;
            }
            const existing = courseMap.get(row.courseId) ?? {
                title: row.courseTitle ?? `Course ${row.courseId}`,
                totalAttempts: 0,
                passedCount: 0,
                scoreSum: 0,
            };
            existing.totalAttempts += row.totalAttempts;
            existing.passedCount += row.passedCount;
            existing.scoreSum += row.averageScore * row.totalAttempts;
            courseMap.set(row.courseId, existing);
        });

        const testRates: AdminPassRateDto[] = testRows.map(row => ({
            entityType: 'test',
            entityId: row.testId,
            title: row.testTitle,
            totalAttempts: row.totalAttempts,
            passRate: row.passRate,
            averageScore: row.averageScore,
        }));

        const courseRates: AdminPassRateDto[] = Array.from(
            courseMap.entries(),
        ).map(([courseId, stats]) => ({
            entityType: 'course' as const,
            entityId: courseId,
            title: stats.title,
            totalAttempts: stats.totalAttempts,
            passRate:
                stats.totalAttempts > 0
                    ? this.round(
                          (stats.passedCount / stats.totalAttempts) * 100,
                      )
                    : 0,
            averageScore:
                stats.totalAttempts > 0
                    ? this.round(stats.scoreSum / stats.totalAttempts)
                    : 0,
        }));

        return [...courseRates, ...testRates].sort(
            (a, b) => a.passRate - b.passRate,
        );
    }

    /** Highest / lowest knowledge-score improvement vs previous period. */
    async getKnowledgeImprovement(
        scope: OrgBranchScope,
        filters: AdminReportFiltersDto = {},
    ): Promise<{
        highest: AdminKnowledgeImprovementDto[];
        lowest: AdminKnowledgeImprovementDto[];
    }> {
        const improvements = await this.computeImprovements(scope, filters);
        const limit = this.resolveLimit(filters.limit ?? OVERVIEW_LIMIT);

        const highest = [...improvements]
            .sort((a, b) => b.improvementDelta - a.improvementDelta)
            .slice(0, limit);
        const lowest = [...improvements]
            .sort((a, b) => a.improvementDelta - b.improvementDelta)
            .slice(0, limit);

        return { highest, lowest };
    }

    /** Overall and optional branch-scoped leaderboard snapshot. */
    async getLeaderboards(
        scope: OrgBranchScope,
        filters: AdminReportFiltersDto = {},
    ): Promise<{
        overall: AdminLeaderboardEntryDto[];
        byBranch: AdminLeaderboardEntryDto[];
    }> {
        const orgId = this.requireOrg(scope);
        const limit = this.resolveLimit(filters.limit);

        const overallQuery = this.leaderboardRepository
            .createQueryBuilder('l')
            .innerJoin('l.user', 'user')
            .leftJoin('user.branchId', 'userBranch')
            .leftJoin('l.course', 'course')
            .leftJoin('l.orgId', 'org')
            .where('org.id = :orgId', { orgId })
            .andWhere('user.role IN (:...learnerRoles)', {
                learnerRoles: REPORT_LEARNER_ROLES,
            })
            .select('user.id', 'userId')
            .addSelect('user.firstName', 'firstName')
            .addSelect('user.lastName', 'lastName')
            .addSelect('MAX(userBranch.name)', 'branchName')
            .addSelect('SUM(l.totalPoints)', 'totalPoints')
            .addSelect('AVG(l.averageScore)', 'averageScore')
            .addSelect('MIN(l.rank)', 'rank')
            .groupBy('user.id')
            .addGroupBy('user.firstName')
            .addGroupBy('user.lastName')
            .orderBy('totalPoints', 'DESC')
            .limit(limit);

        if (filters.branchId) {
            overallQuery
                .leftJoin('l.branchId', 'branch')
                .andWhere('branch.id = :branchId', {
                    branchId: filters.branchId,
                });
        }

        await this.reportAudienceService.omitFromQuery(
            overallQuery,
            'user.id',
            orgId,
        );

        const overallRows = await overallQuery.getRawMany<{
            userId: string;
            firstName: string;
            lastName: string;
            branchName: string | null;
            totalPoints: string;
            averageScore: string;
            rank: string;
        }>();

        const byBranchQuery = this.leaderboardRepository
            .createQueryBuilder('l')
            .innerJoin('l.user', 'user')
            .leftJoin('user.branchId', 'userBranch')
            .leftJoin('l.course', 'course')
            .leftJoin('l.orgId', 'org')
            .leftJoin('l.branchId', 'branch')
            .where('org.id = :orgId', { orgId })
            .andWhere('user.role IN (:...learnerRoles)', {
                learnerRoles: REPORT_LEARNER_ROLES,
            })
            .select('user.id', 'userId')
            .addSelect('user.firstName', 'firstName')
            .addSelect('user.lastName', 'lastName')
            .addSelect('MAX(COALESCE(branch.name, userBranch.name))', 'branchName')
            .addSelect('SUM(l.totalPoints)', 'totalPoints')
            .addSelect('AVG(l.averageScore)', 'averageScore')
            .addSelect('MIN(l.rank)', 'rank')
            .addSelect('MAX(course.courseId)', 'courseId')
            .addSelect('MAX(course.title)', 'courseTitle')
            .groupBy('user.id')
            .addGroupBy('user.firstName')
            .addGroupBy('user.lastName')
            .orderBy('totalPoints', 'DESC')
            .limit(limit);

        if (filters.branchId) {
            byBranchQuery.andWhere('branch.id = :branchId', {
                branchId: filters.branchId,
            });
        }

        await this.reportAudienceService.omitFromQuery(
            byBranchQuery,
            'user.id',
            orgId,
        );

        const byBranchRows = await byBranchQuery.getRawMany<{
            userId: string;
            firstName: string;
            lastName: string;
            branchName: string | null;
            totalPoints: string;
            averageScore: string;
            rank: string;
            courseId: string | null;
            courseTitle: string | null;
        }>();

        return {
            overall: overallRows.map((row, index) => ({
                userId: row.userId,
                firstName: row.firstName,
                lastName: row.lastName,
                branchName: row.branchName ?? null,
                totalPoints: this.round(Number(row.totalPoints) || 0),
                averageScore: this.round(Number(row.averageScore) || 0),
                rank: Number(row.rank) || index + 1,
                courseId: null,
                courseTitle: null,
            })),
            byBranch: byBranchRows.map((row, index) => ({
                userId: row.userId,
                firstName: row.firstName,
                lastName: row.lastName,
                branchName: row.branchName ?? null,
                totalPoints: this.round(Number(row.totalPoints) || 0),
                averageScore: this.round(Number(row.averageScore) || 0),
                rank: Number(row.rank) || index + 1,
                courseId: row.courseId ? Number(row.courseId) : null,
                courseTitle: row.courseTitle ?? null,
            })),
        };
    }

    /**
     * Motivation-focused leaderboard datasets.
     *
     * Rankings cover every active learner in the organization and use the
     * shared participation-aware score over all eligible tests — active tests
     * whose exam window has fully closed. Rankings are lifetime (no period
     * bound) so the board reflects standing rather than a single month, while
     * top scorers and completion totals stay scoped to the reporting window so
     * digests stay topical.
     */
    async getLeaderboardInsights(
        scope: OrgBranchScope,
        filters: AdminReportFiltersDto = {},
    ): Promise<AdminLeaderboardInsightsDto> {
        const orgId = this.requireOrg(scope);
        const branchId = filters.branchId;
        const window = this.resolveWindow(filters);

        const [roster, lifetimeTests, windowTests, topScorers] =
            await Promise.all([
                this.getLearnerRoster(orgId, branchId),
                this.eligibleTestService.resolveEligibleTests({
                    orgId,
                    branchId,
                }),
                this.eligibleTestService.resolveEligibleTests({
                    orgId,
                    branchId,
                    periodStart: window.start,
                    periodEnd: window.end,
                }),
                this.getTopScorers(
                    orgId,
                    branchId,
                    window.start,
                    window.end,
                    this.resolveLimit(filters.limit ?? TOP_SCORER_LIMIT),
                ),
            ]);

        const [lifetimeStats, windowStats] = await Promise.all([
            this.learnerRankingService.buildLearnerRankingStats({
                orgId,
                branchId,
                eligibleTests: lifetimeTests,
                learners: roster,
            }),
            this.learnerRankingService.buildLearnerRankingStats({
                orgId,
                branchId,
                eligibleTests: windowTests,
                learners: roster,
            }),
        ]);

        const fullRankings = this.buildRankings(roster, lifetimeStats);

        return {
            fullRankings,
            branchTopPerformers: this.buildBranchTopPerformers(fullRankings),
            topScorers,
            testCompletion: this.summariseTestCompletion(windowStats),
        };
    }

    /**
     * Learners who still owe tests for a calendar month.
     *
     * Month filter (`filters.yearMonth`, default current UTC month):
     * - Relevant tests are those available during that month (created before
     *   month-end, exam window overlapping the month when scheduled).
     * - Completion is evaluated as of month-end (a July submit still counts
     *   in August so people are not re-flagged after they finish).
     *
     * Exam-window filter (applied to both groups below):
     * - A test is only “not completed” after its window has fully passed.
     * - `examStartDate` and `examEndDate` must both be on or before today, and
     *   the inclusive end day must already be over (`isExamWindowClosed`).
     * - Future windows and currently-open windows are excluded — learners
     *   cannot sit a test before it opens, and still have time while it is open.
     *
     * Two groups:
     * 1. No attempts — never started the test before month-end.
     * 2. Incomplete — only `in_progress` or `expired` attempts (started, never submitted).
     */
    async getTestsNotCompleted(
        scope: OrgBranchScope,
        filters: AdminReportFiltersDto = {},
    ): Promise<AdminTestsNotCompletedReportDto> {
        const orgId = this.requireOrg(scope);
        const yearMonth = filters.yearMonth ?? this.currentYearMonth();
        const { monthStartDate, monthEndDate } =
            this.getMonthDateStrings(yearMonth);
        const monthStart = new Date(`${monthStartDate}T00:00:00.000Z`);
        const monthEnd = new Date(`${monthEndDate}T00:00:00.000Z`);
        const now = new Date();

        const [roster, monthTests] = await Promise.all([
            this.getLearnerRoster(orgId, filters.branchId),
            this.getTestsAvailableInMonth(
                orgId,
                filters.branchId,
                monthStart,
                monthEnd,
            ),
        ]);

        // Both PDF sections share this list: drop any test whose exam window
        // has not fully elapsed as of today (pending start or still open).
        const tests = monthTests.filter(test =>
            this.hasExamWindowFullyPassed(test, now),
        );

        if (roster.length === 0 || tests.length === 0) {
            return {
                yearMonth,
                monthLabel: this.formatMonthLabel(yearMonth),
                usersWithNoAttempts: [],
                usersWithIncompleteAttempts: [],
            };
        }

        const attemptsByUserAndTest = await this.getAttemptOutcomesByUserAndTest(
            tests.map(test => test.testId),
            monthEnd,
        );

        const usersWithNoAttempts: AdminTestsNotCompletedUserDto[] = [];
        const usersWithIncompleteAttempts: AdminTestsNotCompletedUserDto[] = [];

        for (const learner of roster) {
            const expectedTests = tests.filter(test =>
                this.isTestExpectedForLearner(test, learner.branchId),
            );
            if (expectedTests.length === 0) {
                continue;
            }

            const noAttemptTests: RelevantReportTest[] = [];
            const incompleteTests: RelevantReportTest[] = [];

            for (const test of expectedTests) {
                const key = `${learner.userId}:${test.testId}`;
                const outcome = attemptsByUserAndTest.get(key) ?? 'none';
                if (outcome === 'submitted') {
                    continue;
                }
                if (outcome === 'incomplete') {
                    incompleteTests.push(test);
                } else {
                    noAttemptTests.push(test);
                }
            }

            if (noAttemptTests.length > 0) {
                usersWithNoAttempts.push(
                    this.mapTestsNotCompletedUser(learner, noAttemptTests),
                );
            }
            if (incompleteTests.length > 0) {
                usersWithIncompleteAttempts.push(
                    this.mapTestsNotCompletedUser(learner, incompleteTests),
                );
            }
        }

        return {
            yearMonth,
            monthLabel: this.formatMonthLabel(yearMonth),
            usersWithNoAttempts,
            usersWithIncompleteAttempts,
        };
    }

    /**
     * Full per-learner, per-test attempt and result history for the window.
     *
     * Unlike leaderboard slices (best/final score only), every non-voided
     * graded result is returned so retries and earlier failures stay visible.
     * Learners with no attempts and no results in the window are omitted.
     */
    async getAttemptsResultsBreakdown(
        scope: OrgBranchScope,
        filters: AdminReportFiltersDto = {},
    ): Promise<AdminAttemptsResultsBreakdownReportDto> {
        const orgId = this.requireOrg(scope);
        const window = this.resolveWindow(filters);
        const [resultRows, attemptRows] = await Promise.all([
            this.fetchBreakdownResultRows(orgId, filters.branchId, window),
            this.fetchBreakdownAttemptRows(orgId, filters.branchId, window),
        ]);

        const learners = this.assembleAttemptsResultsBreakdown(
            resultRows,
            attemptRows,
        );

        return {
            timeframe: window.label,
            learnerCount: learners.length,
            learners,
        };
    }

    /** Per-branch knowledge, pass rate, and training hours. */
    async getBranchComparison(
        scope: OrgBranchScope,
        filters: AdminReportFiltersDto = {},
    ): Promise<AdminBranchComparisonDto[]> {
        const orgId = this.requireOrg(scope);
        const window = this.resolveWindow(filters);

        const resultRows = await (
            await this.buildScopedResultsQuery(orgId, filters.branchId)
        )
            .leftJoin('result.branchId', 'branch')
            .andWhere('result.calculatedAt >= :start', { start: window.start })
            .andWhere('result.calculatedAt < :end', { end: window.end })
            .andWhere('branch.id IS NOT NULL')
            .select('branch.id', 'branchId')
            .addSelect('branch.name', 'branchName')
            .addSelect('branch.alias', 'branchAlias')
            .addSelect('AVG(result.percentage)', 'averageScore')
            .addSelect('COUNT(result.resultId)', 'resultsCount')
            .addSelect(
                'SUM(CASE WHEN result.passed = true THEN 1 ELSE 0 END)',
                'passedCount',
            )
            .addSelect('COUNT(DISTINCT result.userId)', 'activeLearners')
            .groupBy('branch.id')
            .addGroupBy('branch.name')
            .addGroupBy('branch.alias')
            .getRawMany<{
                branchId: string;
                branchName: string;
                branchAlias: string | null;
                averageScore: string;
                resultsCount: string;
                passedCount: string;
                activeLearners: string;
            }>();

        const yearMonth = filters.yearMonth ?? this.currentYearMonth();
        const { monthStartDate, monthEndDate } =
            this.getMonthDateStrings(yearMonth);

        const sessionQuery = this.sessionRepository
            .createQueryBuilder('session')
            .leftJoin('session.branchId', 'branch')
            .where('session.orgId = :orgId', { orgId })
            .andWhere('session.branchId IS NOT NULL')
            .andWhere('session.activityDate >= :monthStartDate', {
                monthStartDate,
            })
            .andWhere('session.activityDate < :monthEndDate', { monthEndDate })
            .select('branch.id', 'branchId')
            .addSelect('SUM(session.durationMinutes)', 'totalMinutes')
            .groupBy('branch.id');

        if (filters.branchId) {
            sessionQuery.andWhere('session.branchId = :branchId', {
                branchId: filters.branchId,
            });
        }

        await this.reportAudienceService.omitFromQuery(
            sessionQuery,
            'session.userId',
            orgId,
        );

        const sessionRows = await sessionQuery.getRawMany<{
            branchId: string;
            totalMinutes: string;
        }>();

        const hoursByBranch = new Map(
            sessionRows.map(row => [
                row.branchId,
                this.minutesToHours(Number(row.totalMinutes) || 0),
            ]),
        );

        return resultRows
            .map(row => {
                const resultsCount = Number(row.resultsCount) || 0;
                const passedCount = Number(row.passedCount) || 0;
                return {
                    branchId: row.branchId,
                    branchName: row.branchName,
                    branchAlias: row.branchAlias ?? null,
                    averageScore: this.round(Number(row.averageScore) || 0),
                    passRate:
                        resultsCount > 0
                            ? this.round((passedCount / resultsCount) * 100)
                            : 0,
                    resultsCount,
                    totalHours: hoursByBranch.get(row.branchId) ?? 0,
                    activeLearners: Number(row.activeLearners) || 0,
                };
            })
            .sort((a, b) => b.averageScore - a.averageScore);
    }

    /** Learners with low engagement and weak / declining scores. */
    async getAtRiskUsers(
        scope: OrgBranchScope,
        filters: AdminReportFiltersDto = {},
    ): Promise<AdminAtRiskUserDto[]> {
        const improvements = await this.computeImprovements(scope, filters);
        const limit = this.resolveLimit(filters.limit ?? OVERVIEW_LIMIT);

        return improvements
            .map(row => {
                const riskReasons: string[] = [];
                if (row.currentAverage <= LOW_SCORE_THRESHOLD) {
                    riskReasons.push('Low knowledge score');
                }
                if (row.improvementDelta <= 0) {
                    riskReasons.push('Stagnant or declining improvement');
                }
                if (row.currentResultsCount <= AT_RISK_MAX_RESULTS) {
                    riskReasons.push('Low engagement');
                }
                return {
                    userId: row.userId,
                    firstName: row.firstName,
                    lastName: row.lastName,
                    branchName: row.branchName,
                    branchAlias: row.branchAlias,
                    averageScore: row.currentAverage,
                    improvementDelta: row.improvementDelta,
                    resultsCount: row.currentResultsCount,
                    riskReasons,
                };
            })
            .filter(row => row.riskReasons.length >= 2)
            .sort(
                (a, b) =>
                    a.averageScore - b.averageScore ||
                    a.improvementDelta - b.improvementDelta,
            )
            .slice(0, limit);
    }

    /** Learners with strong improvement and high absolute scores. */
    async getHighPotentialUsers(
        scope: OrgBranchScope,
        filters: AdminReportFiltersDto = {},
    ): Promise<AdminHighPotentialUserDto[]> {
        const improvements = await this.computeImprovements(scope, filters);
        const limit = this.resolveLimit(filters.limit ?? OVERVIEW_LIMIT);

        return improvements
            .filter(
                row =>
                    row.improvementDelta >= HIGH_POTENTIAL_IMPROVEMENT &&
                    row.currentAverage >= HIGH_POTENTIAL_SCORE,
            )
            .sort(
                (a, b) =>
                    b.improvementDelta - a.improvementDelta ||
                    b.currentAverage - a.currentAverage,
            )
            .slice(0, limit)
            .map(row => ({
                userId: row.userId,
                firstName: row.firstName,
                lastName: row.lastName,
                branchName: row.branchName,
                branchAlias: row.branchAlias,
                averageScore: row.currentAverage,
                improvementDelta: row.improvementDelta,
                resultsCount: row.currentResultsCount,
            }));
    }

    /** Questions with the highest incorrect-answer rates. */
    async getChallengingQuestions(
        scope: OrgBranchScope,
        filters: AdminReportFiltersDto = {},
    ): Promise<AdminChallengingQuestionDto[]> {
        const orgId = this.requireOrg(scope);
        const window = this.resolveWindow(filters);
        const limit = this.resolveLimit(filters.limit ?? OVERVIEW_LIMIT);

        const query = this.answerRepository
            .createQueryBuilder('answer')
            .innerJoin('answer.question', 'question')
            .innerJoin('question.test', 'test')
            .innerJoin('answer.organization', 'org')
            .leftJoin('answer.selectedOption', 'wrongOption')
            .where('org.id = :orgId', { orgId })
            .andWhere('answer.createdAt >= :start', { start: window.start })
            .andWhere('answer.createdAt < :end', { end: window.end })
            .andWhere('answer.isMarked = true')
            .select('question.questionId', 'questionId')
            .addSelect('question.questionText', 'questionText')
            .addSelect('test.testId', 'testId')
            .addSelect('test.title', 'testTitle')
            .addSelect('COUNT(answer.answerId)', 'totalAnswers')
            .addSelect(
                'SUM(CASE WHEN answer.isCorrect = false THEN 1 ELSE 0 END)',
                'incorrectCount',
            )
            .groupBy('question.questionId')
            .addGroupBy('question.questionText')
            .addGroupBy('test.testId')
            .addGroupBy('test.title')
            .having('COUNT(answer.answerId) >= 3')
            .orderBy('incorrectCount', 'DESC')
            .limit(limit);

        if (filters.branchId) {
            query
                .leftJoin('answer.branch', 'branch')
                .andWhere('branch.id = :branchId', {
                    branchId: filters.branchId,
                });
        }

        await this.reportAudienceService.omitFromQuery(
            query,
            'answer.userId',
            orgId,
        );

        const rows = await query.getRawMany<{
            questionId: string;
            questionText: string;
            testId: string;
            testTitle: string;
            totalAnswers: string;
            incorrectCount: string;
        }>();

        const results: AdminChallengingQuestionDto[] = [];

        for (const row of rows) {
            const totalAnswers = Number(row.totalAnswers) || 0;
            const incorrectCount = Number(row.incorrectCount) || 0;

            const wrongOptionQuery = this.answerRepository
                .createQueryBuilder('answer')
                .leftJoin('answer.selectedOption', 'option')
                .innerJoin('answer.organization', 'org')
                .where('org.id = :orgId', { orgId })
                .andWhere('answer.questionId = :questionId', {
                    questionId: Number(row.questionId),
                })
                .andWhere('answer.isCorrect = false')
                .andWhere('answer.selectedOptionId IS NOT NULL')
                .andWhere('answer.createdAt >= :start', { start: window.start })
                .andWhere('answer.createdAt < :end', { end: window.end })
                .select('option.optionId', 'optionId')
                .addSelect('option.optionText', 'optionText')
                .addSelect('COUNT(*)', 'wrongCount')
                .groupBy('option.optionId')
                .addGroupBy('option.optionText')
                .orderBy('wrongCount', 'DESC')
                .limit(1);

            if (filters.branchId) {
                wrongOptionQuery
                    .leftJoin('answer.branch', 'branch')
                    .andWhere('branch.id = :branchId', {
                        branchId: filters.branchId,
                    });
            }

            await this.reportAudienceService.omitFromQuery(
                wrongOptionQuery,
                'answer.userId',
                orgId,
            );

            const wrongOption = await wrongOptionQuery.getRawOne<{
                optionId: string;
                optionText: string;
            }>();

            results.push({
                questionId: Number(row.questionId),
                questionText: row.questionText,
                testId: Number(row.testId),
                testTitle: row.testTitle,
                totalAnswers,
                incorrectCount,
                incorrectRate:
                    totalAnswers > 0
                        ? this.round((incorrectCount / totalAnswers) * 100)
                        : 0,
                mostCommonWrongOptionId: wrongOption?.optionId
                    ? Number(wrongOption.optionId)
                    : null,
                mostCommonWrongOptionText: wrongOption?.optionText ?? null,
            });
        }

        return results.sort((a, b) => b.incorrectRate - a.incorrectRate);
    }

    /** Courses with the weakest knowledge outcomes. */
    async getSkillGaps(
        scope: OrgBranchScope,
        filters: AdminReportFiltersDto = {},
    ): Promise<AdminSkillGapDto[]> {
        const passRates = await this.getPassRates(scope, filters);
        const limit = this.resolveLimit(filters.limit ?? OVERVIEW_LIMIT);

        return passRates
            .filter(row => row.entityType === 'course' && row.totalAttempts > 0)
            .map(row => {
                let gapSeverity: AdminSkillGapDto['gapSeverity'] = 'low';
                if (
                    row.averageScore <= LOW_SCORE_THRESHOLD ||
                    row.passRate <= HIGH_FAILURE_PASS_RATE
                ) {
                    gapSeverity = 'high';
                } else if (
                    row.averageScore <= 70 ||
                    row.passRate <= 75
                ) {
                    gapSeverity = 'medium';
                }

                return {
                    courseId: row.entityId,
                    courseTitle: row.title,
                    averageScore: row.averageScore,
                    passRate: row.passRate,
                    resultsCount: row.totalAttempts,
                    gapSeverity,
                };
            })
            .filter(row => row.gapSeverity !== 'low')
            .sort((a, b) => a.averageScore - b.averageScore)
            .slice(0, limit);
    }

    /** Auto-detected courses/tests needing more training attention. */
    async getKeyAreas(
        scope: OrgBranchScope,
        filters: AdminReportFiltersDto = {},
    ): Promise<AdminKeyAreaDto[]> {
        const [testRankings, skillGaps, challengingQuestions] =
            await Promise.all([
                this.getTestRankings(scope, filters),
                this.getSkillGaps(scope, {
                    ...filters,
                    limit: this.resolveLimit(filters.limit ?? 20),
                }),
                this.getChallengingQuestions(scope, {
                    ...filters,
                    limit: this.resolveLimit(filters.limit ?? 10),
                }),
            ]);

        const areas: AdminKeyAreaDto[] = [];

        skillGaps.forEach(gap => {
            const signals: string[] = [];
            if (gap.averageScore <= LOW_SCORE_THRESHOLD) {
                signals.push('Low average knowledge score');
            }
            if (gap.passRate <= HIGH_FAILURE_PASS_RATE) {
                signals.push('High failure rate');
            }
            if (gap.gapSeverity === 'high') {
                signals.push('Severe skill gap');
            }

            areas.push({
                areaType: 'course',
                entityId: gap.courseId,
                title: gap.courseTitle,
                averageScore: gap.averageScore,
                failureRate: this.round(100 - gap.passRate),
                signals,
                priorityScore: this.round(
                    (100 - gap.averageScore) * 0.6 +
                        (100 - gap.passRate) * 0.4,
                ),
            });
        });

        testRankings
            .filter(
                row =>
                    row.averageScore <= LOW_SCORE_THRESHOLD ||
                    row.passRate <= HIGH_FAILURE_PASS_RATE,
            )
            .forEach(row => {
                const signals: string[] = [];
                if (row.averageScore <= LOW_SCORE_THRESHOLD) {
                    signals.push('Low average knowledge score');
                }
                if (row.passRate <= HIGH_FAILURE_PASS_RATE) {
                    signals.push('High failure rate');
                }

                areas.push({
                    areaType: 'test',
                    entityId: row.testId,
                    title: row.testTitle,
                    averageScore: row.averageScore,
                    failureRate: this.round(100 - row.passRate),
                    signals,
                    priorityScore: this.round(
                        (100 - row.averageScore) * 0.5 +
                            (100 - row.passRate) * 0.5,
                    ),
                });
            });

        challengingQuestions.forEach(question => {
            areas.push({
                areaType: 'question',
                entityId: question.questionId,
                title: question.questionText.slice(0, 120),
                averageScore: this.round(100 - question.incorrectRate),
                failureRate: question.incorrectRate,
                signals: [
                    'Common incorrect answers',
                    `Test: ${question.testTitle}`,
                ],
                priorityScore: question.incorrectRate,
            });
        });

        const limit = this.resolveLimit(filters.limit ?? OVERVIEW_LIMIT);
        return areas
            .sort((a, b) => b.priorityScore - a.priorityScore)
            .slice(0, limit);
    }

    /** Training effectiveness over time (daily/weekly buckets by timeframe). */
    async getEffectivenessTrends(
        scope: OrgBranchScope,
        filters: AdminReportFiltersDto = {},
    ): Promise<AdminEffectivenessTrendPointDto[]> {
        const orgId = this.requireOrg(scope);
        const window = this.resolveWindow(filters);
        // MySQL date bucketing (not Postgres TO_CHAR / DATE_TRUNC)
        const groupExpr =
            window.label === 'week'
                ? 'DATE(result.calculatedAt)'
                : 'YEARWEEK(result.calculatedAt, 1)';

        const rows = await (
            await this.buildScopedResultsQuery(orgId, filters.branchId)
        )
            .andWhere('result.calculatedAt >= :start', { start: window.start })
            .andWhere('result.calculatedAt < :end', { end: window.end })
            .select(groupExpr, 'period')
            .addSelect('AVG(result.percentage)', 'averageScore')
            .addSelect('COUNT(result.resultId)', 'resultsCount')
            .addSelect(
                'SUM(CASE WHEN result.passed = true THEN 1 ELSE 0 END)',
                'passedCount',
            )
            .addSelect('COUNT(DISTINCT result.userId)', 'activeLearners')
            .groupBy(groupExpr)
            .orderBy(groupExpr, 'ASC')
            .getRawMany<{
                period: string;
                averageScore: string;
                resultsCount: string;
                passedCount: string;
                activeLearners: string;
            }>();

        return rows.map(row => {
            const resultsCount = Number(row.resultsCount) || 0;
            const passedCount = Number(row.passedCount) || 0;
            return {
                period: row.period,
                averageScore: this.round(Number(row.averageScore) || 0),
                passRate:
                    resultsCount > 0
                        ? this.round((passedCount / resultsCount) * 100)
                        : 0,
                resultsCount,
                activeLearners: Number(row.activeLearners) || 0,
            };
        });
    }

    // ─── Leaderboard helpers ───────────────────────────────────────────

    /** Every active learner in scope — the base for full org rankings. */
    private async getLearnerRoster(
        orgId: string,
        branchId?: string,
    ): Promise<RosterLearner[]> {
        const query = this.userRepository
            .createQueryBuilder('user')
            .leftJoin('user.orgId', 'org')
            .leftJoin('user.branchId', 'branch')
            .where('org.id = :orgId', { orgId })
            .andWhere('user.role IN (:...learnerRoles)', {
                learnerRoles: REPORT_LEARNER_ROLES,
            })
            .andWhere('user.status = :activeStatus', {
                activeStatus: UserStatus.ACTIVE,
            })
            .select('user.id', 'userId')
            .addSelect('user.firstName', 'firstName')
            .addSelect('user.lastName', 'lastName')
            .addSelect('branch.id', 'branchId')
            .addSelect('branch.name', 'branchName')
            // Alias is the short branch code shown in narrow export columns.
            .addSelect('branch.alias', 'branchAlias')
            .orderBy('user.lastName', 'ASC')
            .addOrderBy('user.firstName', 'ASC')
            .limit(MAX_RANKING_ROWS);

        if (branchId) {
            query.andWhere('branch.id = :branchId', { branchId });
        }

        await this.reportAudienceService.omitFromQuery(query, 'user.id', orgId);

        const rows = await query.getRawMany<{
            userId: string;
            firstName: string;
            lastName: string;
            branchId: string | null;
            branchName: string | null;
            branchAlias: string | null;
        }>();

        return rows.map(row => ({
            userId: row.userId,
            firstName: row.firstName,
            lastName: row.lastName,
            branchId: row.branchId ?? null,
            branchName: row.branchName ?? null,
            branchAlias: row.branchAlias ?? null,
        }));
    }

    /**
     * Active tests whose availability overlapped the selected month.
     * Scheduled exams must overlap [monthStart, monthEnd); unscheduled tests
     * are included if they already existed by month-end.
     *
     * Month overlap is not enough for the “not completed” metric: the caller
     * still drops tests whose exam window has not fully passed (see
     * `hasExamWindowFullyPassed`).
     */
    private async getTestsAvailableInMonth(
        orgId: string,
        branchId: string | undefined,
        monthStart: Date,
        monthEnd: Date,
    ): Promise<RelevantReportTest[]> {
        const query = this.testRepository
            .createQueryBuilder('test')
            .leftJoin('test.orgId', 'org')
            .leftJoin('test.course', 'course')
            .leftJoin('test.branchId', 'testBranch')
            .leftJoin('course.branchId', 'courseBranch')
            .where('org.id = :orgId', { orgId })
            .andWhere('test.isActive = :isActive', { isActive: true })
            .andWhere('test.isPersonalPractice = :isPersonalPractice', {
                isPersonalPractice: false,
            })
            .andWhere('test.createdAt < :monthEnd', { monthEnd })
            .andWhere(
                '(test.examStartDate IS NULL OR test.examStartDate < :monthEnd)',
                { monthEnd },
            )
            .andWhere(
                '(test.examEndDate IS NULL OR test.examEndDate >= :monthStart)',
                { monthStart },
            )
            .select('test.testId', 'testId')
            .addSelect('test.title', 'testTitle')
            .addSelect('course.title', 'courseTitle')
            .addSelect('testBranch.id', 'testBranchId')
            .addSelect('courseBranch.id', 'courseBranchId')
            .addSelect('test.examStartDate', 'examStartDate')
            .addSelect('test.examEndDate', 'examEndDate')
            .orderBy('test.title', 'ASC');

        if (branchId) {
            query.andWhere(
                '(testBranch.id = :branchId OR (testBranch.id IS NULL AND (courseBranch.id = :branchId OR courseBranch.id IS NULL)))',
                { branchId },
            );
        }

        const rows = await query.getRawMany<{
            testId: number | string;
            testTitle: string;
            courseTitle: string | null;
            testBranchId: string | null;
            courseBranchId: string | null;
            examStartDate: Date | null;
            examEndDate: Date | null;
        }>();

        return rows.map(row => ({
            testId: Number(row.testId),
            testTitle: row.testTitle,
            courseTitle: row.courseTitle ?? null,
            testBranchId: row.testBranchId ?? null,
            courseBranchId: row.courseBranchId ?? null,
            examStartDate: row.examStartDate ?? null,
            examEndDate: row.examEndDate ?? null,
        }));
    }

    /**
     * Best outcome per user+test using non-voided attempts started before month-end.
     * Submitted wins over incomplete; cancelled-only counts as none.
     */
    private async getAttemptOutcomesByUserAndTest(
        testIds: number[],
        monthEnd: Date,
    ): Promise<Map<string, AttemptOutcome>> {
        if (testIds.length === 0) {
            return new Map();
        }

        const rows = await this.testAttemptRepository
            .createQueryBuilder('attempt')
            .where('attempt.testId IN (:...testIds)', { testIds })
            .andWhere('attempt.voidedByResetId IS NULL')
            .andWhere('attempt.startTime < :monthEnd', { monthEnd })
            .andWhere('attempt.status != :cancelledStatus', {
                cancelledStatus: AttemptStatus.CANCELLED,
            })
            .select('attempt.userId', 'userId')
            .addSelect('attempt.testId', 'testId')
            .addSelect('attempt.status', 'status')
            .getRawMany<{
                userId: string;
                testId: number | string;
                status: AttemptStatus;
            }>();

        const outcomes = new Map<string, AttemptOutcome>();
        for (const row of rows) {
            const key = `${row.userId}:${Number(row.testId)}`;
            const current = outcomes.get(key) ?? 'none';
            if (row.status === AttemptStatus.SUBMITTED) {
                outcomes.set(key, 'submitted');
                continue;
            }
            if (
                current !== 'submitted' &&
                (row.status === AttemptStatus.IN_PROGRESS ||
                    row.status === AttemptStatus.EXPIRED)
            ) {
                outcomes.set(key, 'incomplete');
            }
        }

        return outcomes;
    }

    /**
     * True when learners already had a full chance to sit the exam.
     *
     * Uses the shared UTC calendar-day window helpers:
     * - Pending (`examStartDate` still in the future) → exclude.
     * - Open (today is on or before the inclusive `examEndDate` day) → exclude.
     * - Closed (`examEndDate` is before the start of today) → include.
     *
     * Unscheduled tests (no `examEndDate`) never close, so they are excluded.
     */
    private hasExamWindowFullyPassed(
        test: RelevantReportTest,
        reference: Date,
    ): boolean {
        if (isExamWindowPending(test, reference)) {
            return false;
        }

        return isExamWindowClosed(test, reference);
    }

    /** Branch-scoped tests only apply to learners in that branch. */
    private isTestExpectedForLearner(
        test: RelevantReportTest,
        learnerBranchId: string | null,
    ): boolean {
        const requiredBranch = test.testBranchId ?? test.courseBranchId;
        if (!requiredBranch) {
            return true;
        }
        return learnerBranchId === requiredBranch;
    }

    private mapTestsNotCompletedUser(
        learner: {
            userId: string;
            firstName: string;
            lastName: string;
            branchName: string | null;
            branchAlias: string | null;
        },
        tests: readonly RelevantReportTest[],
    ): AdminTestsNotCompletedUserDto {
        return {
            userId: learner.userId,
            firstName: learner.firstName,
            lastName: learner.lastName,
            branchName: learner.branchName,
            branchAlias: learner.branchAlias,
            missedTestCount: tests.length,
            missedTests: tests.map(test => ({
                testId: test.testId,
                testTitle: test.testTitle,
                courseTitle: test.courseTitle,
                examStartDate: test.examStartDate,
                examEndDate: test.examEndDate,
            })),
        };
    }

    private formatMonthLabel(yearMonth: string): string {
        const [year, month] = yearMonth.split('-').map(Number);
        return new Date(Date.UTC(year, month - 1, 1)).toLocaleString('en-GB', {
            month: 'long',
            year: 'numeric',
            timeZone: 'UTC',
        });
    }

    /** Highest single test scores in the window, one entry per learner. */
    private async getTopScorers(
        orgId: string,
        branchId: string | undefined,
        start: Date,
        end: Date,
        limit: number,
    ): Promise<AdminTopScorerDto[]> {
        // Over-fetch so de-duplicating repeat high scorers still fills the list.
        const rows = await (
            await this.buildScopedResultsQuery(orgId, branchId)
        )
            .innerJoin('result.user', 'user')
            .leftJoin('result.course', 'course')
            .leftJoin('user.branchId', 'userBranch')
            .andWhere('result.calculatedAt >= :start', { start })
            .andWhere('result.calculatedAt < :end', { end })
            .andWhere('user.role IN (:...learnerRoles)', {
                learnerRoles: REPORT_LEARNER_ROLES,
            })
            .select('user.id', 'userId')
            .addSelect('user.firstName', 'firstName')
            .addSelect('user.lastName', 'lastName')
            .addSelect('userBranch.name', 'branchName')
            .addSelect('userBranch.alias', 'branchAlias')
            .addSelect('test.testId', 'testId')
            .addSelect('test.title', 'testTitle')
            .addSelect('course.title', 'courseTitle')
            .addSelect('result.percentage', 'scorePercentage')
            .addSelect('result.calculatedAt', 'achievedAt')
            .orderBy('result.percentage', 'DESC')
            .addOrderBy('result.calculatedAt', 'DESC')
            .limit(limit * 5)
            .getRawMany<{
                userId: string;
                firstName: string;
                lastName: string;
                branchName: string | null;
                branchAlias: string | null;
                testId: string;
                testTitle: string;
                courseTitle: string | null;
                scorePercentage: string;
                achievedAt: Date | string;
            }>();

        const bestPerUser = new Map<string, AdminTopScorerDto>();
        rows.forEach(row => {
            if (bestPerUser.has(row.userId)) {
                return;
            }
            bestPerUser.set(row.userId, {
                userId: row.userId,
                firstName: row.firstName,
                lastName: row.lastName,
                branchName: row.branchName ?? null,
                branchAlias: row.branchAlias ?? null,
                testId: Number(row.testId),
                testTitle: row.testTitle,
                courseTitle: row.courseTitle ?? null,
                scorePercentage: this.round(Number(row.scorePercentage) || 0),
                achievedAt: new Date(row.achievedAt),
            });
        });

        return Array.from(bestPerUser.values()).slice(0, limit);
    }

    /**
     * Assigns competition ranks (ties share a rank) across the org and again
     * within each branch. Learners with no activity still appear, ranked last
     * with a zero ranking score.
     */
    private buildRankings(
        roster: readonly RosterLearner[],
        statsByUser: Map<string, LearnerRankingStats>,
    ): AdminRankingEntryDto[] {
        const entries: AdminRankingEntryDto[] = roster.map(learner => {
            const stats = statsByUser.get(learner.userId);
            return {
                userId: learner.userId,
                firstName: learner.firstName,
                lastName: learner.lastName,
                branchId: learner.branchId,
                branchName: learner.branchName,
                branchAlias: learner.branchAlias,
                rank: 0,
                branchRank: 0,
                totalPoints: stats?.totalPoints ?? 0,
                testsCompleted: stats?.testsCompleted ?? 0,
                testsPassed: stats?.testsPassed ?? 0,
                totalEligibleTests: stats?.totalEligibleTests ?? 0,
                participationRate: stats?.participationRate ?? 0,
                rankingScore: stats?.rankingScore ?? 0,
            };
        });

        const sorted = entries.sort((a, b) => this.compareRankable(a, b));
        this.assignRanks(sorted, 'rank');

        const byBranch = new Map<string, AdminRankingEntryDto[]>();
        sorted.forEach(entry => {
            const key = entry.branchId ?? 'unassigned';
            const bucket = byBranch.get(key) ?? [];
            bucket.push(entry);
            byBranch.set(key, bucket);
        });
        byBranch.forEach(bucket => {
            this.assignRanks(bucket, 'branchRank');
        });

        return sorted;
    }

    /** Groups ranked learners by branch and keeps each branch's top three. */
    private buildBranchTopPerformers(
        rankings: readonly AdminRankingEntryDto[],
    ): AdminBranchTopPerformersDto[] {
        const byBranch = new Map<string, AdminBranchTopPerformersDto>();

        rankings.forEach(entry => {
            if (!entry.branchId) {
                return;
            }
            const existing = byBranch.get(entry.branchId) ?? {
                branchId: entry.branchId,
                branchName: entry.branchName ?? 'Unnamed branch',
                branchAlias: entry.branchAlias,
                topPerformers: [],
            };
            if (existing.topPerformers.length < BRANCH_TOP_PERFORMER_COUNT) {
                existing.topPerformers.push(entry);
            }
            byBranch.set(entry.branchId, existing);
        });

        return Array.from(byBranch.values())
            .filter(branch => branch.topPerformers.length > 0)
            .sort((a, b) => a.branchName.localeCompare(b.branchName));
    }

    /** Totals across learners who completed at least one eligible test. */
    private summariseTestCompletion(
        statsByUser: Map<string, LearnerRankingStats>,
    ): AdminTestCompletionSummaryDto {
        let totalTestsCompleted = 0;
        let totalTestsPassed = 0;
        let participatingLearners = 0;
        statsByUser.forEach(stats => {
            if (stats.testsCompleted === 0) {
                return;
            }
            participatingLearners += 1;
            totalTestsCompleted += stats.testsCompleted;
            totalTestsPassed += stats.testsPassed;
        });

        return {
            totalTestsCompleted,
            totalTestsPassed,
            participatingLearners,
            averageTestsPerLearner:
                participatingLearners > 0
                    ? this.round(totalTestsCompleted / participatingLearners)
                    : 0,
        };
    }

    /**
     * Ranking score first so participation counts, then engagement, then
     * points. Points alone used to decide the order, which let a learner who
     * sat one easy test outrank someone who completed the whole programme.
     */
    private compareRankable(
        a: AdminRankingEntryDto,
        b: AdminRankingEntryDto,
    ): number {
        return (
            b.rankingScore - a.rankingScore ||
            b.testsCompleted - a.testsCompleted ||
            b.testsPassed - a.testsPassed ||
            b.totalPoints - a.totalPoints ||
            `${a.lastName} ${a.firstName}`.localeCompare(
                `${b.lastName} ${b.firstName}`,
            )
        );
    }

    /** Competition ranking: equal standings share a rank, the next one skips. */
    private assignRanks(
        sorted: AdminRankingEntryDto[],
        field: 'rank' | 'branchRank',
    ): void {
        let currentRank = 0;
        let previousKey: string | null = null;

        sorted.forEach((entry, index) => {
            const key = this.rankKey(entry);
            if (key !== previousKey) {
                currentRank = index + 1;
                previousKey = key;
            }
            entry[field] = currentRank;
        });
    }

    private rankKey(entry: AdminRankingEntryDto): string {
        return `${entry.rankingScore}|${entry.testsCompleted}|${entry.testsPassed}|${entry.totalPoints}`;
    }

    // ─── Private helpers ───────────────────────────────────────────────

    private async getTestRankings(
        scope: OrgBranchScope,
        filters: AdminReportFiltersDto,
    ): Promise<AdminTestPassFailDto[]> {
        const orgId = this.requireOrg(scope);
        const window = this.resolveWindow(filters);

        const rows = await (
            await this.buildScopedResultsQuery(orgId, filters.branchId)
        )
            .leftJoin('result.course', 'course')
            .andWhere('result.calculatedAt >= :start', { start: window.start })
            .andWhere('result.calculatedAt < :end', { end: window.end })
            .select('test.testId', 'testId')
            .addSelect('test.title', 'testTitle')
            .addSelect('course.courseId', 'courseId')
            .addSelect('course.title', 'courseTitle')
            .addSelect('COUNT(result.resultId)', 'totalAttempts')
            .addSelect(
                'SUM(CASE WHEN result.passed = true THEN 1 ELSE 0 END)',
                'passedCount',
            )
            .addSelect(
                'SUM(CASE WHEN result.passed = false THEN 1 ELSE 0 END)',
                'failedCount',
            )
            .addSelect('AVG(result.percentage)', 'averageScore')
            .groupBy('test.testId')
            .addGroupBy('test.title')
            .addGroupBy('course.courseId')
            .addGroupBy('course.title')
            .having('COUNT(result.resultId) > 0')
            .getRawMany<{
                testId: string;
                testTitle: string;
                courseId: string | null;
                courseTitle: string | null;
                totalAttempts: string;
                passedCount: string;
                failedCount: string;
                averageScore: string;
            }>();

        return rows.map(row => {
            const totalAttempts = Number(row.totalAttempts) || 0;
            const passedCount = Number(row.passedCount) || 0;
            const failedCount = Number(row.failedCount) || 0;
            return {
                testId: Number(row.testId),
                testTitle: row.testTitle,
                courseId: row.courseId ? Number(row.courseId) : null,
                courseTitle: row.courseTitle ?? null,
                totalAttempts,
                passedCount,
                failedCount,
                passRate:
                    totalAttempts > 0
                        ? this.round((passedCount / totalAttempts) * 100)
                        : 0,
                averageScore: this.round(Number(row.averageScore) || 0),
            };
        });
    }

    private async computeImprovements(
        scope: OrgBranchScope,
        filters: AdminReportFiltersDto,
    ): Promise<AdminKnowledgeImprovementDto[]> {
        const orgId = this.requireOrg(scope);
        const window = this.resolveWindow(filters);

        const currentRows = await this.averageByUser(
            orgId,
            filters.branchId,
            window.start,
            window.end,
        );
        const previousRows = await this.averageByUser(
            orgId,
            filters.branchId,
            window.previousStart,
            window.previousEnd,
        );

        const previousMap = new Map(
            previousRows.map(row => [row.userId, row]),
        );

        return currentRows.map(current => {
            const previous = previousMap.get(current.userId);
            const previousAverage = previous?.averageScore ?? current.averageScore;
            return {
                userId: current.userId,
                firstName: current.firstName,
                lastName: current.lastName,
                branchName: current.branchName,
                branchAlias: current.branchAlias,
                previousAverage: this.round(previousAverage),
                currentAverage: this.round(current.averageScore),
                improvementDelta: this.round(
                    current.averageScore - previousAverage,
                ),
                currentResultsCount: current.resultsCount,
                previousResultsCount: previous?.resultsCount ?? 0,
            };
        });
    }

    /** Distinct learners who submitted results in the reporting window. */
    private async listActiveLearnerNames(
        orgId: string,
        branchId: string | undefined,
        window: DateWindow,
    ): Promise<string[]> {
        const rows = await (
            await this.buildScopedResultsQuery(orgId, branchId)
        )
            .innerJoin('result.user', 'user')
            .andWhere('result.calculatedAt >= :start', { start: window.start })
            .andWhere('result.calculatedAt < :end', { end: window.end })
            .select('user.firstName', 'firstName')
            .addSelect('user.lastName', 'lastName')
            .groupBy('user.id')
            .addGroupBy('user.firstName')
            .addGroupBy('user.lastName')
            .orderBy('user.lastName', 'ASC')
            .addOrderBy('user.firstName', 'ASC')
            .getRawMany<{ firstName: string; lastName: string }>();

        return rows
            .map(row => `${row.firstName ?? ''} ${row.lastName ?? ''}`.trim())
            .filter(name => name.length > 0);
    }

    private async averageByUser(
        orgId: string,
        branchId: string | undefined,
        start: Date,
        end: Date,
    ): Promise<
        Array<{
            userId: string;
            firstName: string;
            lastName: string;
            branchName: string | null;
            branchAlias: string | null;
            averageScore: number;
            resultsCount: number;
        }>
    > {
        const rows = await (
            await this.buildScopedResultsQuery(orgId, branchId)
        )
            .innerJoin('result.user', 'user')
            .leftJoin('user.branchId', 'userBranch')
            .andWhere('result.calculatedAt >= :start', { start })
            .andWhere('result.calculatedAt < :end', { end })
            .andWhere('user.role IN (:...learnerRoles)', {
                learnerRoles: REPORT_LEARNER_ROLES,
            })
            .select('user.id', 'userId')
            .addSelect('user.firstName', 'firstName')
            .addSelect('user.lastName', 'lastName')
            .addSelect('MAX(userBranch.name)', 'branchName')
            .addSelect('MAX(userBranch.alias)', 'branchAlias')
            .addSelect('AVG(result.percentage)', 'averageScore')
            .addSelect('COUNT(result.resultId)', 'resultsCount')
            .groupBy('user.id')
            .addGroupBy('user.firstName')
            .addGroupBy('user.lastName')
            .getRawMany<{
                userId: string;
                firstName: string;
                lastName: string;
                branchName: string | null;
                branchAlias: string | null;
                averageScore: string;
                resultsCount: string;
            }>();

        return rows.map(row => ({
            userId: row.userId,
            firstName: row.firstName,
            lastName: row.lastName,
            branchName: row.branchName ?? null,
            branchAlias: row.branchAlias ?? null,
            averageScore: Number(row.averageScore) || 0,
            resultsCount: Number(row.resultsCount) || 0,
        }));
    }

    /**
     * Graded, non-voided results in the window for active learners.
     * Joins attempt number, test title, course, and the learner's branch.
     */
    private async fetchBreakdownResultRows(
        orgId: string,
        branchId: string | undefined,
        window: DateWindow,
    ): Promise<BreakdownResultRow[]> {
        const query = (
            await this.buildScopedResultsQuery(orgId, branchId)
        ).innerJoin('result.user', 'user')
            .leftJoin('user.branchId', 'userBranch')
            .leftJoin('result.course', 'course')
            .leftJoin('result.attempt', 'attempt')
            .andWhere('result.voidedByResetId IS NULL')
            .andWhere('result.calculatedAt >= :start', { start: window.start })
            .andWhere('result.calculatedAt < :end', { end: window.end })
            .andWhere('user.role IN (:...learnerRoles)', {
                learnerRoles: REPORT_LEARNER_ROLES,
            })
            .select('result.resultId', 'resultId')
            .addSelect('result.attemptId', 'attemptId')
            .addSelect('attempt.attemptNumber', 'attemptNumber')
            .addSelect('user.id', 'userId')
            .addSelect('user.firstName', 'firstName')
            .addSelect('user.lastName', 'lastName')
            .addSelect('userBranch.name', 'branchName')
            .addSelect('userBranch.alias', 'branchAlias')
            .addSelect('result.testId', 'testId')
            .addSelect('test.title', 'testTitle')
            .addSelect('course.title', 'courseTitle')
            .addSelect('result.score', 'score')
            .addSelect('result.maxScore', 'maxScore')
            .addSelect('result.percentage', 'percentage')
            .addSelect('result.passed', 'passed')
            .addSelect('result.calculatedAt', 'submittedAt')
            .orderBy('user.lastName', 'ASC')
            .addOrderBy('user.firstName', 'ASC')
            .addOrderBy('test.title', 'ASC')
            .addOrderBy('result.calculatedAt', 'ASC');

        const rows = await query.getRawMany<{
            resultId: number | string;
            attemptId: number | string;
            attemptNumber: number | string | null;
            userId: string;
            firstName: string;
            lastName: string;
            branchName: string | null;
            branchAlias: string | null;
            testId: number | string;
            testTitle: string | null;
            courseTitle: string | null;
            score: string;
            maxScore: string;
            percentage: string;
            passed: number | boolean | string;
            submittedAt: Date | string;
        }>();

        return rows.map(row => ({
            resultId: Number(row.resultId),
            attemptId: Number(row.attemptId),
            attemptNumber: Number(row.attemptNumber) || 0,
            userId: row.userId,
            firstName: row.firstName,
            lastName: row.lastName,
            branchName: row.branchName ?? null,
            branchAlias: row.branchAlias ?? null,
            testId: Number(row.testId),
            testTitle: row.testTitle ?? 'Untitled test',
            courseTitle: row.courseTitle ?? null,
            score: Number(row.score) || 0,
            maxScore: Number(row.maxScore) || 0,
            percentage: Number(row.percentage) || 0,
            passed: row.passed === true || row.passed === 1 || row.passed === '1',
            submittedAt:
                row.submittedAt instanceof Date
                    ? row.submittedAt
                    : new Date(row.submittedAt),
        }));
    }

    /**
     * Non-voided, non-cancelled attempts that started or were submitted in the
     * window. Incomplete rows (`in_progress` / `expired`) distinguish started
     * tests from graded results.
     */
    private async fetchBreakdownAttemptRows(
        orgId: string,
        branchId: string | undefined,
        window: DateWindow,
    ): Promise<BreakdownAttemptRow[]> {
        const query = this.testAttemptRepository
            .createQueryBuilder('attempt')
            .leftJoin('attempt.orgId', 'org')
            .innerJoin('attempt.user', 'user')
            .leftJoin('user.branchId', 'userBranch')
            .leftJoin('attempt.test', 'test')
            .leftJoin('test.course', 'course')
            .where('org.id = :orgId', { orgId })
            .andWhere('attempt.voidedByResetId IS NULL')
            .andWhere('attempt.status != :cancelledStatus', {
                cancelledStatus: AttemptStatus.CANCELLED,
            })
            .andWhere(
                '((attempt.startTime >= :start AND attempt.startTime < :end) OR (attempt.submitTime IS NOT NULL AND attempt.submitTime >= :start AND attempt.submitTime < :end))',
                { start: window.start, end: window.end },
            )
            .andWhere('user.role IN (:...learnerRoles)', {
                learnerRoles: REPORT_LEARNER_ROLES,
            })
            .select('attempt.attemptId', 'attemptId')
            .addSelect('attempt.attemptNumber', 'attemptNumber')
            .addSelect('user.id', 'userId')
            .addSelect('user.firstName', 'firstName')
            .addSelect('user.lastName', 'lastName')
            .addSelect('userBranch.name', 'branchName')
            .addSelect('userBranch.alias', 'branchAlias')
            .addSelect('attempt.testId', 'testId')
            .addSelect('test.title', 'testTitle')
            .addSelect('course.title', 'courseTitle')
            .addSelect('attempt.status', 'status')
            .addSelect('attempt.startTime', 'startTime')
            .addSelect('attempt.submitTime', 'submitTime')
            .addSelect('attempt.progressPercentage', 'progressPercentage');

        if (branchId) {
            query
                .leftJoin('attempt.branchId', 'filterBranch')
                .andWhere('filterBranch.id = :branchId', { branchId });
        }

        await this.reportAudienceService.omitFromQuery(query, 'user.id', orgId);

        const rows = await query.getRawMany<{
            attemptId: number | string;
            attemptNumber: number | string;
            userId: string;
            firstName: string;
            lastName: string;
            branchName: string | null;
            branchAlias: string | null;
            testId: number | string;
            testTitle: string | null;
            courseTitle: string | null;
            status: AttemptStatus;
            startTime: Date | string;
            submitTime: Date | string | null;
            progressPercentage: string;
        }>();

        return rows.map(row => ({
            attemptId: Number(row.attemptId),
            attemptNumber: Number(row.attemptNumber) || 0,
            userId: row.userId,
            firstName: row.firstName,
            lastName: row.lastName,
            branchName: row.branchName ?? null,
            branchAlias: row.branchAlias ?? null,
            testId: Number(row.testId),
            testTitle: row.testTitle ?? 'Untitled test',
            courseTitle: row.courseTitle ?? null,
            status: row.status,
            startTime:
                row.startTime instanceof Date
                    ? row.startTime
                    : new Date(row.startTime),
            submitTime: row.submitTime
                ? row.submitTime instanceof Date
                    ? row.submitTime
                    : new Date(row.submitTime)
                : null,
            progressPercentage: Number(row.progressPercentage) || 0,
        }));
    }

    /**
     * Groups result and attempt rows by learner, then by test, and computes
     * summary metrics. Empty learners never appear in the output.
     */
    private assembleAttemptsResultsBreakdown(
        resultRows: readonly BreakdownResultRow[],
        attemptRows: readonly BreakdownAttemptRow[],
    ): AdminLearnerAttemptsBreakdownDto[] {
        const learners = new Map<string, BreakdownLearnerBucket>();

        const ensureLearner = (
            userId: string,
            firstName: string,
            lastName: string,
            branchName: string | null,
            branchAlias: string | null,
        ): BreakdownLearnerBucket => {
            const existing = learners.get(userId);
            if (existing) {
                return existing;
            }
            const created: BreakdownLearnerBucket = {
                profile: {
                    userId,
                    firstName,
                    lastName,
                    branchName,
                    branchAlias,
                },
                tests: new Map<number, BreakdownTestBucket>(),
            };
            learners.set(userId, created);
            return created;
        };

        const ensureTest = (
            learner: BreakdownLearnerBucket,
            testId: number,
            testTitle: string,
            courseTitle: string | null,
        ): BreakdownTestBucket => {
            const existing = learner.tests.get(testId);
            if (existing) {
                return existing;
            }
            const created: BreakdownTestBucket = {
                testId,
                testTitle,
                courseTitle,
                results: [],
                incompleteAttempts: [],
                attemptIds: new Set<number>(),
            };
            learner.tests.set(testId, created);
            return created;
        };

        for (const row of resultRows) {
            const learner = ensureLearner(
                row.userId,
                row.firstName,
                row.lastName,
                row.branchName,
                row.branchAlias,
            );
            const test = ensureTest(
                learner,
                row.testId,
                row.testTitle,
                row.courseTitle,
            );
            test.attemptIds.add(row.attemptId);
            test.results.push({
                resultId: row.resultId,
                attemptId: row.attemptId,
                attemptNumber: row.attemptNumber,
                score: this.round(row.score),
                maxScore: this.round(row.maxScore),
                percentage: this.round(row.percentage),
                passed: row.passed,
                submittedAt: row.submittedAt,
            });
        }

        const resultAttemptIds = new Set(
            resultRows.map(row => row.attemptId),
        );

        for (const row of attemptRows) {
            const learner = ensureLearner(
                row.userId,
                row.firstName,
                row.lastName,
                row.branchName,
                row.branchAlias,
            );
            const test = ensureTest(
                learner,
                row.testId,
                row.testTitle,
                row.courseTitle,
            );
            test.attemptIds.add(row.attemptId);
            if (resultAttemptIds.has(row.attemptId)) {
                continue;
            }
            if (
                row.status !== AttemptStatus.IN_PROGRESS &&
                row.status !== AttemptStatus.EXPIRED
            ) {
                continue;
            }
            test.incompleteAttempts.push({
                attemptId: row.attemptId,
                attemptNumber: row.attemptNumber,
                status:
                    row.status === AttemptStatus.EXPIRED
                        ? 'expired'
                        : 'in_progress',
                startTime: row.startTime,
                submitTime: row.submitTime,
                progressPercentage: this.round(row.progressPercentage),
            });
        }

        const mapped = Array.from(learners.values())
            .map(learner => this.mapLearnerBreakdown(learner))
            .filter(
                learner =>
                    learner.totalAttempts > 0 || learner.totalResults > 0,
            )
            .sort((a, b) => {
                const last = a.lastName.localeCompare(b.lastName);
                if (last !== 0) {
                    return last;
                }
                return a.firstName.localeCompare(b.firstName);
            });

        return mapped.slice(0, MAX_BREAKDOWN_LEARNERS);
    }

    private mapLearnerBreakdown(
        learner: BreakdownLearnerBucket,
    ): AdminLearnerAttemptsBreakdownDto {
        const tests = Array.from(learner.tests.values())
            .map(test => this.mapTestBreakdown(test))
            .sort((a, b) => a.testTitle.localeCompare(b.testTitle));

        const totalResults = tests.reduce(
            (sum, test) => sum + test.totalResults,
            0,
        );
        const passedCount = tests.reduce(
            (sum, test) => sum + test.passedCount,
            0,
        );
        const failedCount = tests.reduce(
            (sum, test) => sum + test.failedCount,
            0,
        );
        const totalAttempts = tests.reduce(
            (sum, test) => sum + test.totalAttempts,
            0,
        );
        const scoreSum = tests.reduce(
            (sum, test) =>
                sum + test.averageScore * test.totalResults,
            0,
        );

        return {
            userId: learner.profile.userId,
            firstName: learner.profile.firstName,
            lastName: learner.profile.lastName,
            branchName: learner.profile.branchName,
            branchAlias: learner.profile.branchAlias,
            testsParticipated: tests.length,
            totalAttempts,
            totalResults,
            passedCount,
            failedCount,
            overallPassRate:
                totalResults > 0
                    ? this.round((passedCount / totalResults) * 100)
                    : 0,
            overallAverageScore:
                totalResults > 0 ? this.round(scoreSum / totalResults) : 0,
            tests,
        };
    }

    private mapTestBreakdown(
        test: BreakdownTestBucket,
    ): AdminLearnerTestBreakdownDto {
        const results = [...test.results].sort((a, b) => {
            return (
                this.toTimestamp(a.submittedAt) - this.toTimestamp(b.submittedAt)
            );
        });
        const incompleteAttempts = [...test.incompleteAttempts].sort(
            (a, b) => this.toTimestamp(a.startTime) - this.toTimestamp(b.startTime),
        );
        const passedCount = results.filter(result => result.passed).length;
        const failedCount = results.length - passedCount;
        const percentages = results.map(result => result.percentage);
        const firstScore = percentages[0] ?? null;
        const lastScore = percentages[percentages.length - 1] ?? null;
        const scoreDelta =
            firstScore !== null && lastScore !== null
                ? this.round(lastScore - firstScore)
                : null;
        const firstPassIndex = results.findIndex(result => result.passed);
        const timestamps = [
            ...results.map(result => this.toTimestamp(result.submittedAt)),
            ...incompleteAttempts.map(attempt =>
                this.toTimestamp(attempt.startTime),
            ),
        ];
        const hoursBetweenFirstAndLast =
            timestamps.length >= 2
                ? this.round(
                      (Math.max(...timestamps) - Math.min(...timestamps)) /
                          MS_PER_HOUR,
                  )
                : null;

        return {
            testId: test.testId,
            testTitle: test.testTitle,
            courseTitle: test.courseTitle,
            totalAttempts: test.attemptIds.size,
            totalResults: results.length,
            passedCount,
            failedCount,
            averageScore:
                results.length > 0
                    ? this.round(
                          percentages.reduce((sum, value) => sum + value, 0) /
                              results.length,
                      )
                    : 0,
            bestScore:
                percentages.length > 0 ? this.round(Math.max(...percentages)) : null,
            worstScore:
                percentages.length > 0 ? this.round(Math.min(...percentages)) : null,
            firstScore,
            lastScore,
            scoreDelta,
            attemptsToPass: firstPassIndex >= 0 ? firstPassIndex + 1 : null,
            improvementTrend: this.resolveImprovementTrend(scoreDelta, results.length),
            hoursBetweenFirstAndLast,
            results,
            incompleteAttempts,
        };
    }

    private resolveImprovementTrend(
        scoreDelta: number | null,
        resultsCount: number,
    ): AdminImprovementTrend {
        if (resultsCount < 2 || scoreDelta === null) {
            return 'insufficient_data';
        }
        if (scoreDelta >= TREND_DELTA_THRESHOLD) {
            return 'improving';
        }
        if (scoreDelta <= -TREND_DELTA_THRESHOLD) {
            return 'declining';
        }
        return 'stable';
    }

    private toTimestamp(value: Date | string): number {
        const date = value instanceof Date ? value : new Date(value);
        return date.getTime();
    }

    private async buildScopedResultsQuery(
        orgId: string,
        branchId?: string,
    ): Promise<SelectQueryBuilder<Result>> {
        const query = this.resultRepository
            .createQueryBuilder('result')
            .leftJoin('result.orgId', 'org')
            .leftJoin('result.test', 'test')
            .where('org.id = :orgId', { orgId })
            .andWhere(
                '(test.isPersonalPractice = false OR test.isPersonalPractice IS NULL)',
            );

        if (branchId) {
            query
                .leftJoin('result.branchId', 'filterBranch')
                .andWhere('filterBranch.id = :branchId', { branchId });
        }

        await this.reportAudienceService.omitFromQuery(
            query,
            'result.userId',
            orgId,
        );

        return query;
    }

    /**
     * `resultsCount` is the number of eligible tests completed (one per test),
     * and `passRate` is measured against those same tests rather than against
     * every retry row.
     */
    private mapPerformer({ learner, stats }: RankedLearner): AdminPerformerDto {
        return {
            userId: learner.userId,
            firstName: learner.firstName,
            lastName: learner.lastName,
            branchName: learner.branchName,
            branchAlias: learner.branchAlias,
            averageScore: stats.averageScore,
            passRate:
                stats.testsCompleted > 0
                    ? this.round(
                          (stats.testsPassed / stats.testsCompleted) * 100,
                      )
                    : 0,
            resultsCount: stats.testsCompleted,
            totalEligibleTests: stats.totalEligibleTests,
            participationRate: stats.participationRate,
            rankingScore: stats.rankingScore,
        };
    }

    private requireOrg(scope: OrgBranchScope): string {
        if (!scope.orgId) {
            throw new BadRequestException('Organization context required');
        }
        return scope.orgId;
    }

    private resolveLimit(limit?: number): number {
        return Math.min(Math.max(limit ?? DEFAULT_LIMIT, 1), 50);
    }

    private resolveWindow(filters: AdminReportFiltersDto): DateWindow {
        const label: AdminReportTimeframe = filters.timeframe ?? 'month';

        if (filters.startDate && filters.endDate) {
            const start = new Date(filters.startDate);
            const end = new Date(filters.endDate);
            if (Number.isNaN(start.getTime()) || Number.isNaN(end.getTime())) {
                throw new BadRequestException(
                    'startDate and endDate must be valid ISO dates',
                );
            }
            if (end <= start) {
                throw new BadRequestException(
                    'endDate must be after startDate',
                );
            }
            const durationMs = end.getTime() - start.getTime();
            return {
                start,
                end,
                previousStart: new Date(start.getTime() - durationMs),
                previousEnd: start,
                label,
            };
        }

        const end = new Date();
        const start = new Date(end);
        if (label === 'week') {
            start.setUTCDate(start.getUTCDate() - 7);
        } else {
            start.setUTCMonth(start.getUTCMonth() - 1);
        }

        const durationMs = end.getTime() - start.getTime();
        return {
            start,
            end,
            previousStart: new Date(start.getTime() - durationMs),
            previousEnd: start,
            label,
        };
    }

    private currentYearMonth(): string {
        const now = new Date();
        const month = String(now.getUTCMonth() + 1).padStart(2, '0');
        return `${now.getUTCFullYear()}-${month}`;
    }

    private getMonthDateStrings(yearMonth: string): {
        monthStartDate: string;
        monthEndDate: string;
    } {
        if (!/^\d{4}-\d{2}$/.test(yearMonth)) {
            throw new BadRequestException(
                'yearMonth must be in YYYY-MM format',
            );
        }
        const [year, month] = yearMonth.split('-').map(Number);
        if (month < 1 || month > 12) {
            throw new BadRequestException('yearMonth month must be 1-12');
        }
        const monthEnd = new Date(Date.UTC(year, month, 1));
        const pad = (value: number): string => String(value).padStart(2, '0');
        return {
            monthStartDate: `${year}-${pad(month)}-01`,
            monthEndDate: `${monthEnd.getUTCFullYear()}-${pad(
                monthEnd.getUTCMonth() + 1,
            )}-01`,
        };
    }

    private round(value: number): number {
        return Math.round(value * 10) / 10;
    }

    private minutesToHours(minutes: number): number {
        return this.round(minutes / MINUTES_PER_HOUR);
    }
}
