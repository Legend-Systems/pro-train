import { forwardRef, Global, Module } from '@nestjs/common';
import { ConfigModule, ConfigService } from '@nestjs/config';
import { CacheModule } from '@nestjs/cache-manager';
import { TypeOrmModule } from '@nestjs/typeorm';
import { Answer } from '../answers/entities/answer.entity';
import { Course } from '../course/entities/course.entity';
import { CourseMaterial } from '../course-materials/entities/course-material.entity';
import { DigitalSkillsAssignment } from '../digital-skills/entities/digital-skills-assignment.entity';
import { Organization } from '../org/entities/org.entity';
import { Question } from '../questions/entities/question.entity';
import { Result } from '../results/entities/result.entity';
import { Test } from '../test/entities/test.entity';
import { TestAttempt } from '../test_attempts/entities/test_attempt.entity';
import { AI_PROVIDER_TOKEN } from './ai.constants';
import { AiAdminController } from './ai-admin.controller';
import { AiController } from './ai.controller';
import { AiConversation } from './entities/ai-conversation.entity';
import { AiJob } from './entities/ai-job.entity';
import { AiMessage } from './entities/ai-message.entity';
import { AiUsage } from './entities/ai-usage.entity';
import type { AiProvider } from './providers/ai-provider.interface';
import { NoopAiProvider } from './providers/noop-ai.provider';
import { OpenAiResponsesProvider } from './providers/openai-responses.provider';
import { AiDocumentParseService } from './services/ai-document-parse.service';
import { AiExplanationService } from './services/ai-explanation.service';
import { AiFeatureFlagsService } from './services/ai-feature-flags.service';
import { AiGenerationService } from './services/ai-generation.service';
import { AiGradingService } from './services/ai-grading.service';
import { AiInsightsService } from './services/ai-insights.service';
import { AiJobService } from './services/ai-job.service';
import { AiPersonalisationService } from './services/ai-personalisation.service';
import { AiPracticeService } from './services/ai-practice.service';
import { AiTranslationPostEditService } from './services/ai-translation-post-edit.service';
import { AiTutorService } from './services/ai-tutor.service';
import { AiUsageService } from './services/ai-usage.service';
import { TestModule } from '../test/test.module';

/**
 * ProTrain AI module: providers, jobs/usage, and Phase 1–3 feature services.
 */
@Global()
@Module({
    imports: [
        ConfigModule,
        CacheModule.register({
            ttl: 300,
            max: 1000,
        }),
        TypeOrmModule.forFeature([
            AiJob,
            AiUsage,
            AiConversation,
            AiMessage,
            Organization,
            Answer,
            Question,
            Test,
            TestAttempt,
            Result,
            Course,
            CourseMaterial,
            DigitalSkillsAssignment,
        ]),
        forwardRef(() => TestModule),
    ],
    controllers: [AiController, AiAdminController],
    providers: [
        OpenAiResponsesProvider,
        NoopAiProvider,
        {
            provide: AI_PROVIDER_TOKEN,
            inject: [
                ConfigService,
                OpenAiResponsesProvider,
                NoopAiProvider,
            ],
            useFactory: (
                configService: ConfigService,
                openai: OpenAiResponsesProvider,
                noop: NoopAiProvider,
            ): AiProvider => {
                const provider = (
                    configService.get<string>('AI_PROVIDER') ?? 'openai'
                ).toLowerCase();
                return provider === 'noop' ? noop : openai;
            },
        },
        AiUsageService,
        AiFeatureFlagsService,
        AiJobService,
        AiGenerationService,
        AiExplanationService,
        AiDocumentParseService,
        AiGradingService,
        AiInsightsService,
        AiPersonalisationService,
        AiTutorService,
        AiPracticeService,
        AiTranslationPostEditService,
    ],
    exports: [
        AI_PROVIDER_TOKEN,
        AiUsageService,
        AiFeatureFlagsService,
        AiJobService,
        AiGenerationService,
        AiExplanationService,
        AiDocumentParseService,
        AiGradingService,
        AiInsightsService,
        AiPersonalisationService,
        AiTutorService,
        AiPracticeService,
        AiTranslationPostEditService,
    ],
})
export class AiModule {}
