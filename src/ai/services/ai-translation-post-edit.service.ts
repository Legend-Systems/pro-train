import {
    ForbiddenException,
    Inject,
    Injectable,
    Logger,
} from '@nestjs/common';
import {
    AI_PROVIDER_TOKEN,
    AiFeature,
} from '../ai.constants';
import type { AiProvider } from '../providers/ai-provider.interface';
import { AiFeatureFlagsService } from './ai-feature-flags.service';
import { AiUsageService } from './ai-usage.service';

export type TranslationPostEditMode = 'post_edit' | 'simplify';

/**
 * Optional OpenAI post-edit / plain-language rewrite for training copy.
 * Does not replace Google Cloud Translation — use after MT or on English source.
 */
@Injectable()
export class AiTranslationPostEditService {
    private readonly logger = new Logger(AiTranslationPostEditService.name);

    constructor(
        @Inject(AI_PROVIDER_TOKEN)
        private readonly aiProvider: AiProvider,
        private readonly featureFlags: AiFeatureFlagsService,
        private readonly usageService: AiUsageService,
    ) {}

    /**
     * Rewrites text for fluency (post_edit) or lower reading level (simplify).
     */
    async rewrite(params: {
        readonly orgId: string;
        readonly userId: string;
        readonly text: string;
        readonly locale?: string;
        readonly mode?: TranslationPostEditMode;
    }): Promise<{
        rewrittenText: string;
        locale: string;
        mode: TranslationPostEditMode;
    }> {
        const enabled = await this.featureFlags.isEnabled(
            params.orgId,
            AiFeature.TRANSLATION_POST_EDIT,
        );
        if (!enabled) {
            throw new ForbiddenException(
                'AI translation post-edit is disabled for this organisation.',
            );
        }

        await this.usageService.assertWithinQuota(params.orgId);

        const locale = params.locale?.trim() || 'pt-PT';
        const mode: TranslationPostEditMode =
            params.mode === 'simplify' ? 'simplify' : 'post_edit';
        const started = Date.now();

        const system =
            mode === 'simplify'
                ? `You rewrite workplace training text in ${locale} into plain language for mixed-literacy adult learners. Keep meaning exact. Do not invent policy. Return only the rewritten text.`
                : `You post-edit workplace training text in ${locale} for natural, professional fluency. Keep meaning exact. Prefer European Portuguese (pt-PT) spelling when locale is pt-PT. Return only the rewritten text.`;

        const result = await this.aiProvider.generateText({
            system,
            user: params.text,
        });

        await this.usageService.logUsage({
            orgId: params.orgId,
            userId: params.userId,
            feature: AiFeature.TRANSLATION_POST_EDIT,
            model: result.model,
            inputTokens: result.inputTokens,
            outputTokens: result.outputTokens,
            success: true,
            latencyMs: Date.now() - started,
        });

        this.logger.debug(
            `translation post-edit mode=${mode} locale=${locale} org=${params.orgId}`,
        );

        return {
            rewrittenText: result.text.trim(),
            locale,
            mode,
        };
    }
}
