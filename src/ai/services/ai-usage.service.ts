import {
    ForbiddenException,
    Injectable,
    Logger,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { InjectRepository } from '@nestjs/typeorm';
import { Between, Repository } from 'typeorm';
import {
    AI_DEFAULT_ORG_MONTHLY_TOKEN_CAP,
    AiFeature,
} from '../ai.constants';
import { AiUsage } from '../entities/ai-usage.entity';

export interface LogAiUsageParams {
    readonly orgId: string;
    readonly userId?: string | null;
    readonly feature: AiFeature | string;
    readonly model: string;
    readonly inputTokens: number;
    readonly outputTokens: number;
    readonly success: boolean;
    readonly latencyMs?: number | null;
    readonly jobId?: string | null;
}

/**
 * Persists AI token usage and enforces org monthly caps.
 */
@Injectable()
export class AiUsageService {
    private readonly logger = new Logger(AiUsageService.name);

    constructor(
        @InjectRepository(AiUsage)
        private readonly usageRepository: Repository<AiUsage>,
        private readonly configService: ConfigService,
    ) {}

    /**
     * Writes one usage ledger row.
     */
    async logUsage(params: LogAiUsageParams): Promise<AiUsage> {
        const row = this.usageRepository.create({
            orgId: params.orgId,
            userId: params.userId ?? null,
            feature: params.feature,
            model: params.model,
            inputTokens: params.inputTokens,
            outputTokens: params.outputTokens,
            success: params.success,
            latencyMs: params.latencyMs ?? null,
            jobId: params.jobId ?? null,
        });
        return this.usageRepository.save(row);
    }

    /**
     * Sums input+output tokens for the current UTC calendar month.
     */
    async getOrgMonthlyTokens(orgId: string): Promise<number> {
        const { start, end } = this.getUtcMonthBounds(new Date());
        const rows = await this.usageRepository.find({
            where: {
                orgId,
                createdAt: Between(start, end),
                success: true,
            },
            select: ['inputTokens', 'outputTokens'],
        });

        return rows.reduce(
            (sum, row) => sum + (row.inputTokens ?? 0) + (row.outputTokens ?? 0),
            0,
        );
    }

    /**
     * Throws when the org has exhausted its monthly token budget.
     */
    async assertWithinQuota(orgId: string): Promise<void> {
        const cap = this.resolveMonthlyCap();
        if (cap <= 0) {
            return;
        }

        const used = await this.getOrgMonthlyTokens(orgId);
        if (used >= cap) {
            this.logger.warn(
                `AI quota exceeded for org ${orgId}: used=${used} cap=${cap}`,
            );
            throw new ForbiddenException(
                'AI monthly token quota exceeded for this organisation.',
            );
        }
    }

    /**
     * Returns usage rows for admin dashboards.
     */
    async listForOrg(
        orgId: string,
        limit = 50,
    ): Promise<AiUsage[]> {
        return this.usageRepository.find({
            where: { orgId },
            order: { createdAt: 'DESC' },
            take: Math.min(Math.max(limit, 1), 200),
        });
    }

    private resolveMonthlyCap(): number {
        const raw = this.configService.get<string | number>(
            'AI_ORG_MONTHLY_TOKEN_CAP',
        );
        if (raw === undefined || raw === null || raw === '') {
            return AI_DEFAULT_ORG_MONTHLY_TOKEN_CAP;
        }
        const parsed = Number(raw);
        return Number.isFinite(parsed) ? parsed : AI_DEFAULT_ORG_MONTHLY_TOKEN_CAP;
    }

    private getUtcMonthBounds(now: Date): { start: Date; end: Date } {
        const start = new Date(
            Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1, 0, 0, 0, 0),
        );
        const end = new Date(
            Date.UTC(
                now.getUTCFullYear(),
                now.getUTCMonth() + 1,
                0,
                23,
                59,
                59,
                999,
            ),
        );
        return { start, end };
    }
}
