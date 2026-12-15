import {
    ForbiddenException,
    Inject,
    Injectable,
} from '@nestjs/common';
import {
    AI_PROVIDER_TOKEN,
    AiFeature,
} from '../ai.constants';
import type { AiProvider } from '../providers/ai-provider.interface';
import {
    AT_RISK_INTERVENTION_SCHEMA,
    REPORT_NARRATIVE_SCHEMA,
} from '../schemas/ai-json-schemas';
import { AiFeatureFlagsService } from './ai-feature-flags.service';
import { AiUsageService } from './ai-usage.service';

export interface ReportOverviewAggregates {
    readonly averageKnowledgeScore?: number;
    readonly overallPassRate?: number;
    readonly totalResults?: number;
    readonly activeLearners?: number;
    readonly atRiskUserCount?: number;
    readonly highPotentialUserCount?: number;
    readonly hardestTests?: Array<{ testTitle: string; passRate?: number }>;
    readonly keyAreas?: Array<{ title: string }>;
    readonly [key: string]: unknown;
}

export interface AtRiskUserInput {
    readonly userId: string;
    readonly firstName?: string;
    readonly lastName?: string;
    readonly averageScore?: number;
    readonly improvementDelta?: number;
    readonly resultsCount?: number;
    readonly riskReasons: string[];
}

/**
 * Narrative insights for admin reporting surfaces.
 */
@Injectable()
export class AiInsightsService {
    constructor(
        @Inject(AI_PROVIDER_TOKEN)
        private readonly aiProvider: AiProvider,
        private readonly featureFlags: AiFeatureFlagsService,
        private readonly usageService: AiUsageService,
    ) {}

    /**
     * Summarises org overview aggregates into a short narrative.
     */
    async summariseReport(params: {
        readonly orgId: string;
        readonly userId: string;
        readonly overview: ReportOverviewAggregates;
    }): Promise<{ narrative: string; highlights: string[] }> {
        await this.assertEnabled(params.orgId);
        await this.usageService.assertWithinQuota(params.orgId);
        const started = Date.now();

        const result = await this.aiProvider.generateStructured<{
            narrative: string;
            highlights: string[];
        }>({
            system: `You write concise enterprise L&D report narratives for ProTrain admins.
Stay factual, avoid speculation, and highlight actionable themes.
When overview.activeLearnerNames is present, name those learners whenever you mention the active-learner count. Use a compact comma-separated list. Never invent names. If the list is longer than 25 names, list the first 25 and say how many others remain.
Add a highlight bullet that lists the active learners by name.`,
            user: JSON.stringify(params.overview),
            schema: REPORT_NARRATIVE_SCHEMA,
            schemaName: 'report_narrative',
        });

        await this.usageService.logUsage({
            orgId: params.orgId,
            userId: params.userId,
            feature: AiFeature.INSIGHTS,
            model: result.model,
            inputTokens: result.inputTokens,
            outputTokens: result.outputTokens,
            success: true,
            latencyMs: Date.now() - started,
        });

        return {
            narrative: result.output.narrative,
            highlights: result.output.highlights ?? [],
        };
    }

    /**
     * Suggests an intervention plan for one at-risk learner row.
     */
    async suggestAtRiskIntervention(params: {
        readonly orgId: string;
        readonly userId: string;
        readonly learner: AtRiskUserInput;
    }): Promise<{ intervention: string; suggestedActions: string[] }> {
        await this.assertEnabled(params.orgId);
        await this.usageService.assertWithinQuota(params.orgId);
        const started = Date.now();

        const result = await this.aiProvider.generateStructured<{
            intervention: string;
            suggestedActions: string[];
        }>({
            system: `You coach workplace learning managers.
Propose practical, respectful interventions for at-risk learners.
Do not invent HR actions outside training support.`,
            user: JSON.stringify(params.learner),
            schema: AT_RISK_INTERVENTION_SCHEMA,
            schemaName: 'at_risk_intervention',
        });

        await this.usageService.logUsage({
            orgId: params.orgId,
            userId: params.userId,
            feature: AiFeature.INSIGHTS,
            model: result.model,
            inputTokens: result.inputTokens,
            outputTokens: result.outputTokens,
            success: true,
            latencyMs: Date.now() - started,
        });

        return {
            intervention: result.output.intervention,
            suggestedActions: result.output.suggestedActions ?? [],
        };
    }

    private async assertEnabled(orgId: string): Promise<void> {
        const enabled = await this.featureFlags.isEnabled(
            orgId,
            AiFeature.INSIGHTS,
        );
        if (!enabled) {
            throw new ForbiddenException(
                'AI insights are disabled for this organisation.',
            );
        }
    }
}
