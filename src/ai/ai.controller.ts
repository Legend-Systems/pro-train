import {
    BadRequestException,
    Body,
    Controller,
    Get,
    Post,
    UseGuards,
} from '@nestjs/common';
import {
    ApiBearerAuth,
    ApiOperation,
    ApiTags,
} from '@nestjs/swagger';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { OrgRoleGuard } from '../auth/guards/org-role.guard';
import {
    AnyRole,
} from '../auth/decorators/org-roles.decorator';
import {
    OrgBranchScope,
} from '../auth/decorators/org-branch-scope.decorator';
import type { OrgBranchScope as OrgBranchScopeType } from '../auth/decorators/org-branch-scope.decorator';
import { StandardResponse } from '../common/types/standard-response.type';
import {
    CreateTutorConversationDto,
    GeneratePracticeDto,
    GetExplanationDto,
    TutorAskDto,
} from './dto/ai-learner.dto';
import { AiExplanationService } from './services/ai-explanation.service';
import { AiPersonalisationService } from './services/ai-personalisation.service';
import { AiPracticeService } from './services/ai-practice.service';
import { AiTutorService } from './services/ai-tutor.service';

/**
 * Learner-facing AI endpoints (explanations, learning path, tutor, practice).
 */
@ApiTags('AI')
@Controller('ai')
@UseGuards(JwtAuthGuard, OrgRoleGuard)
@AnyRole()
@ApiBearerAuth('JWT-auth')
export class AiController {
    constructor(
        private readonly explanationService: AiExplanationService,
        private readonly personalisationService: AiPersonalisationService,
        private readonly tutorService: AiTutorService,
        private readonly practiceService: AiPracticeService,
    ) {}

    @Post('explanations')
    @ApiOperation({ summary: 'Get an explanation for a submitted attempt question' })
    async getExplanation(
        @OrgBranchScope() scope: OrgBranchScopeType,
        @Body() dto: GetExplanationDto,
    ): Promise<StandardResponse<unknown>> {
        const orgId = this.requireOrgId(scope);
        const data = await this.explanationService.getExplanation({
            orgId,
            userId: scope.userId,
            attemptId: dto.attemptId,
            questionId: dto.questionId,
            scope: dto.scope,
        });
        return {
            success: true,
            message: 'Explanation retrieved',
            data,
        };
    }

    @Get('learning-path')
    @ApiOperation({ summary: 'Build a personalised learning path for the learner' })
    async getLearningPath(
        @OrgBranchScope() scope: OrgBranchScopeType,
    ): Promise<StandardResponse<unknown>> {
        const orgId = this.requireOrgId(scope);
        const data = await this.personalisationService.buildLearningPath({
            orgId,
            userId: scope.userId,
            includeStudyBrief: true,
        });
        return {
            success: true,
            message: 'Learning path generated',
            data,
        };
    }

    @Post('tutor')
    @ApiOperation({
        summary:
            'Create a tutor conversation or ask a message (pass conversationId to ask)',
    })
    async tutor(
        @OrgBranchScope() scope: OrgBranchScopeType,
        @Body() body: CreateTutorConversationDto & Partial<TutorAskDto>,
    ): Promise<StandardResponse<unknown>> {
        const orgId = this.requireOrgId(scope);

        if (body.conversationId && body.message) {
            const data = await this.tutorService.ask({
                orgId,
                userId: scope.userId,
                conversationId: body.conversationId,
                message: body.message,
            });
            return {
                success: true,
                message: data.refused
                    ? 'Tutor refused an unsafe request'
                    : 'Tutor reply generated',
                data,
            };
        }

        const data = await this.tutorService.createConversation({
            orgId,
            userId: scope.userId,
            courseId: body.courseId,
            resultId: body.resultId,
            title: body.title,
        });
        return {
            success: true,
            message: 'Tutor conversation created',
            data,
        };
    }

    @Post('practice')
    @ApiOperation({
        summary:
            'Generate a private takeable practice test from missed tags (not an official exam)',
    })
    async generatePractice(
        @OrgBranchScope() scope: OrgBranchScopeType,
        @Body() dto: GeneratePracticeDto,
    ): Promise<StandardResponse<unknown>> {
        const orgId = this.requireOrgId(scope);
        const data = await this.practiceService.generatePracticeTrainingQuiz({
            orgId,
            userId: scope.userId,
            scope,
            count: dto.count,
            sourceTestId: dto.sourceTestId,
            resultId: dto.resultId,
        });
        return {
            success: true,
            message: 'Practice test created',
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
