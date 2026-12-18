import { MigrationInterface, QueryRunner } from 'typeorm';
import { columnExists } from '../database/migration-utils';

/**
 * Adds owner-scoped personal practice metadata on `tests`.
 * Practice quizzes are training tests owned by one learner, not a new testType.
 */
export class AddPersonalPracticeTestColumns1742600000000
    implements MigrationInterface
{
    name = 'AddPersonalPracticeTestColumns1742600000000';

    public async up(queryRunner: QueryRunner): Promise<void> {
        if (!(await columnExists(queryRunner, 'tests', 'isPersonalPractice'))) {
            await queryRunner.query(`
                ALTER TABLE \`tests\`
                ADD \`isPersonalPractice\` tinyint NOT NULL DEFAULT 0
            `);
        }

        if (!(await columnExists(queryRunner, 'tests', 'ownerUserId'))) {
            await queryRunner.query(`
                ALTER TABLE \`tests\`
                ADD \`ownerUserId\` varchar(36) NULL
            `);
        }

        if (!(await columnExists(queryRunner, 'tests', 'sourceTestId'))) {
            await queryRunner.query(`
                ALTER TABLE \`tests\`
                ADD \`sourceTestId\` int NULL
            `);
        }

        await queryRunner.query(`
            CREATE INDEX \`IDX_tests_isPersonalPractice\`
            ON \`tests\` (\`isPersonalPractice\`)
        `);
        await queryRunner.query(`
            CREATE INDEX \`IDX_tests_ownerUserId\`
            ON \`tests\` (\`ownerUserId\`)
        `);
        await queryRunner.query(`
            CREATE INDEX \`IDX_tests_sourceTestId\`
            ON \`tests\` (\`sourceTestId\`)
        `);
        await queryRunner.query(`
            CREATE INDEX \`IDX_tests_owner_source_practice\`
            ON \`tests\` (\`ownerUserId\`, \`sourceTestId\`)
        `);

        await queryRunner.query(`
            ALTER TABLE \`tests\`
            ADD CONSTRAINT \`FK_tests_ownerUserId\`
            FOREIGN KEY (\`ownerUserId\`) REFERENCES \`users\`(\`id\`)
            ON DELETE SET NULL ON UPDATE NO ACTION
        `);
        await queryRunner.query(`
            ALTER TABLE \`tests\`
            ADD CONSTRAINT \`FK_tests_sourceTestId\`
            FOREIGN KEY (\`sourceTestId\`) REFERENCES \`tests\`(\`testId\`)
            ON DELETE SET NULL ON UPDATE NO ACTION
        `);
    }

    public async down(queryRunner: QueryRunner): Promise<void> {
        await queryRunner.query(`
            ALTER TABLE \`tests\` DROP FOREIGN KEY \`FK_tests_sourceTestId\`
        `);
        await queryRunner.query(`
            ALTER TABLE \`tests\` DROP FOREIGN KEY \`FK_tests_ownerUserId\`
        `);
        await queryRunner.query(`
            DROP INDEX \`IDX_tests_owner_source_practice\` ON \`tests\`
        `);
        await queryRunner.query(`
            DROP INDEX \`IDX_tests_sourceTestId\` ON \`tests\`
        `);
        await queryRunner.query(`
            DROP INDEX \`IDX_tests_ownerUserId\` ON \`tests\`
        `);
        await queryRunner.query(`
            DROP INDEX \`IDX_tests_isPersonalPractice\` ON \`tests\`
        `);

        if (await columnExists(queryRunner, 'tests', 'sourceTestId')) {
            await queryRunner.query(`
                ALTER TABLE \`tests\` DROP COLUMN \`sourceTestId\`
            `);
        }
        if (await columnExists(queryRunner, 'tests', 'ownerUserId')) {
            await queryRunner.query(`
                ALTER TABLE \`tests\` DROP COLUMN \`ownerUserId\`
            `);
        }
        if (await columnExists(queryRunner, 'tests', 'isPersonalPractice')) {
            await queryRunner.query(`
                ALTER TABLE \`tests\` DROP COLUMN \`isPersonalPractice\`
            `);
        }
    }
}
