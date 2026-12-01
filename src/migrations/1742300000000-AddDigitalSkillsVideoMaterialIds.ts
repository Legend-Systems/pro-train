import { MigrationInterface, QueryRunner } from 'typeorm';

import { columnExists, tableExists } from '../database/migration-utils';

/**
 * Stores extra course-material IDs (Excel / Word / Explorer videos) on a
 * Digital Skills assignment without colliding with the unique skillKey row.
 *
 * Idempotent — safe to run on production when videoMaterialIds is still missing.
 * Course material rows are created by yarn script:setup-digital-skills-videos
 * (data backfill, not this schema migration).
 */
export class AddDigitalSkillsVideoMaterialIds1742300000000
    implements MigrationInterface
{
    name = 'AddDigitalSkillsVideoMaterialIds1742300000000';

    public async up(queryRunner: QueryRunner): Promise<void> {
        if (!(await tableExists(queryRunner, 'digital_skills_assignments'))) {
            return;
        }

        if (
            !(await columnExists(
                queryRunner,
                'digital_skills_assignments',
                'videoMaterialIds',
            ))
        ) {
            await queryRunner.query(`
                ALTER TABLE \`digital_skills_assignments\`
                ADD \`videoMaterialIds\` json NULL
            `);
        }
    }

    public async down(queryRunner: QueryRunner): Promise<void> {
        if (!(await tableExists(queryRunner, 'digital_skills_assignments'))) {
            return;
        }

        if (
            await columnExists(
                queryRunner,
                'digital_skills_assignments',
                'videoMaterialIds',
            )
        ) {
            await queryRunner.query(`
                ALTER TABLE \`digital_skills_assignments\`
                DROP COLUMN \`videoMaterialIds\`
            `);
        }
    }
}
