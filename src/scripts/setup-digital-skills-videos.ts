import { Logger } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { DataSource, In, type Repository } from 'typeorm';

import { AppModule } from '../app.module';
import { Course } from '../course/entities/course.entity';
import {
    CourseMaterial,
    MaterialStatus,
    MaterialType,
} from '../course-materials/entities/course-material.entity';
import { DIGITAL_SKILLS_COURSE_ID } from '../digital-skills/constants/digital-skills.constant';
import {
    DIGITAL_SKILLS_VIDEO_CATALOGUE,
    digitalSkillsVideoTitle,
} from '../digital-skills/constants/digital-skills-videos.constant';
import { DigitalSkillsPlanService } from '../digital-skills/services/digital-skills-plan.service';
import {
    FileDesignation,
    MediaFile,
    MediaFileStatus,
} from '../media-manager/entities/media-manager.entity';

const VIDEO_SORT_ORDER_START = 200;

/**
 * Production-safe Digital Skills video setup.
 *
 * 1. Creates / links `course_materials` on course 50 for each catalogue video
 *    (matched by media `originalName`, so media IDs may differ per environment).
 * 2. Writes `videoMaterialIds` on existing `digital_skills_assignments` rows.
 *
 * Does NOT:
 * - recreate assignment rows
 * - change expectedDueDate / bookingNotifiedAt / reschedule dates
 * - book remedial tests
 * - send emails
 *
 * Prerequisites (point .env at the target DB first):
 *   yarn typeorm:migration:run
 *   # adds rescheduledStartDate, rescheduledExamEndDate, videoMaterialIds
 *
 * Then:
 *   yarn script:setup-digital-skills-videos
 */
async function bootstrap(): Promise<void> {
    const logger = new Logger('SetupDigitalSkillsVideos');
    const application = await NestFactory.createApplicationContext(AppModule);
    const dataSource = application.get(DataSource);

    try {
        logger.log(
            `Target database: ${process.env.DATABASE_HOST ?? '?'}/${process.env.DATABASE_NAME ?? '?'}`,
        );

        const courseRepository = dataSource.getRepository(Course);
        const materialRepository = dataSource.getRepository(CourseMaterial);
        const mediaRepository = dataSource.getRepository(MediaFile);

        const course = await courseRepository.findOne({
            where: { courseId: DIGITAL_SKILLS_COURSE_ID },
            relations: ['orgId', 'branchId'],
        });
        if (!course) {
            throw new Error(
                `Course ${DIGITAL_SKILLS_COURSE_ID} was not found. Do not create a replacement.`,
            );
        }

        logger.log(
            `Course ${course.courseId} "${course.title}" status=${course.status}`,
        );

        const originalNames = [
            ...new Set(
                DIGITAL_SKILLS_VIDEO_CATALOGUE.map(item => item.originalName),
            ),
        ];
        const mediaByOriginalName = await loadMediaByOriginalName(
            mediaRepository,
            originalNames,
        );

        let createdMaterials = 0;
        let updatedMaterials = 0;
        let unchangedMaterials = 0;
        let missingMedia = 0;

        for (const [index, video] of DIGITAL_SKILLS_VIDEO_CATALOGUE.entries()) {
            const mediaFile = mediaByOriginalName.get(video.originalName);
            if (!mediaFile) {
                missingMedia += 1;
                logger.warn(
                    `No active media file named ${video.originalName}`,
                );
                continue;
            }

            const title = digitalSkillsVideoTitle(video.title);
            let material = await materialRepository.findOne({
                where: {
                    courseId: DIGITAL_SKILLS_COURSE_ID,
                    title,
                },
                relations: ['mediaFile'],
            });

            const description =
                `Training video for ${video.title}. ` +
                `skillKeys:${video.skillKeys.join(',')} ` +
                `originalName:${video.originalName}`;

            if (!material) {
                await materialRepository.save(
                    materialRepository.create({
                        title,
                        description,
                        mediaFile,
                        type: MaterialType.VIDEO,
                        sortOrder: VIDEO_SORT_ORDER_START + index,
                        isActive: true,
                        status: MaterialStatus.ACTIVE,
                        courseId: DIGITAL_SKILLS_COURSE_ID,
                        createdBy: course.createdBy,
                        orgId: course.orgId,
                        branchId: course.branchId,
                    }),
                );
                createdMaterials += 1;
                continue;
            }

            const linkedMediaId = material.mediaFile?.id;
            if (
                linkedMediaId !== mediaFile.id ||
                material.type !== MaterialType.VIDEO ||
                material.description !== description
            ) {
                material.mediaFile = mediaFile;
                material.type = MaterialType.VIDEO;
                material.description = description;
                material.isActive = true;
                material.status = MaterialStatus.ACTIVE;
                await materialRepository.save(material);
                updatedMaterials += 1;
                continue;
            }

            unchangedMaterials += 1;
        }

        logger.log(
            `course_materials on course ${course.courseId}: ` +
                `${createdMaterials} created, ${updatedMaterials} updated, ` +
                `${unchangedMaterials} unchanged, ${missingMedia} missing media`,
        );

        if (missingMedia > 0) {
            throw new Error(
                `${missingMedia} catalogue video(s) have no matching media_files row. ` +
                    'Upload the Excel videos first, then re-run this script.',
            );
        }

        // Only fills videoMaterialIds — never rebooks or emails.
        const planService = application.get(DigitalSkillsPlanService);
        const backfill = await planService.backfillVideoMaterialIds();
        logger.log(
            `digital_skills_assignments videoMaterialIds: ` +
                `${backfill.updatedRowCount} rows updated across ${backfill.userCount} learners`,
        );
    } finally {
        await application.close();
    }
}

/** Prefer course_material designation, then any active file with the same name. */
async function loadMediaByOriginalName(
    mediaRepository: Repository<MediaFile>,
    originalNames: readonly string[],
): Promise<Map<string, MediaFile>> {
    const mediaByOriginalName = new Map<string, MediaFile>();

    const designated = await mediaRepository.find({
        where: {
            originalName: In([...originalNames]),
            designation: FileDesignation.COURSE_MATERIAL,
            isActive: true,
            status: MediaFileStatus.ACTIVE,
        },
        order: { createdAt: 'DESC', id: 'DESC' },
    });
    for (const mediaFile of designated) {
        if (!mediaByOriginalName.has(mediaFile.originalName)) {
            mediaByOriginalName.set(mediaFile.originalName, mediaFile);
        }
    }

    const missingNames = originalNames.filter(
        name => !mediaByOriginalName.has(name),
    );
    if (missingNames.length === 0) {
        return mediaByOriginalName;
    }

    const fallbackFiles = await mediaRepository.find({
        where: {
            originalName: In(missingNames),
            isActive: true,
            status: MediaFileStatus.ACTIVE,
        },
        order: { createdAt: 'DESC', id: 'DESC' },
    });
    for (const mediaFile of fallbackFiles) {
        if (!mediaByOriginalName.has(mediaFile.originalName)) {
            mediaByOriginalName.set(mediaFile.originalName, mediaFile);
        }
    }

    return mediaByOriginalName;
}

bootstrap().catch((error: unknown) => {
    // eslint-disable-next-line no-console
    console.error(error);
    process.exit(1);
});
