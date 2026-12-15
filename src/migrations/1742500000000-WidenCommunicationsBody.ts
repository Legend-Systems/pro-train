import { MigrationInterface, QueryRunner } from 'typeorm';
import { columnExists } from '../database/migration-utils';

/**
 * Exam reminder HTML inlines branding images as data URIs, which exceeds
 * MySQL TEXT (64KB) and fails with "Data too long for column 'body'".
 */
export class WidenCommunicationsBody1742500000000 implements MigrationInterface {
    name = 'WidenCommunicationsBody1742500000000';

    public async up(queryRunner: QueryRunner): Promise<void> {
        if (await columnExists(queryRunner, 'communications', 'body')) {
            await queryRunner.query(`
                ALTER TABLE \`communications\`
                MODIFY COLUMN \`body\` MEDIUMTEXT NOT NULL
            `);
        }

        if (await columnExists(queryRunner, 'communications', 'plainTextBody')) {
            await queryRunner.query(`
                ALTER TABLE \`communications\`
                MODIFY COLUMN \`plainTextBody\` MEDIUMTEXT NULL
            `);
        }
    }

    public async down(queryRunner: QueryRunner): Promise<void> {
        if (await columnExists(queryRunner, 'communications', 'plainTextBody')) {
            await queryRunner.query(`
                ALTER TABLE \`communications\`
                MODIFY COLUMN \`plainTextBody\` TEXT NULL
            `);
        }

        if (await columnExists(queryRunner, 'communications', 'body')) {
            await queryRunner.query(`
                ALTER TABLE \`communications\`
                MODIFY COLUMN \`body\` TEXT NOT NULL
            `);
        }
    }
}
