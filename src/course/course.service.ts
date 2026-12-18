import {
    Injectable,
    NotFoundException,
    ForbiddenException,
    Inject,
    Logger,
    BadRequestException,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository, In, SelectQueryBuilder } from 'typeorm';
import { EventEmitter2, OnEvent } from '@nestjs/event-emitter';
import { CACHE_MANAGER } from '@nestjs/cache-manager';
import { Cache } from 'cache-manager';
import { CreateCourseDto } from './dto/create-course.dto';
import { UpdateCourseDto } from './dto/update-course.dto';
import { CourseFilterDto } from './dto/course-filter.dto';
import {
    CourseListResponseDto,
    CourseDetailDto,
    CourseStatsDto,
    CourseDashboardOverviewDto,
    StandardOperationResponse,
} from './dto/course-response.dto';
import { Course, CourseStatus } from './entities/course.entity';
import { Organization } from '../org/entities/org.entity';
import { Branch } from '../branch/entities/branch.entity';
import { Test, TestType } from '../test/entities/test.entity';
import { TrainingProgress } from '../training_progress/entities/training_progress.entity';
import { TestAttempt } from '../test_attempts/entities/test_attempt.entity';
import { Result } from '../results/entities/result.entity';
import { isPassingPercentage } from '../results/constants/passing-score.constants';
import { UserService } from '../user/user.service';
import { OrgBranchScope } from '../auth/decorators/org-branch-scope.decorator';
import {
    applyBranchVisibilityToQuery,
} from '../auth/utils/branch-visibility.util';
import { CourseContentSavedEvent, CourseCreatedEvent } from '../common/events';
import { CONTENT_SAVED_EVENTS, CONTENT_TRANSLATED_EVENTS } from '../locale/translation/translation.constants';
import { hasTextChanged } from '../locale/translation/translation-text.util';
import { RetryService } from '../common/services/retry.service';
import { ContentLocalizationService } from '../locale/content-localization.service';
import { DEFAULT_LOCALE } from '../locale/locale.constants';
import { CourseMaterialsService } from '../course-materials/course-materials.service';
import {
    CourseMaterial,
    MaterialType,
    MaterialStatus,
} from '../course-materials/entities/course-material.entity';
import { CourseMaterialResponseDto } from '../course-materials/dto/course-material-response.dto';
import {
    ImageVariant,
} from '../media-manager/entities/media-manager.entity';
import { isLearnerRole } from '../user/entities/user.entity';
import { DIGITAL_SKILLS_COURSE_ID } from '../digital-skills/constants/digital-skills.constant';
import { DigitalSkillsPlanService } from '../digital-skills/services/digital-skills-plan.service';
import {
    CourseLearnerProgressPayloadDto,
    KnowledgeTestContributionDto,
    MandatoryExamCompletionItemDto,
} from './dto/course-learner-progress.dto';

@Injectable()
export class CourseService {
    private readonly logger = new Logger(CourseService.name);

    // Cache keys with comprehensive coverage and org/branch scope
    private readonly CACHE_KEYS = {
        COURSE_BY_ID: (id: number, orgId?: number, branchId?: number) =>
            `org:${orgId || 'global'}:branch:${
                branchId || 'global'
            }:course:${id}`,
        COURSES_BY_ORG: (orgId: number, filters: string, branchId?: number) =>
            `org:${orgId}:branch:${
                branchId || 'global'
            }:courses:org:${filters}`,
        COURSES_BY_BRANCH: (
            branchId: number,
            filters: string,
            orgId?: number,
        ) =>
            `org:${orgId || 'global'}:branch:${branchId}:courses:branch:${filters}`,
        COURSES_BY_CREATOR: (
            userId: string,
            filters: string,
            orgId?: number,
            branchId?: number,
        ) =>
            `org:${orgId || 'global'}:branch:${
                branchId || 'global'
            }:courses:creator:${userId}:${filters}`,
        COURSE_STATS: (
            courseId: number,
            orgId?: number,
            branchId?: number,
            audience: 'admin' | 'learner' = 'learner',
        ) =>
            `org:${orgId || 'global'}:branch:${
                branchId || 'global'
            }:course:stats:${courseId}:${audience}`,
        COURSE_LIST: (filters: string, orgId?: number, branchId?: number) =>
            `org:${orgId || 'global'}:branch:${
                branchId || 'global'
            }:courses:list:${filters}`,
        USER_COURSES: (userId: string, orgId?: number, branchId?: number) =>
            `org:${orgId || 'global'}:branch:${
                branchId || 'global'
            }:user:${userId}:courses`,
        ALL_COURSES: (orgId?: number, branchId?: number) =>
            `org:${orgId || 'global'}:branch:${
                branchId || 'global'
            }:courses:all`,
        COURSE_DETAIL: (
            id: number,
            orgId?: number,
            branchId?: number,
            audience: 'admin' | 'learner' = 'learner',
        ) =>
            `org:${orgId || 'global'}:branch:${
                branchId || 'global'
            }:course:detail:${id}:${audience}`,
        COURSE_TESTS_COUNT: (
            courseId: number,
            orgId?: number,
            branchId?: number,
        ) =>
            `org:${orgId || 'global'}:branch:${
                branchId || 'global'
            }:course:tests:count:${courseId}`,
        COURSE_STUDENTS_COUNT: (
            courseId: number,
            orgId?: number,
            branchId?: number,
        ) =>
            `org:${orgId || 'global'}:branch:${
                branchId || 'global'
            }:course:students:count:${courseId}`,
    };

    // Cache TTL in seconds with different durations for different data types
    private readonly CACHE_TTL = {
        COURSE: 300, // 5 minutes
        COURSE_LIST: 180, // 3 minutes
        STATS: 600, // 10 minutes
        COUNTS: 120, // 2 minutes
        USER_DATA: 240, // 4 minutes
        ALL_COURSES: 900, // 15 minutes
        COURSE_DETAIL: 300, // 5 minutes
    };

    constructor(
        @InjectRepository(Course)
        private readonly courseRepository: Repository<Course>,
        @InjectRepository(Test)
        private readonly testRepository: Repository<Test>,
        @InjectRepository(TestAttempt)
        private readonly testAttemptRepository: Repository<TestAttempt>,
        @InjectRepository(Result)
        private readonly resultRepository: Repository<Result>,
        private readonly userService: UserService,
        private readonly eventEmitter: EventEmitter2,
        @Inject(CACHE_MANAGER)
        private readonly cacheManager: Cache,
        private readonly retryService: RetryService,
        private readonly courseMaterialsService: CourseMaterialsService,
        private readonly contentLocalizationService: ContentLocalizationService,
        private readonly digitalSkillsPlanService: DigitalSkillsPlanService,
    ) {}

    /** Bust course caches after pt-PT rows are written (separate CacheModule instance). */
    @OnEvent(CONTENT_TRANSLATED_EVENTS.COURSE, { async: true })
    async handleCourseTranslated(payload: {
        readonly courseId: number;
    }): Promise<void> {
        const course = await this.courseRepository.findOne({
            where: { courseId: payload.courseId },
            relations: ['orgId', 'branchId'],
        });
        if (!course) {
            return;
        }

        const { orgId, branchId } = this.resolveOrgBranchIds(
            course.orgId,
            course.branchId,
        );
        await this.invalidateCourseCache(
            course.courseId,
            course.createdBy,
            orgId,
            branchId,
        );
        await this.invalidateCourseListCachesForCourse(
            course.orgId,
            course.branchId,
        );
    }

    /**
     * Comprehensive cache invalidation methods with org/branch scope
     */
    private async invalidateCourseCache(
        courseId: number,
        userId?: string,
        orgId?: number,
        branchId?: number,
    ): Promise<void> {
        const keysToDelete = [
            this.CACHE_KEYS.COURSE_BY_ID(courseId, orgId, branchId),
            this.CACHE_KEYS.COURSE_DETAIL(courseId, orgId, branchId, 'admin'),
            this.CACHE_KEYS.COURSE_DETAIL(courseId, orgId, branchId, 'learner'),
            this.CACHE_KEYS.COURSE_STATS(courseId, orgId, branchId, 'admin'),
            this.CACHE_KEYS.COURSE_STATS(courseId, orgId, branchId, 'learner'),
            this.CACHE_KEYS.COURSE_TESTS_COUNT(courseId, orgId, branchId),
            this.CACHE_KEYS.COURSE_STUDENTS_COUNT(courseId, orgId, branchId),
            // Legacy keys without audience (pre-admin-bypass cache format).
            `org:${orgId || 'global'}:branch:${branchId || 'global'}:course:detail:${courseId}`,
            `org:${orgId || 'global'}:branch:${branchId || 'global'}:course:stats:${courseId}`,
        ];

        if (userId) {
            keysToDelete.push(
                this.CACHE_KEYS.USER_COURSES(userId, orgId, branchId),
            );
        }

        // Also invalidate general course lists
        keysToDelete.push(this.CACHE_KEYS.ALL_COURSES(orgId, branchId));

        await Promise.all(
            keysToDelete.map(async key => {
                try {
                    await this.cacheManager.del(key);
                } catch (error) {
                    this.logger.warn(
                        `Failed to delete cache key ${key}:`,
                        error,
                    );
                }
            }),
        );
    }

    /**
     * Reload materials on course detail — detail cache may predate new uploads.
     */
    private async refreshCourseMaterialsOnDetail(
        courseId: number,
        scope: OrgBranchScope | undefined,
        detail: CourseDetailDto,
    ): Promise<void> {
        if (!scope?.userId) {
            return;
        }

        try {
            const materialsResult =
                await this.courseMaterialsService.findByCourse(
                    courseId,
                    {
                        orgId: scope.orgId,
                        branchId: scope.branchId,
                    },
                    scope.userId,
                );
            detail.courseMaterials = materialsResult.data.materials;
        } catch (error) {
            this.logger.warn(
                `Failed to refresh materials for course ${courseId}:`,
                error,
            );
        }
    }

    private mapActiveCourseMaterials<
        T extends {
            isActive?: boolean;
            status?: MaterialStatus | string;
            sortOrder?: number;
        },
    >(materials: T[] | undefined): T[] {
        // Explicit generic keeps filter/sort typed and avoids returning any[]
        // (CourseDetailDto.courseMaterials was previously any[], which tripped no-unsafe-return).
        const source: T[] = materials ?? [];
        return source
            .filter(
                material =>
                    material.isActive !== false &&
                    material.status !== MaterialStatus.DELETED,
            )
            .sort(
                (a, b) => (a.sortOrder ?? 0) - (b.sortOrder ?? 0),
            );
    }

    /**
     * Maps a TypeORM CourseMaterial entity to CourseMaterialResponseDto.
     * Do not spread the entity — nested course.orgId is an Organization, while
     * the DTO expects string ids (same shape as CourseMaterialsService.mapToResponseDto).
     */
    private mapCourseMaterialToResponseDto(
        material: CourseMaterial,
    ): CourseMaterialResponseDto {
        return {
            materialId: material.materialId,
            title: material.title,
            description: material.description,
            mediaFile: material.mediaFile
                ? {
                      id: material.mediaFile.id,
                      originalName: material.mediaFile.originalName,
                      url: material.mediaFile.url,
                      thumbnail: material.mediaFile.variants?.find(
                          v => v?.variant === ImageVariant.THUMBNAIL,
                      )?.url,
                      medium: material.mediaFile.variants?.find(
                          v => v?.variant === ImageVariant.MEDIUM,
                      )?.url,
                      original:
                          material.mediaFile.variants?.find(
                              v => v.variant === ImageVariant.ORIGINAL,
                          )?.url || material.mediaFile.url,
                      type: material.mediaFile.type,
                      size: material.mediaFile.size,
                      mimeType: material.mediaFile.mimeType,
                      variants: material.mediaFile.variants,
                  }
                : undefined,
            externalUrl: material.externalUrl,
            type: material.type,
            sortOrder: material.sortOrder,
            isActive: material.isActive,
            status: material.status,
            courseId: material.courseId,
            createdBy: material.createdBy,
            updatedBy: material.updatedBy,
            createdAt: material.createdAt,
            updatedAt: material.updatedAt,
            course: material.course
                ? {
                      courseId: material.course.courseId,
                      title: material.course.title,
                      description: material.course.description,
                      orgId: material.course.orgId?.id,
                      branchId: material.course.branchId?.id,
                  }
                : undefined,
            creator: material.creator
                ? {
                      id: material.creator.id,
                      firstName: material.creator.firstName,
                      lastName: material.creator.lastName,
                      email: material.creator.email,
                  }
                : undefined,
        };
    }

    /**
     * Resolves numeric org/branch ids from JWT scope values or loaded TypeORM relations.
     * Passing a relation entity to Number() yields NaN and list cache keys are never cleared.
     */
    private resolveOrgBranchIds(
        orgRef?: string | number | Organization | null,
        branchRef?: string | number | Branch | null,
    ): { orgId?: number; branchId?: number } {
        const orgId =
            orgRef == null
                ? undefined
                : typeof orgRef === 'object' && 'id' in orgRef
                  ? Number(orgRef.id)
                  : Number(orgRef);
        const branchId =
            branchRef == null
                ? undefined
                : typeof branchRef === 'object' && 'id' in branchRef
                  ? Number(branchRef.id)
                  : Number(branchRef);

        return {
            orgId: orgId != null && !Number.isNaN(orgId) ? orgId : undefined,
            branchId:
                branchId != null && !Number.isNaN(branchId) ? branchId : undefined,
        };
    }

    /** Paginated list limits used by admin mobile/web clients — busted on every mutation. */
    private readonly commonCourseListLimits = [10, 50, 100] as const;

    private async invalidateCourseListCaches(
        orgId?: number,
        branchId?: number,
    ): Promise<void> {
        const registryKey = this.courseListRegistryKey(orgId, branchId);
        let registeredKeys: string[] = [];

        try {
            registeredKeys =
                (await this.cacheManager.get<string[]>(registryKey)) ?? [];
        } catch (error) {
            this.logger.warn(
                `Failed to read course list cache registry ${registryKey}:`,
                error,
            );
        }

        // Proactively delete known admin/learner list keys (mobile uses limit 100, tests tab uses 50).
        // Include both explicit sort params and bare page/limit variants — cache keys differ when
        // sortBy/sortOrder are omitted from the query string.
        const proactiveKeys = this.commonCourseListLimits.flatMap(limit =>
            (['admin', 'learner'] as const).flatMap(audience => {
                const baseFilters = { page: 1, limit } as const;
                const filterVariants: Array<{
                    page: number;
                    limit: number;
                    sortBy?: string;
                    sortOrder?: 'ASC' | 'DESC';
                }> = [
                    baseFilters,
                    { ...baseFilters, sortBy: 'createdAt', sortOrder: 'DESC' },
                ];

                return filterVariants.map(filters =>
                    this.generateCacheKeyForCourses(
                        filters,
                        'all',
                        orgId,
                        branchId,
                        audience,
                    ),
                );
            }),
        );

        const keysToInvalidate = [
            this.CACHE_KEYS.ALL_COURSES(orgId, branchId),
            ...registeredKeys,
            ...proactiveKeys,
        ];

        await Promise.all(
            [...new Set(keysToInvalidate)].map(async key => {
                try {
                    await this.cacheManager.del(key);
                } catch (error) {
                    this.logger.warn(
                        `Failed to delete cache key ${key}:`,
                        error,
                    );
                }
            }),
        );

        try {
            await this.cacheManager.del(registryKey);
        } catch (error) {
            this.logger.warn(
                `Failed to delete course list cache registry ${registryKey}:`,
                error,
            );
        }
    }

    /**
     * Clears course list caches for the course org/branch and the global fallback scope.
     * Ensures restore/deactivate/delete mutations always bust keys created before registry tracking.
     */
    private async invalidateCourseListCachesForCourse(
        orgRef?: string | number | Organization | null,
        branchRef?: string | number | Branch | null,
    ): Promise<void> {
        const { orgId, branchId } = this.resolveOrgBranchIds(orgRef, branchRef);

        await this.invalidateCourseListCaches(orgId, branchId);

        if (orgId !== undefined || branchId !== undefined) {
            await this.invalidateCourseListCaches(undefined, undefined);
        }
    }

    private async invalidateUserCoursesCache(
        userId: string,
        orgId?: number,
        branchId?: number,
    ): Promise<void> {
        const keysToDelete = [
            this.CACHE_KEYS.USER_COURSES(userId, orgId, branchId),
            this.CACHE_KEYS.ALL_COURSES(orgId, branchId),
        ];

        await Promise.all(
            keysToDelete.map(async key => {
                try {
                    await this.cacheManager.del(key);
                } catch (error) {
                    this.logger.warn(
                        `Failed to delete cache key ${key}:`,
                        error,
                    );
                }
            }),
        );
    }

    /**
     * Leadership roles that may list/manage every course status and open
     * inactive/draft courses (including nested materials and tests).
     * Regular `user` callers only receive active courses.
     */
    private isAdminScope(scope?: OrgBranchScope): boolean {
        const role = scope?.userRole;
        return (
            role === 'master_admin' ||
            role === 'owner' ||
            role === 'admin'
        );
    }

    /**
     * Learners only see Digital Skills modules assigned from their weak areas.
     * Applied after cache so one learner’s plan does not leak into another.
     */
    private async filterDigitalSkillsCourseDetail<T extends CourseDetailDto>(
        detail: T,
        scope?: OrgBranchScope,
    ): Promise<T> {
        if (
            detail.courseId !== DIGITAL_SKILLS_COURSE_ID ||
            !scope?.userId ||
            this.isAdminScope(scope) ||
            !isLearnerRole(scope.userRole)
        ) {
            return detail;
        }

        const [assignedTestIds, assignedMaterialIds] = await Promise.all([
            this.digitalSkillsPlanService.getAssignedTestIds(scope.userId),
            this.digitalSkillsPlanService.getAssignedMaterialIds(scope.userId),
        ]);

        return {
            ...detail,
            tests: (detail.tests ?? []).filter(test =>
                this.digitalSkillsPlanService.shouldLearnerSeeTest(
                    test.title,
                    test.testId,
                    assignedTestIds,
                ),
            ),
            courseMaterials: (detail.courseMaterials ?? []).filter(material =>
                this.digitalSkillsPlanService.shouldLearnerSeeMaterial(
                    material.title,
                    material.materialId,
                    assignedMaterialIds,
                ),
            ),
        };
    }

    /** Tracks paginated list cache keys so mutations can invalidate every variant. */
    private courseListRegistryKey(orgId?: number, branchId?: number): string {
        return `org:${orgId || 'global'}:branch:${branchId || 'global'}:courses:list:registry`;
    }

    private async trackCourseListCacheKey(
        cacheKey: string,
        orgId?: number,
        branchId?: number,
    ): Promise<void> {
        const registryKey = this.courseListRegistryKey(orgId, branchId);

        try {
            const existing =
                (await this.cacheManager.get<string[]>(registryKey)) ?? [];

            if (!existing.includes(cacheKey)) {
                await this.cacheManager.set(
                    registryKey,
                    [...existing, cacheKey],
                    this.CACHE_TTL.ALL_COURSES * 1000,
                );
            }
        } catch (error) {
            this.logger.warn(
                `Failed to track course list cache key ${cacheKey}:`,
                error,
            );
        }
    }

    private generateCacheKeyForCourses(
        filters?: CourseFilterDto,
        prefix: string = 'list',
        orgId?: number,
        branchId?: number,
        audience: 'admin' | 'learner' = 'learner',
    ): string {
        const filterKey = JSON.stringify({
            title: filters?.title,
            createdBy: filters?.createdBy,
            createdAfter: filters?.createdAfter,
            createdBefore: filters?.createdBefore,
            page: filters?.page,
            limit: filters?.limit,
            sortBy: filters?.sortBy,
            sortOrder: filters?.sortOrder,
            audience,
        });
        return `${this.CACHE_KEYS.COURSE_LIST(filterKey, orgId, branchId)}:${prefix}`;
    }

    async create(
        createCourseDto: CreateCourseDto,
        scope: OrgBranchScope,
    ): Promise<StandardOperationResponse> {
        return this.retryService.executeDatabase(async () => {
            // Validate user exists
            const user = await this.userService.findById(scope.userId);
            if (!user) {
                throw new NotFoundException(
                    `User with ID ${scope.userId} not found`,
                );
            }

            const { materials, courseThumbnail, ...courseFields } = createCourseDto;

            const course = this.courseRepository.create({
                ...courseFields,
                ...(courseThumbnail ? { courseThumbnail } : {}),
                createdBy: scope.userId,
                orgId: scope.orgId ? { id: scope.orgId } : undefined,
                branchId: scope.branchId ? { id: scope.branchId } : undefined,
            });

            const savedCourse = await this.courseRepository.save(course);

            if (courseThumbnail) {
                this.logger.log(
                    `Course ${savedCourse.courseId} thumbnail URL saved: ${courseThumbnail}`,
                );
            }

            if (materials?.length) {
                this.logger.log(
                    `Creating ${materials.length} material(s) for course ${savedCourse.courseId}`,
                );

                for (let index = 0; index < materials.length; index++) {
                    const material = materials[index];
                    await this.courseMaterialsService.create(
                        {
                            courseId: savedCourse.courseId,
                            mediaFileId: material.mediaFileId,
                            title:
                                material.title?.trim() ||
                                `Material ${index + 1}`,
                            description: material.description,
                            sortOrder: material.sortOrder ?? index + 1,
                            createdBy: scope.userId,
                            type: material.type ?? MaterialType.DOCUMENT,
                        },
                        {
                            orgId: scope.orgId,
                            branchId: scope.branchId,
                        },
                    );
                }
            }

            // Invalidate list caches since a new course was created
            await this.invalidateCourseListCachesForCourse(
                scope.orgId,
                scope.branchId,
            );

            // Emit course created event
            this.eventEmitter.emit(
                'course.created',
                new CourseCreatedEvent(
                    savedCourse.courseId,
                    savedCourse.title,
                    savedCourse.description || '',
                    user.id,
                    user.email,
                    user.firstName,
                    user.lastName,
                    scope.orgId,
                    user.orgId?.name,
                    scope.branchId,
                    user.branchId?.name,
                ),
            );

            this.logger.log(
                `Course ${savedCourse.courseId} created successfully by user ${scope.userId}`,
            );

            // Post-commit: translate English fields to pt-PT without blocking the response.
            this.eventEmitter.emit(
                CONTENT_SAVED_EVENTS.COURSE,
                new CourseContentSavedEvent(
                    savedCourse.courseId,
                    scope.orgId,
                    scope.branchId,
                ),
            );

            return {
                message: 'Course created successfully',
                status: 'success',
                code: 201,
                // Return courseId so clients can attach materials immediately after create
                data: {
                    courseId: savedCourse.courseId,
                },
            };
        });
    }

    async findAll(
        filters: CourseFilterDto,
        scope?: OrgBranchScope,
    ): Promise<CourseListResponseDto> {
        return this.retryService.executeDatabase(async () => {
            const orgId = scope?.orgId ? Number(scope.orgId) : undefined;
            const branchId = scope?.branchId ? Number(scope.branchId) : undefined;
            const audience = this.isAdminScope(scope) ? 'admin' : 'learner';

            // Check cache first
            const cacheKey = this.generateCacheKeyForCourses(
                filters,
                'all',
                orgId,
                branchId,
                audience,
            );

            try {
                const cachedResult =
                    await this.cacheManager.get<CourseListResponseDto>(
                        cacheKey,
                    );

                if (cachedResult) {
                    this.logger.debug(`Cache hit for course list: ${cacheKey}`);
                    return cachedResult;
                }
            } catch (error) {
                this.logger.warn(
                    `Cache get failed for key ${cacheKey}:`,
                    error,
                );
            }

            const {
                title,
                createdBy,
                createdAfter,
                createdBefore,
                page = 1,
                limit = 10,
                sortBy = 'createdAt',
                sortOrder = 'DESC',
            } = filters;

            const query = this.courseRepository.createQueryBuilder('course');
            query.leftJoinAndSelect('course.creator', 'creator');
            query.leftJoinAndSelect('course.orgId', 'org');
            query.leftJoinAndSelect('course.branchId', 'branch');

            // Learners only see active courses; admins need every status for management screens.
            if (!this.isAdminScope(scope)) {
                query.andWhere('course.status = :status', {
                    status: CourseStatus.ACTIVE,
                });
            }

            // Apply org/branch scoping - only if user has these assignments
            // For users without org/branch assignments, they can see all active courses
            if (scope?.orgId) {
                query.andWhere('course.orgId = :orgId', { orgId: scope.orgId });
            }
            // Method 1: branch users see their branch courses plus org-wide (NULL branchId).
            applyBranchVisibilityToQuery(query, 'course', scope?.branchId, 'courseList');

            // Apply filters
            if (title) {
                query.andWhere('course.title LIKE :title', {
                    title: `%${title}%`,
                });
            }

            if (createdBy) {
                query.andWhere('course.createdBy = :createdBy', {
                    createdBy,
                });
            }

            if (createdAfter) {
                query.andWhere('course.createdAt >= :createdAfter', {
                    createdAfter,
                });
            }

            if (createdBefore) {
                query.andWhere('course.createdAt <= :createdBefore', {
                    createdBefore,
                });
            }

            // Add sorting
            query.orderBy(`course.${sortBy}`, sortOrder);

            // Add pagination
            const skip = (page - 1) * limit;
            query.skip(skip).take(limit);

            const [courses, total] = await query.getManyAndCount();

            const attemptsByCourseId = scope?.userId
                ? await this.getUserAttemptsByCourseIds(
                      scope.userId,
                      courses.map(course => course.courseId),
                  )
                : new Map<number, number>();

            // Calculate actual test counts for each course with caching and map creator
            const coursesWithCounts = await Promise.all(
                courses.map(async course => {
                    const testCount = await this.getCachedTestCount(
                        course.courseId,
                    );
                    const studentCount = await this.getCachedStudentCount(
                        course.courseId,
                    );
                    const materialCount =
                        await this.courseMaterialsService.getMaterialCount(
                            course.courseId,
                        );

                    return {
                        ...course,
                        creator: course.creator,
                        testCount,
                        materialCount,
                        userTotalAttempts:
                            attemptsByCourseId.get(course.courseId) ?? 0,
                        studentCount,
                        isActive: course.status === CourseStatus.ACTIVE,
                        isPublished: course.status === CourseStatus.ACTIVE, // For now, treating active as published
                        enrollmentCount: studentCount,
                    };
                }),
            );

            const result = {
                courses: coursesWithCounts,
                total,
                page,
                limit,
                totalPages: Math.ceil(total / limit),
            };

            // Cache the result with error handling
            try {
                await this.cacheManager.set(
                    cacheKey,
                    result,
                    this.CACHE_TTL.COURSE_LIST * 1000,
                );
                await this.trackCourseListCacheKey(cacheKey, orgId, branchId);
                this.logger.debug(`Cache set for course list: ${cacheKey}`);
            } catch (error) {
                this.logger.warn(
                    `Cache set failed for key ${cacheKey}:`,
                    error,
                );
            }

            return result;
        });
    }

    async findOne(
        id: number,
        scope?: OrgBranchScope,
        locale: string = DEFAULT_LOCALE,
    ): Promise<CourseDetailDto | null> {
        return this.retryService.executeDatabase(async () => {
            const audience = this.isAdminScope(scope) ? 'admin' : 'learner';

            // Check cache first. Audience is part of the key so a learner can
            // never be served an inactive-course payload cached by an admin.
            const cacheKey = this.CACHE_KEYS.COURSE_DETAIL(
                id,
                scope?.orgId ? Number(scope.orgId) : undefined,
                scope?.branchId ? Number(scope.branchId) : undefined,
                audience,
            );

            try {
                const cachedCourse =
                    await this.cacheManager.get<CourseDetailDto>(cacheKey);

                if (cachedCourse) {
                    this.logger.debug(
                        `Cache hit for course detail: ${cacheKey}`,
                    );
                    await this.refreshCourseMaterialsOnDetail(
                        id,
                        scope,
                        cachedCourse,
                    );
                    cachedCourse.courseMaterials = this.mapActiveCourseMaterials(
                        cachedCourse.courseMaterials,
                    );
                    return this.localizeCourseDetail(
                        await this.filterDigitalSkillsCourseDetail(
                            cachedCourse,
                            scope,
                        ),
                        id,
                        locale,
                    );
                }
            } catch (error) {
                this.logger.warn(
                    `Cache get failed for key ${cacheKey}:`,
                    error,
                );
            }

            const query = this.courseRepository.createQueryBuilder('course');
            query.leftJoinAndSelect('course.creator', 'creator');
            query.leftJoinAndSelect('course.orgId', 'org');
            query.leftJoinAndSelect('course.branchId', 'branch');
            query.leftJoinAndSelect(
                'course.courseMaterials',
                'courseMaterials',
                'courseMaterials.status = :materialStatus AND courseMaterials.isActive = :materialIsActive',
                {
                    materialStatus: MaterialStatus.ACTIVE,
                    materialIsActive: true,
                },
            );
            query.leftJoinAndSelect('courseMaterials.mediaFile', 'mediaFile');
            query.leftJoinAndSelect(
                'courseMaterials.creator',
                'materialCreator',
            );
            // One course detail must not join several OneToMany collections
            // together. Results, leaderboards, and progress rows multiply with
            // materials and questions (a cartesian product) and exhaust the
            // process heap on courses that already have learner history.
            // Stats come from getStats(); this viewer's progress is one row.
            query.leftJoinAndSelect('courseMaterials.updater', 'materialUpdater');
            query.leftJoinAndSelect('course.tests', 'tests');
            query.leftJoinAndSelect('tests.questions', 'testQuestions');
            query.where('course.courseId = :id', { id });

            // Learners may only open active courses; admins can open inactive
            // and draft courses to review materials and linked tests.
            if (!this.isAdminScope(scope)) {
                query.andWhere('course.status = :status', {
                    status: CourseStatus.ACTIVE,
                });
            }

            // Apply org/branch scoping - only if user has these assignments
            // For users without org/branch assignments, they can see all active courses
            if (scope?.orgId) {
                query.andWhere('course.orgId = :orgId', { orgId: scope.orgId });
            }
            // Method 1: allow detail view for org-wide courses (branchId IS NULL).
            applyBranchVisibilityToQuery(query, 'course', scope?.branchId, 'courseDetail');

            this.logger.debug(`Executing query for course ${id} with scope:`, {
                orgId: scope?.orgId,
                branchId: scope?.branchId,
                userId: scope?.userId,
            });

            const course = await query.getOne();

            if (!course) {
                this.logger.warn(`Course ${id} not found in database`, {
                    scope: scope,
                    queryConditions: this.isAdminScope(scope)
                        ? 'org/branch filters (all statuses)'
                        : 'status=ACTIVE with org/branch filters',
                });
                return null;
            }

            this.logger.debug(`Course ${id} found in database:`, {
                courseId: course.courseId,
                title: course.title,
                status: course.status,
                createdBy: course.createdBy,
                orgId: course.orgId?.id,
                branchId: course.branchId?.id,
            });

            // Get statistics with caching. Pass scope so admin viewers of
            // inactive/draft courses are not 404'd by the learner-only ACTIVE gate.
            const stats = await this.getStats(id, scope);

            // One progress row for the viewer. Do not load every learner's history.
            let userProgress: {
                completionPercentage: number;
                timeSpentMinutes: number;
                questionsCompleted: number;
                totalQuestions: number;
                lastUpdated: Date;
            } | null = null;
            if (scope?.userId) {
                const userProgressData = await this.courseRepository.manager
                    .getRepository(TrainingProgress)
                    .findOne({
                        where: { userId: scope.userId, courseId: id },
                        order: { lastUpdated: 'DESC' },
                    });
                if (userProgressData) {
                    userProgress = {
                        completionPercentage: Number(
                            userProgressData.completionPercentage,
                        ),
                        timeSpentMinutes: userProgressData.timeSpentMinutes,
                        questionsCompleted: userProgressData.questionsCompleted,
                        totalQuestions: userProgressData.totalQuestions,
                        lastUpdated: userProgressData.lastUpdated,
                    };
                }
            }

            const result: CourseDetailDto = {
                ...course,
                creator: course.creator,
                courseMaterials: this.mapActiveCourseMaterials(
                    (course.courseMaterials || []).map(material =>
                        this.mapCourseMaterialToResponseDto(material),
                    ),
                ),
                // Learners only receive active tests. Admins viewing an inactive
                // course still need every linked test (including inactive ones)
                // so they can review materials and start verification attempts.
                tests: (course.tests || [])
                    .filter(test => this.isAdminScope(scope) || test.isActive)
                    .map(test => {
                        const {
                            course: _parentCourse,
                            orgId: _org,
                            branchId: _branch,
                            questions: loadedQuestions,
                            testAttempts: _attempts,
                            results: _results,
                            trainingProgress: _progress,
                            ...testFields
                        } = test;
                        return {
                            ...testFields,
                            questionCount: loadedQuestions?.length || 0,
                            questions:
                                loadedQuestions?.map(question => ({
                                    questionId: question.questionId,
                                    questionText: question.questionText,
                                    questionType: question.questionType,
                                    points: question.points,
                                    orderIndex: question.orderIndex,
                                    difficulty: question.difficulty,
                                })) || [],
                        };
                    }),

                testCount: stats.totalTests,
                studentCount: stats.uniqueStudents,
                isActive: course.status === CourseStatus.ACTIVE,
                isPublished: course.status === CourseStatus.ACTIVE,
                enrollmentCount: stats.uniqueStudents,
                userProgress: userProgress,
                statistics: {
                    totalTests: stats.totalTests,
                    activeTests: stats.activeTests,
                    totalAttempts: stats.totalAttempts,
                    averageScore: stats.averageScore,
                },
            };

            // Cache the result with error handling
            try {
                await this.cacheManager.set(
                    cacheKey,
                    result,
                    this.CACHE_TTL.COURSE_DETAIL * 1000,
                );
                this.logger.debug(`Cache set for course detail: ${cacheKey}`);
            } catch (error) {
                this.logger.warn(
                    `Cache set failed for key ${cacheKey}:`,
                    error,
                );
            }

            this.logger.log(`Course ${id} details retrieved successfully:`, {
                courseId: result.courseId,
                title: result.title,
                status: result.status,
                isActive: result.isActive,
                createdBy: result.createdBy,
                testCount: result.testCount,
                studentCount: result.studentCount,
            });

            return this.localizeCourseDetail(
                await this.filterDigitalSkillsCourseDetail(result, scope),
                id,
                locale,
            );
        });
    }

    /** Merges course and nested test translations for the resolved locale. */
    private async localizeCourseDetail<T extends CourseDetailDto>(
        detail: T,
        courseId: number,
        locale: string,
    ): Promise<T> {
        if (!this.contentLocalizationService.shouldLocalize(locale)) {
            return detail;
        }

        const courseTranslation =
            await this.contentLocalizationService.loadCourseTranslation(
                courseId,
                locale,
            );

        const localized = this.contentLocalizationService.applyCourseFields(
            detail,
            courseTranslation,
        );

        if (!detail.tests?.length) {
            return localized;
        }

        localized.tests = await Promise.all(
            detail.tests.map(async (test) => {
                const testTranslation =
                    await this.contentLocalizationService.loadTestTranslation(
                        test.testId,
                        locale,
                    );
                return this.contentLocalizationService.applyTestFields(
                    test,
                    testTranslation,
                );
            }),
        );

        return localized;
    }

    async findByCreator(
        userId: string,
        filters: Partial<CourseFilterDto>,
        scope?: OrgBranchScope,
    ): Promise<CourseListResponseDto> {
        const fullFilters = { ...filters, createdBy: userId };
        return this.findAll(fullFilters, scope);
    }

    async update(
        id: number,
        updateCourseDto: UpdateCourseDto,
        scope: OrgBranchScope,
    ): Promise<StandardOperationResponse> {
        return this.retryService.executeDatabase(async () => {
            // Ownership check includes inactive/draft courses so activate/deactivate
            // can run through this same update path (mobile sends { status: 'active' }).
            await this.validateOwnership(id, scope.userId, scope);

            // Update the course directly using repository since we already have validated access
            const existingCourse = await this.courseRepository.findOne({
                where: { courseId: id },
            });

            if (!existingCourse) {
                throw new NotFoundException(`Course with ID ${id} not found`);
            }

            const previousStatus = existingCourse.status;
            const previousTitle = existingCourse.title;
            const previousDescription = existingCourse.description;
            Object.assign(existingCourse, updateCourseDto);
            if (updateCourseDto.courseThumbnail === null) {
                existingCourse.courseThumbnail = undefined;
            }
            await this.courseRepository.save(existingCourse);

            if (updateCourseDto.courseThumbnail) {
                this.logger.log(
                    `Course ${id} thumbnail URL updated: ${updateCourseDto.courseThumbnail}`,
                );
            } else if (updateCourseDto.courseThumbnail === null) {
                this.logger.log(`Course ${id} thumbnail removed`);
            }

            // Invalidate course and list caches so status/metadata changes are visible immediately.
            const { orgId, branchId } = this.resolveOrgBranchIds(
                scope.orgId,
                scope.branchId,
            );
            await this.invalidateCourseCache(
                id,
                scope.userId,
                orgId,
                branchId,
            );
            await this.invalidateCourseListCachesForCourse(
                scope.orgId,
                scope.branchId,
            );

            if (
                updateCourseDto.status &&
                updateCourseDto.status !== previousStatus
            ) {
                this.logger.log(
                    `Course ${id} status changed from ${previousStatus} to ${updateCourseDto.status} by user ${scope.userId}`,
                );
            } else {
                this.logger.log(
                    `Course ${id} updated successfully by user ${scope.userId}`,
                );
            }

            // Status-only updates skip translation to avoid unnecessary provider cost.
            const titleChanged =
                updateCourseDto.title !== undefined &&
                hasTextChanged(previousTitle, existingCourse.title);
            const descriptionChanged =
                updateCourseDto.description !== undefined &&
                hasTextChanged(previousDescription, existingCourse.description);

            if (titleChanged || descriptionChanged) {
                this.eventEmitter.emit(
                    CONTENT_SAVED_EVENTS.COURSE,
                    new CourseContentSavedEvent(
                        id,
                        scope.orgId,
                        scope.branchId,
                        {
                            title: titleChanged,
                            description: descriptionChanged,
                        },
                    ),
                );
            }

            return {
                message: 'Course updated successfully',
                status: 'success',
                code: 200,
            };
        });
    }

    async remove(
        id: number,
        scope: OrgBranchScope,
    ): Promise<StandardOperationResponse> {
        return this.retryService.executeDatabase(async () => {
            // Validate ownership (which also checks if course exists)
            await this.validateOwnership(id, scope.userId, scope);

            // Check if course has tests
            const testCount = await this.getCachedTestCount(id);
            if (testCount > 0) {
                throw new ForbiddenException(
                    'Cannot delete course that has tests',
                );
            }

            // Get the actual course entity for removal
            const existingCourse = await this.courseRepository.findOne({
                where: { courseId: id },
            });

            if (!existingCourse) {
                throw new NotFoundException(`Course with ID ${id} not found`);
            }

            await this.courseRepository.remove(existingCourse);

            // Invalidate course cache
            await this.invalidateCourseCache(
                id,
                scope.userId,
                scope.orgId ? Number(scope.orgId) : undefined,
                scope.branchId ? Number(scope.branchId) : undefined,
            );
            await this.invalidateCourseListCaches(
                scope.orgId ? Number(scope.orgId) : undefined,
                scope.branchId ? Number(scope.branchId) : undefined,
            );

            this.logger.log(
                `Course ${id} deleted successfully by user ${scope.userId}`,
            );

            return {
                message: 'Course deleted successfully',
                status: 'success',
                code: 200,
            };
        });
    }

    async getStats(
        id: number,
        scope?: OrgBranchScope,
    ): Promise<CourseStatsDto> {
        return this.retryService.executeDatabase(async () => {
            const audience = this.isAdminScope(scope) ? 'admin' : 'learner';

            // Check cache first
            const cacheKey = this.CACHE_KEYS.COURSE_STATS(
                id,
                scope?.orgId ? Number(scope.orgId) : undefined,
                scope?.branchId ? Number(scope.branchId) : undefined,
                audience,
            );

            try {
                const cachedStats =
                    await this.cacheManager.get<CourseStatsDto>(cacheKey);

                if (cachedStats) {
                    this.logger.debug(
                        `Cache hit for course stats: ${cacheKey}`,
                    );
                    return cachedStats;
                }
            } catch (error) {
                this.logger.warn(
                    `Cache get failed for key ${cacheKey}:`,
                    error,
                );
            }

            // Check if course exists without calling findOne to avoid circular dependency.
            // Method 1: stats must include org-wide (NULL branchId) courses for branch users.
            // Learners may only resolve ACTIVE courses. Admin/owner/master_admin may
            // resolve inactive/draft courses so "View Course" on a paused course
            // does not 404 after the detail query already found the row.
            const courseExistsQuery = this.courseRepository
                .createQueryBuilder('course')
                .where('course.courseId = :id', { id });
            if (!this.isAdminScope(scope)) {
                courseExistsQuery.andWhere('course.status = :status', {
                    status: CourseStatus.ACTIVE,
                });
            } else {
                courseExistsQuery.andWhere('course.status IN (:...statuses)', {
                    statuses: [
                        CourseStatus.ACTIVE,
                        CourseStatus.INACTIVE,
                        CourseStatus.DRAFT,
                    ],
                });
            }
            if (scope?.orgId) {
                courseExistsQuery.andWhere('course.orgId = :orgId', {
                    orgId: scope.orgId,
                });
            }
            applyBranchVisibilityToQuery(
                courseExistsQuery,
                'course',
                scope?.branchId,
                'courseStats',
            );
            const courseExists = await courseExistsQuery.getOne();

            if (!courseExists) {
                throw new NotFoundException(`Course with ID ${id} not found`);
            }

            // Get tests for this course
            const tests = await this.testRepository.find({
                where: { courseId: id },
            });

            const totalTests = tests.length;
            const activeTests = tests.filter(test => test.isActive).length;

            let totalAttempts = 0;
            let uniqueStudents = 0;
            let averageScore = 0;
            let passRate = 0;
            let lastActivityAt: Date | undefined;

            if (totalTests > 0) {
                const testIds = tests.map(test => test.testId);

                // Get all attempts for these tests
                const attempts = await this.testAttemptRepository
                    .createQueryBuilder('attempt')
                    .where('attempt.testId IN (:...testIds)', { testIds })
                    .getMany();

                totalAttempts = attempts.length;

                if (totalAttempts > 0) {
                    // Count unique students
                    const uniqueUserIds = new Set(
                        attempts.map(attempt => attempt.userId),
                    );
                    uniqueStudents = uniqueUserIds.size;

                    // Get results for these attempts
                    const results = await this.resultRepository
                        .createQueryBuilder('result')
                        .innerJoin('result.attempt', 'attempt')
                        .where('attempt.testId IN (:...testIds)', { testIds })
                        .getMany();

                    if (results.length > 0) {
                        const totalScore = results.reduce(
                            (sum, result) => sum + result.score,
                            0,
                        );
                        averageScore = totalScore / results.length;

                        // Pass mark raised from 60% to 80%; use percentage (not raw score)
                        const passedResults = results.filter(result =>
                            isPassingPercentage(Number(result.percentage) || 0),
                        );
                        passRate =
                            (passedResults.length / results.length) * 100;
                    }

                    // Get last activity
                    const lastAttempt = attempts.sort(
                        (a, b) => b.createdAt.getTime() - a.createdAt.getTime(),
                    )[0];
                    lastActivityAt = lastAttempt?.createdAt;
                }
            }

            const result: CourseStatsDto = {
                courseId: id,
                totalTests,
                activeTests,
                totalAttempts,
                uniqueStudents,
                averageScore: Math.round(averageScore * 100) / 100,
                passRate: Math.round(passRate * 100) / 100,
                lastActivityAt,
            };

            // Cache the result with error handling
            try {
                await this.cacheManager.set(
                    cacheKey,
                    result,
                    this.CACHE_TTL.STATS * 1000,
                );
                this.logger.debug(`Cache set for course stats: ${cacheKey}`);
            } catch (error) {
                this.logger.warn(
                    `Cache set failed for key ${cacheKey}:`,
                    error,
                );
            }

            return result;
        });
    }

    /**
     * Scope filters on course alias — matches {@link CourseService.findAll} org/branch behavior.
     * Method 1: includes org-wide courses (NULL branchId) for branch-scoped callers.
     */
    private applyOrgBranchToCourseQuery(
        qb: SelectQueryBuilder<object>,
        alias: string,
        scope?: OrgBranchScope,
    ): void {
        if (scope?.orgId) {
            qb.andWhere(`${alias}.orgId = :scopeOrgId`, {
                scopeOrgId: scope.orgId,
            });
        }
        applyBranchVisibilityToQuery(
            qb,
            alias,
            scope?.branchId,
            'courseDashboard',
        );
    }

    /**
     * Dashboard aggregates for the course management UI (scoped like {@link CourseService.findAll}).
     */
    async getDashboardOverview(
        scope?: OrgBranchScope,
    ): Promise<CourseDashboardOverviewDto> {
        return this.retryService.executeDatabase(async () => {
            const now = new Date();
            const startOfThisMonth = new Date(
                now.getFullYear(),
                now.getMonth(),
                1,
            );
            const startOfPrevMonth = new Date(
                now.getFullYear(),
                now.getMonth() - 1,
                1,
            );
            const endOfPrevMonth = new Date(
                now.getFullYear(),
                now.getMonth(),
                0,
                23,
                59,
                59,
                999,
            );

            const totalCoursesQb = this.courseRepository
                .createQueryBuilder('course')
                .where('course.status = :active', {
                    active: CourseStatus.ACTIVE,
                });
            this.applyOrgBranchToCourseQuery(totalCoursesQb, 'course', scope);
            const totalCourses = await totalCoursesQb.getCount();

            const testsQb = this.testRepository
                .createQueryBuilder('test')
                .innerJoin('test.course', 'course')
                .where('test.isActive = :ta', { ta: true })
                .andWhere('course.status = :cs', {
                    cs: CourseStatus.ACTIVE,
                });
            this.applyOrgBranchToCourseQuery(testsQb, 'course', scope);
            const totalActiveTrainingTests = await testsQb.getCount();

            const learnersQb = this.testAttemptRepository
                .createQueryBuilder('attempt')
                .innerJoin('attempt.test', 'test')
                .innerJoin('test.course', 'course')
                .where('course.status = :cs', {
                    cs: CourseStatus.ACTIVE,
                });
            this.applyOrgBranchToCourseQuery(learnersQb, 'course', scope);
            const rawUniqueLearners = await learnersQb
                .select('COUNT(DISTINCT attempt.userId)', 'cnt')
                .getRawOne<{ cnt: string }>();
            const uniqueLearnersWithAttempts = Number(rawUniqueLearners?.cnt ?? 0);

            const resultsAggQb = this.resultRepository
                .createQueryBuilder('result')
                .innerJoin('result.course', 'course')
                .where('course.status = :cs', {
                    cs: CourseStatus.ACTIVE,
                });
            this.applyOrgBranchToCourseQuery(resultsAggQb, 'course', scope);
            const rawAgg = await resultsAggQb
                .select('AVG(result.percentage)', 'avgPct')
                .addSelect(
                    'SUM(CASE WHEN result.passed = true THEN 1 ELSE 0 END) * 100.0 / NULLIF(COUNT(*), 0)',
                    'passRate',
                )
                .addSelect('COUNT(*)', 'gradedCount')
                .getRawOne<{
                    avgPct: string | null;
                    passRate: string | null;
                    gradedCount: string | null;
                }>();

            const gradedResultsCount = Number(rawAgg?.gradedCount ?? 0);
            const averageScorePercentRaw = Number(rawAgg?.avgPct ?? 0);
            const averagePassRateRaw = Number(rawAgg?.passRate ?? 0);
            const averageScorePercent =
                gradedResultsCount > 0
                    ? Math.round(averageScorePercentRaw * 100) / 100
                    : 0;
            const averagePassRatePercent =
                gradedResultsCount > 0
                    ? Math.round(averagePassRateRaw * 100) / 100
                    : 0;

            const newCoursesThisMonthQb = this.courseRepository
                .createQueryBuilder('course')
                .where('course.status = :active', {
                    active: CourseStatus.ACTIVE,
                })
                .andWhere('course.createdAt >= :startOfThisMonth', {
                    startOfThisMonth,
                });
            this.applyOrgBranchToCourseQuery(
                newCoursesThisMonthQb,
                'course',
                scope,
            );
            const newCoursesThisMonth = await newCoursesThisMonthQb.getCount();

            const newCoursesPrevQb = this.courseRepository
                .createQueryBuilder('course')
                .where('course.status = :active', {
                    active: CourseStatus.ACTIVE,
                })
                .andWhere('course.createdAt >= :startOfPrevMonth', {
                    startOfPrevMonth,
                })
                .andWhere('course.createdAt <= :endOfPrevMonth', {
                    endOfPrevMonth,
                });
            this.applyOrgBranchToCourseQuery(newCoursesPrevQb, 'course', scope);
            const newCoursesPreviousMonth = await newCoursesPrevQb.getCount();

            const newTestsThisMonthQb = this.testRepository
                .createQueryBuilder('test')
                .innerJoin('test.course', 'course')
                .where('test.isActive = :ta', { ta: true })
                .andWhere('course.status = :cs', {
                    cs: CourseStatus.ACTIVE,
                })
                .andWhere('test.createdAt >= :startOfThisMonth', {
                    startOfThisMonth,
                });
            this.applyOrgBranchToCourseQuery(
                newTestsThisMonthQb,
                'course',
                scope,
            );
            const newTestsThisMonth = await newTestsThisMonthQb.getCount();

            const newTestsPrevQb = this.testRepository
                .createQueryBuilder('test')
                .innerJoin('test.course', 'course')
                .where('test.isActive = :ta', { ta: true })
                .andWhere('course.status = :cs', {
                    cs: CourseStatus.ACTIVE,
                })
                .andWhere('test.createdAt >= :startOfPrevMonth', {
                    startOfPrevMonth,
                })
                .andWhere('test.createdAt <= :endOfPrevMonth', {
                    endOfPrevMonth,
                });
            this.applyOrgBranchToCourseQuery(newTestsPrevQb, 'course', scope);
            const newTestsPreviousMonth = await newTestsPrevQb.getCount();

            const learnersThisMonthQb = this.testAttemptRepository
                .createQueryBuilder('attempt')
                .innerJoin('attempt.test', 'test')
                .innerJoin('test.course', 'course')
                .where('course.status = :cs', {
                    cs: CourseStatus.ACTIVE,
                })
                .andWhere('attempt.createdAt >= :startOfThisMonth', {
                    startOfThisMonth,
                });
            this.applyOrgBranchToCourseQuery(
                learnersThisMonthQb,
                'course',
                scope,
            );
            const rawLtm = await learnersThisMonthQb
                .select('COUNT(DISTINCT attempt.userId)', 'cnt')
                .getRawOne<{ cnt: string }>();
            const uniqueLearnersThisMonth = Number(rawLtm?.cnt ?? 0);

            const learnersPrevQb = this.testAttemptRepository
                .createQueryBuilder('attempt')
                .innerJoin('attempt.test', 'test')
                .innerJoin('test.course', 'course')
                .where('course.status = :cs', {
                    cs: CourseStatus.ACTIVE,
                })
                .andWhere('attempt.createdAt >= :startOfPrevMonth', {
                    startOfPrevMonth,
                })
                .andWhere('attempt.createdAt <= :endOfPrevMonth', {
                    endOfPrevMonth,
                });
            this.applyOrgBranchToCourseQuery(learnersPrevQb, 'course', scope);
            const rawLpm = await learnersPrevQb
                .select('COUNT(DISTINCT attempt.userId)', 'cnt')
                .getRawOne<{ cnt: string }>();
            const uniqueLearnersPreviousMonth = Number(rawLpm?.cnt ?? 0);

            return {
                totalCourses,
                totalActiveTrainingTests,
                uniqueLearnersWithAttempts,
                averageScorePercent,
                averagePassRatePercent,
                gradedResultsCount,
                newCoursesThisMonth,
                newCoursesPreviousMonth,
                newTestsThisMonth,
                newTestsPreviousMonth,
                uniqueLearnersThisMonth,
                uniqueLearnersPreviousMonth,
            };
        });
    }

    async validateOwnership(
        courseId: number,
        userId: string,
        scope?: OrgBranchScope,
    ): Promise<void> {
        // Allow manage/update for any non-deleted course (active, inactive, draft).
        // Previously this only matched ACTIVE, so reactivating an inactive course
        // via PATCH update failed with "Course not found" even though the row existed.
        // Soft-deleted courses must use restoreCourse / validateOwnershipWithDeleted.
        // Method 1: branch admins must resolve org-wide courses (NULL branchId) for edits.
        const ownershipQuery = this.courseRepository
            .createQueryBuilder('course')
            .leftJoinAndSelect('course.orgId', 'orgId')
            .leftJoinAndSelect('course.branchId', 'branchId')
            .where('course.courseId = :courseId', { courseId })
            .andWhere('course.status IN (:...statuses)', {
                statuses: [
                    CourseStatus.ACTIVE,
                    CourseStatus.INACTIVE,
                    CourseStatus.DRAFT,
                ],
            });
        if (scope?.orgId) {
            ownershipQuery.andWhere('course.orgId = :orgId', {
                orgId: scope.orgId,
            });
        }
        applyBranchVisibilityToQuery(
            ownershipQuery,
            'course',
            scope?.branchId,
            'courseOwnership',
        );
        const course = await ownershipQuery.getOne();

        if (!course) {
            throw new NotFoundException(`Course with ID ${courseId} not found`);
        }

        // If user is the creator, they always have access
        if (course.createdBy === userId) {
            return;
        }

        // Check if user has elevated permissions (admin or master_admin) within the same organization
        if (scope?.userRole && scope?.orgId) {
            const hasElevatedPermissions =
                scope.userRole === 'master_admin' ||
                scope.userRole === 'admin' ||
                scope.userRole === 'owner';

            if (hasElevatedPermissions) {
                // For elevated users, check if the course belongs to their organization
                const courseOrgId = course.orgId?.id;

                // Brandon users can edit across organizations
                if (scope.userRole === 'master_admin') {
                    return;
                }

                // Admin and owner users can edit within their organization
                if (courseOrgId === scope.orgId) {
                    return;
                }
            }
        }

        throw new ForbiddenException(
            'You are not authorized to modify this course',
        );
    }

    async validateOwnershipWithDeleted(
        courseId: number,
        userId: string,
        scope?: OrgBranchScope,
    ): Promise<void> {
        const course = await this.findByIdWithDeleted(courseId);
        if (!course) {
            throw new NotFoundException(`Course with ID ${courseId} not found`);
        }

        // If user is the creator, they always have access
        if (course.createdBy === userId) {
            return;
        }

        // Check if user has elevated permissions (admin or master_admin) within the same organization
        if (scope?.userRole && scope?.orgId) {
            const hasElevatedPermissions =
                scope.userRole === 'master_admin' ||
                scope.userRole === 'admin' ||
                scope.userRole === 'owner';

            if (hasElevatedPermissions) {
                // For elevated users, check if the course belongs to their organization
                const courseOrgId = course.orgId?.id;

                // Brandon users can edit across organizations
                if (scope.userRole === 'master_admin') {
                    return;
                }

                // Admin and owner users can edit within their organization
                if (courseOrgId === scope.orgId) {
                    return;
                }
            }
        }

        throw new ForbiddenException(
            'You are not authorized to modify this course',
        );
    }

    async findById(id: number): Promise<Course | null> {
        return this.retryService.executeDatabase(async () => {
            // Check cache first
            const cacheKey = this.CACHE_KEYS.COURSE_BY_ID(id);

            try {
                const cachedCourse =
                    await this.cacheManager.get<Course>(cacheKey);

                if (cachedCourse) {
                    this.logger.debug(`Cache hit for course: ${cacheKey}`);
                    return cachedCourse;
                }
            } catch (error) {
                this.logger.warn(
                    `Cache get failed for key ${cacheKey}:`,
                    error,
                );
            }

            const course = await this.courseRepository.findOne({
                where: { courseId: id, status: CourseStatus.ACTIVE },
                relations: [
                    'creator',
                    'orgId',
                    'branchId',
                    'courseMaterials',
                    'courseMaterials.mediaFile',
                    'courseMaterials.creator',
                ],
            });

            if (course) {
                // Cache the result with error handling
                try {
                    await this.cacheManager.set(
                        cacheKey,
                        course,
                        this.CACHE_TTL.COURSE * 1000, // Convert to milliseconds
                    );
                    this.logger.debug(`Cache set for course: ${cacheKey}`);
                } catch (error) {
                    this.logger.warn(
                        `Cache set failed for key ${cacheKey}:`,
                        error,
                    );
                }
            }

            return course;
        });
    }

    async exists(id: number): Promise<boolean> {
        const course = await this.findById(id);
        return !!course;
    }

    async findByOrganization(orgId: string): Promise<Course[]> {
        return this.retryService.executeDatabase(async () => {
            return this.courseRepository.find({
                where: { orgId: { id: orgId }, status: CourseStatus.ACTIVE },
                relations: ['creator', 'orgId', 'branchId'],
            });
        });
    }

    async findByBranch(branchId: string): Promise<Course[]> {
        return this.retryService.executeDatabase(async () => {
            return this.courseRepository.find({
                where: {
                    branchId: { id: branchId },
                    status: CourseStatus.ACTIVE,
                },
                relations: ['creator', 'orgId', 'branchId'],
            });
        });
    }

    // Helper methods for cached counts
    private async getCachedTestCount(courseId: number): Promise<number> {
        const cacheKey = this.CACHE_KEYS.COURSE_TESTS_COUNT(courseId);

        try {
            const cachedCount = await this.cacheManager.get<number>(cacheKey);
            if (cachedCount !== undefined && cachedCount !== null) {
                this.logger.debug(`Cache hit for test count: ${cacheKey}`);
                return cachedCount;
            }
        } catch (error) {
            this.logger.warn(`Cache get failed for key ${cacheKey}:`, error);
        }

        const count = await this.testRepository.count({
            where: { courseId, isActive: true },
        });

        try {
            await this.cacheManager.set(
                cacheKey,
                count,
                this.CACHE_TTL.COUNTS * 1000,
            );
            this.logger.debug(`Cache set for test count: ${cacheKey}`);
        } catch (error) {
            this.logger.warn(`Cache set failed for key ${cacheKey}:`, error);
        }

        return count;
    }

    private async getUserAttemptsByCourseIds(
        userId: string,
        courseIds: number[],
    ): Promise<Map<number, number>> {
        if (courseIds.length === 0) {
            return new Map();
        }

        const rows = await this.testAttemptRepository
            .createQueryBuilder('attempt')
            .innerJoin('attempt.test', 'test')
            .select('test.courseId', 'courseId')
            .addSelect('COUNT(attempt.attemptId)', 'attemptCount')
            .where('attempt.userId = :userId', { userId })
            .andWhere('test.courseId IN (:...courseIds)', { courseIds })
            .groupBy('test.courseId')
            .getRawMany<{ courseId: string; attemptCount: string }>();

        return new Map(
            rows.map(row => [Number(row.courseId), Number(row.attemptCount)]),
        );
    }

    private async getCachedStudentCount(courseId: number): Promise<number> {
        const cacheKey = this.CACHE_KEYS.COURSE_STUDENTS_COUNT(courseId);

        try {
            const cachedCount = await this.cacheManager.get<number>(cacheKey);
            if (cachedCount !== undefined && cachedCount !== null) {
                this.logger.debug(`Cache hit for student count: ${cacheKey}`);
                return cachedCount;
            }
        } catch (error) {
            this.logger.warn(`Cache get failed for key ${cacheKey}:`, error);
        }

        const count = await this.courseRepository.count({
            where: { courseId, status: CourseStatus.ACTIVE },
        });

        try {
            await this.cacheManager.set(
                cacheKey,
                count,
                this.CACHE_TTL.USER_DATA * 1000,
            );
            this.logger.debug(`Cache set for student count: ${cacheKey}`);
        } catch (error) {
            this.logger.warn(`Cache set failed for key ${cacheKey}:`, error);
        }

        return count;
    }

    /**
     * Soft delete a course by setting status to DELETED
     */
    async softDelete(
        courseId: number,
        deletedBy?: string,
    ): Promise<StandardOperationResponse> {
        return this.retryService.executeDatabase(async () => {
            // First check if course exists and is not already deleted
            const course = await this.courseRepository.findOne({
                where: { courseId },
                relations: ['creator', 'orgId', 'branchId'],
            });

            if (!course) {
                throw new NotFoundException(
                    `Course with ID ${courseId} not found`,
                );
            }

            if (course.status === CourseStatus.DELETED) {
                throw new BadRequestException('Course is already deleted');
            }

            // Update status to DELETED
            await this.courseRepository.update(courseId, {
                status: CourseStatus.DELETED,
                deletedBy: { id: deletedBy },
            });

            // Invalidate course cache — use relation .id, not Number(entity), for org/branch scope.
            const { orgId, branchId } = this.resolveOrgBranchIds(
                course.orgId,
                course.branchId,
            );
            await this.invalidateCourseCache(
                courseId,
                course.createdBy,
                orgId,
                branchId,
            );
            await this.invalidateCourseListCachesForCourse(
                course.orgId,
                course.branchId,
            );

            return {
                message: 'Course deleted successfully',
                status: 'success',
                code: 200,
            };
        });
    }

    /**
     * Restore a soft-deleted course by setting status to ACTIVE
     */
    async restoreCourse(
        courseId: number,
        restoredBy?: string,
    ): Promise<StandardOperationResponse> {
        return this.retryService.executeDatabase(async () => {
            // First check if course exists and is deleted
            const course = await this.courseRepository.findOne({
                where: { courseId },
                relations: ['creator', 'orgId', 'branchId'],
            });

            if (!course) {
                throw new NotFoundException(
                    `Course with ID ${courseId} not found`,
                );
            }

            if (course.status !== CourseStatus.DELETED) {
                throw new BadRequestException(
                    'Course is not deleted and cannot be restored',
                );
            }

            // Update status to ACTIVE
            await this.courseRepository.update(courseId, {
                status: CourseStatus.ACTIVE,
                deletedBy: { id: restoredBy },
            });

            // Invalidate course cache — use relation .id, not Number(entity), for org/branch scope.
            const { orgId, branchId } = this.resolveOrgBranchIds(
                course.orgId,
                course.branchId,
            );
            await this.invalidateCourseCache(
                courseId,
                course.createdBy,
                orgId,
                branchId,
            );
            await this.invalidateCourseListCachesForCourse(
                course.orgId,
                course.branchId,
            );

            return {
                message: 'Course restored successfully',
                status: 'success',
                code: 200,
            };
        });
    }

    /**
     * Find all soft-deleted courses (for admin purposes)
     */
    async findDeleted(): Promise<Course[]> {
        return this.retryService.executeDatabase(async () => {
            const courses = await this.courseRepository.find({
                where: { status: CourseStatus.DELETED },
                relations: ['creator', 'orgId', 'branchId', 'courseMaterials'],
            });

            return courses;
        });
    }

    /**
     * Find all courses with any status (for admin purposes)
     */
    async findAllWithDeleted(): Promise<Course[]> {
        return this.retryService.executeDatabase(async () => {
            const courses = await this.courseRepository.find({
                relations: ['creator', 'orgId', 'branchId', 'courseMaterials'],
            });

            return courses;
        });
    }

    /**
     * Aggregates learner completion (Section 1.1) and personal knowledge % (Section 1.2) from tests + results.
     * Does not rely on training_progress averages.
     *
     * @param courseId - Course being evaluated.
     * @param learnerUserId - User whose attempts and results are read.
     */
    async getCourseLearnerProgress(
        courseId: number,
        learnerUserId: string,
    ): Promise<CourseLearnerProgressPayloadDto> {
        return this.retryService.executeDatabase(async () => {
            const courseExists = await this.courseRepository.exist({
                where: { courseId },
            });
            if (!courseExists) {
                throw new NotFoundException(
                    `Course with ID ${courseId} not found`,
                );
            }

            const testsInCourse = await this.testRepository.find({
                where: { courseId, isPersonalPractice: false },
                select: {
                    testId: true,
                    title: true,
                    testType: true,
                    isActive: true,
                    isPersonalPractice: true,
                },
            });
            const courseTestIds = new Set(
                testsInCourse.map(courseTest => courseTest.testId),
            );
            const testMetaById = new Map(
                testsInCourse.map(courseTest => [courseTest.testId, courseTest]),
            );

            const mandatoryExams = testsInCourse.filter(
                courseTest =>
                    courseTest.testType === TestType.EXAM && courseTest.isActive,
            );
            const mandatoryExamIds = mandatoryExams.map(
                courseTest => courseTest.testId,
            );

            let passedMandatoryTestIds = new Set<number>();
            if (mandatoryExamIds.length > 0) {
                const passingRows = await this.resultRepository.find({
                    where: {
                        userId: learnerUserId,
                        courseId,
                        passed: true,
                        testId: In(mandatoryExamIds),
                    },
                    select: { testId: true },
                });
                passedMandatoryTestIds = new Set(
                    passingRows.map(passingRow => passingRow.testId),
                );
            }

            const mandatoryExamItems: MandatoryExamCompletionItemDto[] =
                mandatoryExams.map(mandatoryExam => ({
                    testId: mandatoryExam.testId,
                    title: mandatoryExam.title,
                    everPassed: passedMandatoryTestIds.has(mandatoryExam.testId),
                }));

            const passedMandatoryCount = mandatoryExamIds.filter(id =>
                passedMandatoryTestIds.has(id),
            ).length;

            const mandatoryExamCount = mandatoryExamIds.length;
            const isCourseComplete =
                mandatoryExamCount === 0 ||
                passedMandatoryCount === mandatoryExamCount;

            const resultsDescendingChronological = await this.resultRepository.find(
                {
                    where: { userId: learnerUserId, courseId },
                    order: {
                        calculatedAt: 'DESC',
                        createdAt: 'DESC',
                        resultId: 'DESC',
                    },
                    select: { testId: true, percentage: true },
                },
            );

            const latestPercentageByTestId = new Map<number, number>();
            for (const resultRow of resultsDescendingChronological) {
                if (!latestPercentageByTestId.has(resultRow.testId)) {
                    latestPercentageByTestId.set(
                        resultRow.testId,
                        Number(resultRow.percentage),
                    );
                }
            }

            const testsIncluded: KnowledgeTestContributionDto[] = [];
            for (const [testIdKey, percentageValue] of latestPercentageByTestId) {
                if (!courseTestIds.has(testIdKey)) {
                    continue;
                }
                const testRecord = testMetaById.get(testIdKey);
                if (!testRecord) {
                    continue;
                }
                testsIncluded.push({
                    testId: testIdKey,
                    title: testRecord.title,
                    testType: testRecord.testType,
                    latestPercentage:
                        Math.round(percentageValue * 100) / 100,
                });
            }

            const attemptedTestCount = testsIncluded.length;
            const rawKnowledgeAverage =
                attemptedTestCount > 0
                    ? testsIncluded.reduce(
                          (sum, item) => sum + item.latestPercentage,
                          0,
                      ) / attemptedTestCount
                    : 0;
            const knowledgePercent =
                Math.round(rawKnowledgeAverage * 100) / 100;

            return {
                courseCompletion: {
                    mandatoryExamCount,
                    passedMandatoryCount,
                    isCourseComplete,
                    mandatoryExams: mandatoryExamItems,
                },
                personalKnowledge: {
                    knowledgePercent,
                    attemptedTestCount,
                    testsIncluded,
                },
            };
        });
    }

    /**
     * Find course by ID including deleted courses (for admin purposes)
     */
    async findByIdWithDeleted(id: number): Promise<Course | null> {
        return this.retryService.executeDatabase(async () => {
            const course = await this.courseRepository.findOne({
                where: { courseId: id },
                relations: [
                    'creator',
                    'orgId',
                    'branchId',
                    'courseMaterials',
                    'courseMaterials.mediaFile',
                    'courseMaterials.creator',
                ],
            });

            return course;
        });
    }

    // Legacy methods with deprecation notice - keeping for backward compatibility
    async findAllScoped(
        filters: CourseFilterDto,
        orgId?: string,
        branchId?: string,
    ): Promise<CourseListResponseDto> {
        const scope: OrgBranchScope = {
            userId: '',
            orgId,
            branchId,
        };
        return this.findAll(filters, scope);
    }

    async findOneScoped(
        id: number,
        orgId?: string,
        branchId?: string,
    ): Promise<CourseDetailDto | null> {
        const scope: OrgBranchScope = {
            userId: '',
            orgId,
            branchId,
        };
        return this.findOne(id, scope);
    }

    async createScoped(
        createCourseDto: CreateCourseDto,
        userId: string,
        orgId?: string,
        branchId?: string,
    ): Promise<StandardOperationResponse> {
        const scope: OrgBranchScope = {
            userId,
            orgId,
            branchId,
        };
        return this.create(createCourseDto, scope);
    }
}
