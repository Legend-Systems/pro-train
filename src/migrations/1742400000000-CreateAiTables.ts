import { MigrationInterface, QueryRunner } from 'typeorm';
import { columnExists, tableExists } from '../database/migration-utils';

/**
 * Creates AI jobs/usage/conversation tables and answer grading-assist columns.
 */
export class CreateAiTables1742400000000 implements MigrationInterface {
    name = 'CreateAiTables1742400000000';

    public async up(queryRunner: QueryRunner): Promise<void> {
        if (!(await tableExists(queryRunner, 'ai_jobs'))) {
            await queryRunner.query(`
                CREATE TABLE \`ai_jobs\` (
                    \`jobId\` varchar(36) NOT NULL,
                    \`orgId\` varchar(36) NOT NULL,
                    \`branchId\` varchar(36) NULL,
                    \`userId\` varchar(36) NOT NULL,
                    \`feature\` varchar(64) NOT NULL,
                    \`status\` varchar(32) NOT NULL DEFAULT 'pending',
                    \`inputPayload\` json NOT NULL,
                    \`resultPayload\` json NULL,
                    \`lastError\` text NULL,
                    \`model\` varchar(128) NULL,
                    \`inputTokens\` int NOT NULL DEFAULT 0,
                    \`outputTokens\` int NOT NULL DEFAULT 0,
                    \`createdAt\` datetime(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6),
                    \`updatedAt\` datetime(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6) ON UPDATE CURRENT_TIMESTAMP(6),
                    PRIMARY KEY (\`jobId\`),
                    KEY \`IDX_ai_jobs_status\` (\`status\`),
                    KEY \`IDX_ai_jobs_org\` (\`orgId\`),
                    KEY \`IDX_ai_jobs_feature\` (\`feature\`)
                ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4
            `);
        }

        if (!(await tableExists(queryRunner, 'ai_usage'))) {
            await queryRunner.query(`
                CREATE TABLE \`ai_usage\` (
                    \`usageId\` varchar(36) NOT NULL,
                    \`orgId\` varchar(36) NOT NULL,
                    \`userId\` varchar(36) NULL,
                    \`feature\` varchar(64) NOT NULL,
                    \`model\` varchar(128) NOT NULL,
                    \`inputTokens\` int NOT NULL DEFAULT 0,
                    \`outputTokens\` int NOT NULL DEFAULT 0,
                    \`success\` tinyint NOT NULL DEFAULT 1,
                    \`latencyMs\` int NULL,
                    \`jobId\` varchar(36) NULL,
                    \`createdAt\` datetime(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6),
                    PRIMARY KEY (\`usageId\`),
                    KEY \`IDX_ai_usage_org_created\` (\`orgId\`, \`createdAt\`),
                    KEY \`IDX_ai_usage_feature\` (\`feature\`)
                ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4
            `);
        }

        if (!(await tableExists(queryRunner, 'ai_conversations'))) {
            await queryRunner.query(`
                CREATE TABLE \`ai_conversations\` (
                    \`conversationId\` varchar(36) NOT NULL,
                    \`orgId\` varchar(36) NOT NULL,
                    \`userId\` varchar(36) NOT NULL,
                    \`courseId\` int NULL,
                    \`resultId\` int NULL,
                    \`title\` varchar(255) NULL,
                    \`createdAt\` datetime(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6),
                    \`updatedAt\` datetime(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6) ON UPDATE CURRENT_TIMESTAMP(6),
                    PRIMARY KEY (\`conversationId\`),
                    KEY \`IDX_ai_conversations_org_user\` (\`orgId\`, \`userId\`)
                ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4
            `);
        }

        if (!(await tableExists(queryRunner, 'ai_messages'))) {
            await queryRunner.query(`
                CREATE TABLE \`ai_messages\` (
                    \`messageId\` varchar(36) NOT NULL,
                    \`conversationId\` varchar(36) NOT NULL,
                    \`role\` varchar(16) NOT NULL,
                    \`content\` text NOT NULL,
                    \`createdAt\` datetime(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6),
                    PRIMARY KEY (\`messageId\`),
                    KEY \`IDX_ai_messages_conversation\` (\`conversationId\`)
                ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4
            `);
        }

        if (await tableExists(queryRunner, 'answers')) {
            if (!(await columnExists(queryRunner, 'answers', 'aiSuggestedPoints'))) {
                await queryRunner.query(`
                    ALTER TABLE \`answers\`
                    ADD \`aiSuggestedPoints\` decimal(5,2) NULL
                `);
            }
            if (!(await columnExists(queryRunner, 'answers', 'aiSuggestedFeedback'))) {
                await queryRunner.query(`
                    ALTER TABLE \`answers\`
                    ADD \`aiSuggestedFeedback\` text NULL
                `);
            }
            if (!(await columnExists(queryRunner, 'answers', 'needsAdminReview'))) {
                await queryRunner.query(`
                    ALTER TABLE \`answers\`
                    ADD \`needsAdminReview\` tinyint NOT NULL DEFAULT 0
                `);
            }
        }
    }

    public async down(queryRunner: QueryRunner): Promise<void> {
        if (await tableExists(queryRunner, 'answers')) {
            if (await columnExists(queryRunner, 'answers', 'needsAdminReview')) {
                await queryRunner.query(
                    'ALTER TABLE `answers` DROP COLUMN `needsAdminReview`',
                );
            }
            if (await columnExists(queryRunner, 'answers', 'aiSuggestedFeedback')) {
                await queryRunner.query(
                    'ALTER TABLE `answers` DROP COLUMN `aiSuggestedFeedback`',
                );
            }
            if (await columnExists(queryRunner, 'answers', 'aiSuggestedPoints')) {
                await queryRunner.query(
                    'ALTER TABLE `answers` DROP COLUMN `aiSuggestedPoints`',
                );
            }
        }

        if (await tableExists(queryRunner, 'ai_messages')) {
            await queryRunner.query('DROP TABLE `ai_messages`');
        }
        if (await tableExists(queryRunner, 'ai_conversations')) {
            await queryRunner.query('DROP TABLE `ai_conversations`');
        }
        if (await tableExists(queryRunner, 'ai_usage')) {
            await queryRunner.query('DROP TABLE `ai_usage`');
        }
        if (await tableExists(queryRunner, 'ai_jobs')) {
            await queryRunner.query('DROP TABLE `ai_jobs`');
        }
    }
}
