import {
    Column,
    CreateDateColumn,
    Entity,
    Index,
    PrimaryGeneratedColumn,
} from 'typeorm';
import { AiFeature } from '../ai.constants';

/**
 * Per-call token usage ledger for org quota and reporting.
 */
@Entity('ai_usage')
@Index('IDX_ai_usage_org_created', ['orgId', 'createdAt'])
@Index('IDX_ai_usage_feature', ['feature'])
export class AiUsage {
    @PrimaryGeneratedColumn('uuid')
    usageId: string;

    @Column({ type: 'uuid' })
    orgId: string;

    @Column({ type: 'uuid', nullable: true })
    userId?: string | null;

    @Column({ type: 'varchar', length: 64 })
    feature: AiFeature | string;

    @Column({ type: 'varchar', length: 128 })
    model: string;

    @Column({ type: 'int', default: 0 })
    inputTokens: number;

    @Column({ type: 'int', default: 0 })
    outputTokens: number;

    @Column({ type: 'boolean', default: true })
    success: boolean;

    @Column({ type: 'int', nullable: true })
    latencyMs?: number | null;

    @Column({ type: 'uuid', nullable: true })
    jobId?: string | null;

    @CreateDateColumn()
    createdAt: Date;
}
