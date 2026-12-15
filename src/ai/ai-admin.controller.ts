import {
    BadRequestException,
    Body,
    Controller,
    DefaultValuePipe,
    Get,
    ParseIntPipe,
    Post,
    Query,
    UseGuards,
} from '@nestjs/common';
import {
    ApiBearerAuth,
    ApiOperation,
    ApiQuery,
    ApiTags,
} from '@nestjs/swagger';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { OrgRoleGuard } from '../auth/guards/org-role.guard';
import { OwnerOrAdmin } from '../auth/decorators/org-roles.decorator';
import {
    OrgBranchScope,
} from '../auth/decorators/org-branch-scope.decorator';
import type { OrgBranchScope as OrgBranchScopeType } from '../auth/decorators/org-branch-scope.decorator';
import { StandardResponse } from '../common/types/standard-response.type';
import {
    AcceptGradeSuggestionDto,
    AtRiskInterventionDto,
    DocumentExtractDto,
    GenerateExplanationsDto,
    GenerateQuestionsDto,
    QualityReviewDto,
    ReportNarrativeDto,
    TranslationPostEditDto,
} from './dto/ai-admin.dto';
import { AiDocumentParseService } from './services/ai-document-parse.service';
import { AiGenerationService } from './services/ai-generation.service';
import { AiGradingService } from './services/ai-grading.service';
import { AiInsightsService } from './services/ai-insights.service';
import { AiJobService } from './services/ai-job.service';
import { AiTranslationPostEditService } from './services/ai-translation-post-edit.service';
import { AiUsageService } from './services/ai-usage.service';

/**
 * Owner/Admin AI tooling: generation, grading assist, insights, usage.
 */
@ApiTags('AI Admin')
@Controller('admin/ai')
@UseGuards(JwtAuthGuard, OrgRoleGuard)
@OwnerOrAdmin()
@ApiBearerAuth('JWT-auth')
export class AiAdminController {
    constructor(
        private readonly generationService: AiGenerationService,
        private readonly documentParseService: AiDocumentParseService,
        private readonly insightsService: AiInsightsService,
        private readonly gradingService: AiGradingService,
        private readonly usageService: AiUsageService,
        private readonly jobService: AiJobService,
        private readonly translationPostEditService: AiTranslationPostEditService,
    ) {}

    @Post('generate-questions')
    @ApiOperation({ summary: 'Generate draft assessment questions' })
    async generateQuestions(
        @OrgBranchScope() scope: OrgBranchScopeType,
        @Body() dto: GenerateQuestionsDto,
    ): Promise<StandardResponse<unknown>> {
        const orgId = this.requireOrgId(scope);
        const data = await this.generationService.generateQuestions({
            orgId,
            branchId: scope.branchId,
            userId: scope.userId,
            prompt: dto.prompt,
            materialIds: dto.materialIds,
            count: dto.count,
        });
        return {
            success: true,
            message: 'Draft questions generated',
            data,
        };
    }

    @Post('generate-explanations')
    @ApiOperation({ summary: 'Generate draft explanations for a test' })
    async generateExplanations(
        @OrgBranchScope() scope: OrgBranchScopeType,
        @Body() dto: GenerateExplanationsDto,
    ): Promise<StandardResponse<unknown>> {
        const orgId = this.requireOrgId(scope);
        const data = await this.generationService.generateExplanationsForTest({
            orgId,
            branchId: scope.branchId,
            userId: scope.userId,
            testId: dto.testId,
        });
        return {
            success: true,
            message: 'Draft explanations generated',
            data,
        };
    }

    @Post('document-extract')
    @ApiOperation({ summary: 'Extract questions from raw document text via AI' })
    async documentExtract(
        @OrgBranchScope() scope: OrgBranchScopeType,
        @Body() dto: DocumentExtractDto,
    ): Promise<StandardResponse<unknown>> {
        const orgId = this.requireOrgId(scope);
        const data = await this.documentParseService.extractQuestionsFromText({
            orgId,
            userId: scope.userId,
            rawText: dto.rawText,
        });
        return {
            success: true,
            message: `Extracted ${data.questions.length} questions`,
            data,
        };
    }

    @Post('report-narrative')
    @ApiOperation({ summary: 'Summarise report overview aggregates' })
    async reportNarrative(
        @OrgBranchScope() scope: OrgBranchScopeType,
        @Body() dto: ReportNarrativeDto,
    ): Promise<StandardResponse<unknown>> {
        const orgId = this.requireOrgId(scope);
        const data = await this.insightsService.summariseReport({
            orgId,
            userId: scope.userId,
            overview: dto.overview,
        });
        return {
            success: true,
            message: 'Report narrative generated',
            data,
        };
    }

    @Post('at-risk-intervention')
    @ApiOperation({ summary: 'Suggest an intervention for an at-risk learner' })
    async atRiskIntervention(
        @OrgBranchScope() scope: OrgBranchScopeType,
        @Body() dto: AtRiskInterventionDto,
    ): Promise<StandardResponse<unknown>> {
        const orgId = this.requireOrgId(scope);
        const data = await this.insightsService.suggestAtRiskIntervention({
            orgId,
            userId: scope.userId,
            learner: dto,
        });
        return {
            success: true,
            message: 'Intervention suggestion generated',
            data,
        };
    }

    @Get('usage')
    @ApiOperation({ summary: 'List recent AI usage for the organisation' })
    @ApiQuery({ name: 'limit', required: false })
    async getUsage(
        @OrgBranchScope() scope: OrgBranchScopeType,
        @Query('limit', new DefaultValuePipe(50), ParseIntPipe) limit: number,
    ): Promise<StandardResponse<unknown>> {
        const orgId = this.requireOrgId(scope);
        const [rows, monthlyTokens] = await Promise.all([
            this.usageService.listForOrg(orgId, limit),
            this.usageService.getOrgMonthlyTokens(orgId),
        ]);
        return {
            success: true,
            message: 'AI usage retrieved',
            data: { monthlyTokens, rows },
        };
    }

    @Get('jobs')
    @ApiOperation({ summary: 'List recent AI jobs for the organisation' })
    @ApiQuery({ name: 'limit', required: false })
    async getJobs(
        @OrgBranchScope() scope: OrgBranchScopeType,
        @Query('limit', new DefaultValuePipe(50), ParseIntPipe) limit: number,
    ): Promise<StandardResponse<unknown>> {
        const orgId = this.requireOrgId(scope);
        const data = await this.jobService.listForOrg(orgId, limit);
        return {
            success: true,
            message: 'AI jobs retrieved',
            data,
        };
    }

    @Post('quality-review')
    @ApiOperation({ summary: 'Run an AI quality review on draft questions' })
    async qualityReview(
        @OrgBranchScope() scope: OrgBranchScopeType,
        @Body() dto: QualityReviewDto,
    ): Promise<StandardResponse<unknown>> {
        const orgId = this.requireOrgId(scope);
        const data = await this.generationService.qualityReview(
            orgId,
            scope.userId,
            scope.branchId,
            dto.questions,
        );
        return {
            success: true,
            message: 'Quality review completed',
            data,
        };
    }

    @Post('accept-grade-suggestion')
    @ApiOperation({
        summary:
            'Accept or discard an AI grade suggestion for an open-ended answer',
    })
    async acceptGradeSuggestion(
        @OrgBranchScope() scope: OrgBranchScopeType,
        @Body() dto: AcceptGradeSuggestionDto,
    ): Promise<StandardResponse<unknown>> {
        const orgId = this.requireOrgId(scope);
        const data = await this.gradingService.applyGradeSuggestion({
            orgId,
            userId: scope.userId,
            branchId: scope.branchId,
            answerId: dto.answerId,
            accept: dto.accept,
            pointsAwarded: dto.pointsAwarded,
            feedback: dto.feedback,
        });
        return {
            success: true,
            message: dto.accept
                ? 'Grade suggestion applied'
                : 'Grade suggestion discarded',
            data,
        };
    }

    @Post('translation-post-edit')
    @ApiOperation({
        summary:
            'Improve or simplify training text (does not replace Google Translate)',
    })
    async translationPostEdit(
        @OrgBranchScope() scope: OrgBranchScopeType,
        @Body() dto: TranslationPostEditDto,
    ): Promise<StandardResponse<unknown>> {
        const orgId = this.requireOrgId(scope);
        const data = await this.translationPostEditService.rewrite({
            orgId,
            userId: scope.userId,
            text: dto.text,
            locale: dto.locale,
            mode: dto.mode,
        });
        return {
            success: true,
            message: 'Translation post-edit completed',
            data,
        };
    }

    private requireOrgId(scope: OrgBranchScopeType): string {
        if (!scope.orgId) {
            throw new BadRequestException('Organisation context is required');
        }
        return scope.orgId;
    }
}
