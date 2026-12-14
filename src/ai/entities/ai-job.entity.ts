import {
    Column,
    CreateDateColumn,
    Entity,
    Index,
    PrimaryGeneratedColumn,
    UpdateDateColumn,
} from 'typeorm';
import { AiFeature, AiJobStatus } from '../ai.constants';

/**
 * Tracks async / long-running AI work for admin observability.
 */
@Entity('ai_jobs')
@Index('IDX_ai_jobs_status', ['status'])
@Index('IDX_ai_jobs_org', ['orgId'])
@Index('IDX_ai_jobs_feature', ['feature'])
export class AiJob {
    @PrimaryGeneratedColumn('uuid')
    jobId: string;

    @Column({ type: 'uuid' })
    orgId: string;

    @Column({ type: 'uuid', nullable: true })
    branchId?: string | null;

    @Column({ type: 'uuid' })
    userId: string;

    @Column({ type: 'varchar', length: 64 })
    feature: AiFeature | string;

    @Column({ type: 'varchar', length: 32, default: AiJobStatus.PENDING })
    status: AiJobStatus | string;

    @Column({ type: 'json' })
    inputPayload: Record<string, unknown>;

    @Column({ type: 'json', nullable: true })
    resultPayload?: Record<string, unknown> | null;

    @Column({ type: 'text', nullable: true })
    lastError?: string | null;

    @Column({ type: 'varchar', length: 128, nullable: true })
    model?: string | null;

    @Column({ type: 'int', default: 0 })
    inputTokens: number;

    @Column({ type: 'int', default: 0 })
    outputTokens: number;

    @CreateDateColumn()
    createdAt: Date;

    @UpdateDateColumn()
    updatedAt: Date;
}
