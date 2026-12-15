import { Injectable, NotFoundException } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { AiFeature, AiJobStatus } from '../ai.constants';
import { AiJob } from '../entities/ai-job.entity';

export interface CreateAiJobParams {
    readonly orgId: string;
    readonly branchId?: string | null;
    readonly userId: string;
    readonly feature: AiFeature | string;
    readonly inputPayload: Record<string, unknown>;
}

/**
 * CRUD helpers for the ai_jobs observability table.
 */
@Injectable()
export class AiJobService {
    constructor(
        @InjectRepository(AiJob)
        private readonly jobRepository: Repository<AiJob>,
    ) {}

    /**
     * Creates a pending AI job row.
     */
    async create(params: CreateAiJobParams): Promise<AiJob> {
        const job = this.jobRepository.create({
            orgId: params.orgId,
            branchId: params.branchId ?? null,
            userId: params.userId,
            feature: params.feature,
            status: AiJobStatus.PENDING,
            inputPayload: params.inputPayload,
            inputTokens: 0,
            outputTokens: 0,
        });
        return this.jobRepository.save(job);
    }

    /**
     * Marks a job as processing.
     */
    async markProcessing(jobId: string): Promise<AiJob> {
        const job = await this.findById(jobId);
        job.status = AiJobStatus.PROCESSING;
        job.lastError = null;
        return this.jobRepository.save(job);
    }

    /**
     * Marks a job completed with result + token accounting.
     */
    async markCompleted(
        jobId: string,
        params: {
            readonly resultPayload: Record<string, unknown>;
            readonly model?: string | null;
            readonly inputTokens?: number;
            readonly outputTokens?: number;
        },
    ): Promise<AiJob> {
        const job = await this.findById(jobId);
        job.status = AiJobStatus.COMPLETED;
        job.resultPayload = params.resultPayload;
        job.model = params.model ?? job.model ?? null;
        job.inputTokens = params.inputTokens ?? job.inputTokens;
        job.outputTokens = params.outputTokens ?? job.outputTokens;
        job.lastError = null;
        return this.jobRepository.save(job);
    }

    /**
     * Marks a job failed with an error message.
     */
    async markFailed(jobId: string, errorMessage: string): Promise<AiJob> {
        const job = await this.findById(jobId);
        job.status = AiJobStatus.FAILED;
        job.lastError = errorMessage.slice(0, 4000);
        return this.jobRepository.save(job);
    }

    /**
     * Loads a job by id or throws NotFoundException.
     */
    async findById(jobId: string): Promise<AiJob> {
        const job = await this.jobRepository.findOne({ where: { jobId } });
        if (!job) {
            throw new NotFoundException(`AI job ${jobId} not found`);
        }
        return job;
    }

    /**
     * Lists recent jobs for an organisation.
     */
    async listForOrg(orgId: string, limit = 50): Promise<AiJob[]> {
        return this.jobRepository.find({
            where: { orgId },
            order: { createdAt: 'DESC' },
            take: Math.min(Math.max(limit, 1), 200),
        });
    }
}
