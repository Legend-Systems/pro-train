import { Injectable, Logger, NotFoundException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { Organization } from '../../org/entities/org.entity';
import { AiFeature } from '../ai.constants';

/** Org white-label AI feature toggles. */
export interface AiOrgFeatureFlags {
    readonly explanations: boolean;
    readonly generation: boolean;
    readonly gradingAssist: boolean;
    readonly tutor: boolean;
    readonly personalisation: boolean;
    readonly insights: boolean;
    readonly practice: boolean;
    readonly documentParse: boolean;
}

const FEATURE_FLAG_KEY: Record<AiFeature, keyof AiOrgFeatureFlags | null> = {
    [AiFeature.EXPLANATION]: 'explanations',
    [AiFeature.GENERATION]: 'generation',
    [AiFeature.GRADING]: 'gradingAssist',
    [AiFeature.TUTOR]: 'tutor',
    [AiFeature.PERSONALISATION]: 'personalisation',
    [AiFeature.INSIGHTS]: 'insights',
    [AiFeature.PRACTICE]: 'practice',
    [AiFeature.DOCUMENT_PARSE]: 'documentParse',
    [AiFeature.QUALITY_REVIEW]: 'generation',
    [AiFeature.TRANSLATION_POST_EDIT]: 'generation',
};

/**
 * Resolves per-organisation AI feature flags from whiteLabelingConfig.ai.
 */
@Injectable()
export class AiFeatureFlagsService {
    private readonly logger = new Logger(AiFeatureFlagsService.name);

    constructor(
        @InjectRepository(Organization)
        private readonly organizationRepository: Repository<Organization>,
        private readonly configService: ConfigService,
    ) {}

    /**
     * Returns whether a feature is enabled for the given organisation.
     */
    async isEnabled(orgId: string, feature: AiFeature): Promise<boolean> {
        const flags = await this.getFlags(orgId);
        const key = FEATURE_FLAG_KEY[feature];
        if (!key) {
            return false;
        }
        return flags[key];
    }

    /**
     * Loads merged AI flags for an organisation (defaults all false unless
     * AI_FEATURES_DEFAULT_ENABLED=true).
     */
    async getFlags(orgId: string): Promise<AiOrgFeatureFlags> {
        const org = await this.organizationRepository.findOne({
            where: { id: orgId },
        });
        if (!org) {
            throw new NotFoundException(`Organisation ${orgId} not found`);
        }

        const defaultsEnabled = this.isDefaultEnabled();
        const configured = org.whiteLabelingConfig?.ai ?? {};

        const flags: AiOrgFeatureFlags = {
            explanations: configured.explanations ?? defaultsEnabled,
            generation: configured.generation ?? defaultsEnabled,
            gradingAssist: configured.gradingAssist ?? defaultsEnabled,
            tutor: configured.tutor ?? defaultsEnabled,
            personalisation: configured.personalisation ?? defaultsEnabled,
            insights: configured.insights ?? defaultsEnabled,
            practice: configured.practice ?? defaultsEnabled,
            documentParse: configured.documentParse ?? defaultsEnabled,
        };

        this.logger.debug(
            `AI flags for org ${orgId}: ${JSON.stringify(flags)}`,
        );
        return flags;
    }

    private isDefaultEnabled(): boolean {
        const raw = (
            this.configService.get<string>('AI_FEATURES_DEFAULT_ENABLED') ??
            'false'
        )
            .toString()
            .toLowerCase();
        return raw === 'true' || raw === '1';
    }
}
