import {
    ForbiddenException,
    Inject,
    Injectable,
    NotFoundException,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { Course } from '../../course/entities/course.entity';
import { CourseMaterial } from '../../course-materials/entities/course-material.entity';
import {
    AI_PROVIDER_TOKEN,
    AiFeature,
} from '../ai.constants';
import { AiConversation } from '../entities/ai-conversation.entity';
import { AiMessage } from '../entities/ai-message.entity';
import type { AiProvider } from '../providers/ai-provider.interface';
import { TUTOR_REPLY_SCHEMA } from '../schemas/ai-json-schemas';
import { AiFeatureFlagsService } from './ai-feature-flags.service';
import { AiUsageService } from './ai-usage.service';

/**
 * Grounded AI tutor conversations that refuse exam cheating requests.
 */
@Injectable()
export class AiTutorService {
    constructor(
        @Inject(AI_PROVIDER_TOKEN)
        private readonly aiProvider: AiProvider,
        private readonly featureFlags: AiFeatureFlagsService,
        private readonly usageService: AiUsageService,
        @InjectRepository(AiConversation)
        private readonly conversationRepository: Repository<AiConversation>,
        @InjectRepository(AiMessage)
        private readonly messageRepository: Repository<AiMessage>,
        @InjectRepository(Course)
        private readonly courseRepository: Repository<Course>,
        @InjectRepository(CourseMaterial)
        private readonly materialRepository: Repository<CourseMaterial>,
    ) {}

    /**
     * Creates a new tutor conversation scoped to an optional course.
     */
    async createConversation(params: {
        readonly orgId: string;
        readonly userId: string;
        readonly courseId?: number;
        readonly resultId?: number;
        readonly title?: string;
    }): Promise<AiConversation> {
        await this.assertEnabled(params.orgId);

        if (params.courseId) {
            const course = await this.courseRepository.findOne({
                where: { courseId: params.courseId },
            });
            if (!course) {
                throw new NotFoundException(
                    `Course ${params.courseId} not found`,
                );
            }
        }

        const conversation = this.conversationRepository.create({
            orgId: params.orgId,
            userId: params.userId,
            courseId: params.courseId ?? null,
            resultId: params.resultId ?? null,
            title: params.title ?? 'Study tutor',
        });
        return this.conversationRepository.save(conversation);
    }

    /**
     * Asks the tutor a grounded question within an existing conversation.
     */
    async ask(params: {
        readonly orgId: string;
        readonly userId: string;
        readonly conversationId: string;
        readonly message: string;
    }): Promise<{
        conversationId: string;
        reply: string;
        refused: boolean;
        messageId: string;
    }> {
        await this.assertEnabled(params.orgId);
        await this.usageService.assertWithinQuota(params.orgId);

        const conversation = await this.conversationRepository.findOne({
            where: {
                conversationId: params.conversationId,
                orgId: params.orgId,
                userId: params.userId,
            },
        });
        if (!conversation) {
            throw new NotFoundException(
                `Conversation ${params.conversationId} not found`,
            );
        }

        await this.messageRepository.save(
            this.messageRepository.create({
                conversationId: conversation.conversationId,
                role: 'user',
                content: params.message,
            }),
        );

        const history = await this.messageRepository.find({
            where: { conversationId: conversation.conversationId },
            order: { createdAt: 'ASC' },
            take: 20,
        });

        const grounding = await this.loadCourseGrounding(
            conversation.courseId ?? undefined,
        );

        const started = Date.now();
        const result = await this.aiProvider.generateStructured<{
            reply: string;
            refused: boolean;
        }>({
            system: `You are ProTrain's workplace learning tutor.
Ground answers in the provided course materials when available.
Refuse requests for live exam answers, cheating, or bypassing assessments.
If refusing, set refused=true and explain that you can help study concepts instead.`,
            user: JSON.stringify({
                courseGrounding: grounding,
                history: history.map((m) => ({
                    role: m.role,
                    content: m.content,
                })),
                latestMessage: params.message,
            }),
            schema: TUTOR_REPLY_SCHEMA,
            schemaName: 'tutor_reply',
        });

        await this.usageService.logUsage({
            orgId: params.orgId,
            userId: params.userId,
            feature: AiFeature.TUTOR,
            model: result.model,
            inputTokens: result.inputTokens,
            outputTokens: result.outputTokens,
            success: true,
            latencyMs: Date.now() - started,
        });

        const assistant = await this.messageRepository.save(
            this.messageRepository.create({
                conversationId: conversation.conversationId,
                role: 'assistant',
                content: result.output.reply,
            }),
        );

        conversation.updatedAt = new Date();
        await this.conversationRepository.save(conversation);

        return {
            conversationId: conversation.conversationId,
            reply: result.output.reply,
            refused: Boolean(result.output.refused),
            messageId: assistant.messageId,
        };
    }

    private async loadCourseGrounding(courseId?: number): Promise<
        Array<{ materialId: number; title: string; description?: string }>
    > {
        if (!courseId) {
            return [];
        }
        const materials = await this.materialRepository.find({
            where: { courseId },
            take: 15,
            order: { sortOrder: 'ASC' },
        });
        return materials.map((m) => ({
            materialId: m.materialId,
            title: m.title,
            description: m.description,
        }));
    }

    private async assertEnabled(orgId: string): Promise<void> {
        const enabled = await this.featureFlags.isEnabled(
            orgId,
            AiFeature.TUTOR,
        );
        if (!enabled) {
            throw new ForbiddenException(
                'AI tutor is disabled for this organisation.',
            );
        }
    }
}
