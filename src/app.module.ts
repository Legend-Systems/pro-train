import { Module } from '@nestjs/common';
import { ConfigModule, ConfigService } from '@nestjs/config';
import { TypeOrmModule } from '@nestjs/typeorm';
import { ThrottlerModule, ThrottlerGuard } from '@nestjs/throttler';
import { EventEmitterModule } from '@nestjs/event-emitter';
import { APP_GUARD } from '@nestjs/core';
import { AppController } from './app.controller';
import { AppService } from './app.service';
import { UserModule } from './user/user.module';
import { AuthModule } from './auth/auth.module';
import { User } from './user/entities/user.entity';
import { Course } from './course/entities/course.entity';
import { Test } from './test/entities/test.entity';
import { Question } from './questions/entities/question.entity';
import { QuestionOption } from './questions_options/entities/questions_option.entity';
import { TestAttempt } from './test_attempts/entities/test_attempt.entity';
import { TestAttemptReset } from './test_attempts/entities/test-attempt-reset.entity';
import { CourseModule } from './course/course.module';
import { TestModule } from './test/test.module';
import { QuestionsModule } from './questions/questions.module';
import { QuestionsOptionsModule } from './questions_options/questions_options.module';
import { TestAttemptsModule } from './test_attempts/test_attempts.module';
import { AnswersModule } from './answers/answers.module';
import { ResultsModule } from './results/results.module';
import { LeaderboardModule } from './leaderboard/leaderboard.module';
import { RankingModule } from './ranking/ranking.module';
import { TrainingProgressModule } from './training_progress/training_progress.module';
import { ReportsModule } from './reports/reports.module';
import { Answer } from './answers/entities/answer.entity';
import { Result } from './results/entities/result.entity';
import { Leaderboard } from './leaderboard/entities/leaderboard.entity';
import { TrainingProgress } from './training_progress/entities/training_progress.entity';
import { Communication } from './communications/entities/communication.entity';
import { CommunicationsModule } from './communications/communications.module';
import { OrgModule } from './org/org.module';
import { BranchModule } from './branch/branch.module';
import { MediaManagerModule } from './media-manager/media-manager.module';
import { MediaFile } from './media-manager/entities/media-manager.entity';
import { CourseMaterialsModule } from './course-materials/course-materials.module';
import { CourseMaterial } from './course-materials/entities/course-material.entity';
import { CourseMaterialView } from './course-materials/entities/course-material-view.entity';
import { Organization } from './org/entities/org.entity';
import { Branch } from './branch/entities/branch.entity';
import { CommonModule } from './common/common.module';
import { UserRewards } from './rewards/entities/user-rewards.entity';
import { XPTransaction } from './rewards/entities/xp-transaction.entity';
import { RewardsModule } from './rewards/rewards.module';
import { TrainingSession } from './training-hours/entities/training-session.entity';
import { UserTrainingHoursMonthly } from './training-hours/entities/user-training-hours-monthly.entity';
import { TrainingHoursModule } from './training-hours/training-hours.module';
import { AnalyticsModule } from './analytics/analytics.module';
import { HomeInsightsModule } from './home-insights/home-insights.module';
import { AssistanceModule } from './assistance/assistance.module';
import { EngagementModule } from './engagement/engagement.module';
import { CourseModuleView } from './engagement/entities/course-module-view.entity';
import { TrainingManualDownload } from './engagement/entities/training-manual-download.entity';
import { LocaleModule } from './locale/locale.module';
import { DigitalSkillsModule } from './digital-skills/digital-skills.module';
import { DigitalSkillsAssignment } from './digital-skills/entities/digital-skills-assignment.entity';
import { CourseTranslation } from './locale/entities/course-translation.entity';
import { TestTranslation } from './locale/entities/test-translation.entity';
import { QuestionTranslation } from './locale/entities/question-translation.entity';
import { QuestionOptionTranslation } from './locale/entities/question-option-translation.entity';
import { ContentTranslationJob } from './locale/entities/content-translation-job.entity';
import { AiModule } from './ai/ai.module';
import { AiJob } from './ai/entities/ai-job.entity';
import { AiUsage } from './ai/entities/ai-usage.entity';
import { AiConversation } from './ai/entities/ai-conversation.entity';
import { AiMessage } from './ai/entities/ai-message.entity';

@Module({
    imports: [
        // Load environment variables
        ConfigModule.forRoot({
            isGlobal: true,
            envFilePath: '.env',
        }),

        // Configure rate limiting
        ThrottlerModule.forRoot([
            {
                name: 'short',
                ttl: 60000, // 1 minute
                limit: 100, // 10 requests per minute
            },
            {
                name: 'medium',
                ttl: 600000, // 10 minutes
                limit: 500, // 50 requests per 10 minutes
            },
            {
                name: 'long',
                ttl: 3600000, // 1 hour
                limit: 1000, // 100 requests per hour
            },
        ]),

        // Configure event emitter
        EventEmitterModule.forRoot(),

        // Configure TypeORM with MySQL
        TypeOrmModule.forRootAsync({
            imports: [ConfigModule],
            useFactory: (configService: ConfigService) => ({
                type: 'mysql',
                host: configService.get('DATABASE_HOST'),
                port: +configService.get('DATABASE_PORT'),
                username: configService.get('DATABASE_USERNAME'),
                password: configService.get('DATABASE_PASSWORD'),
                database: configService.get('DATABASE_NAME'),
                entities: [
                    Answer,
                    Branch,
                    Communication,
                    Course,
                    CourseMaterial,
                    Leaderboard,
                    MediaFile,
                    Organization,
                    Question,
                    QuestionOption,
                    Result,
                    Test,
                    TestAttempt,
                    TestAttemptReset,
                    TrainingProgress,
                    User,
                    UserRewards,
                    XPTransaction,
                    CourseMaterialView,
                    CourseModuleView,
                    TrainingManualDownload,
                    TrainingSession,
                    UserTrainingHoursMonthly,
                    CourseTranslation,
                    TestTranslation,
                    QuestionTranslation,
                    QuestionOptionTranslation,
                    ContentTranslationJob,
                    DigitalSkillsAssignment,
                    AiJob,
                    AiUsage,
                    AiConversation,
                    AiMessage,
                ],
                synchronize: false,
                logging: false,
                autoLoadEntities: true,
                // mysql2 pool options only — unsupported Connection options removed
                // (acquireTimeout, timeout, reconnect, maxReconnects, handleDisconnects)
                extra: {
                    connectionLimit: 50,
                    charset: 'utf8mb4',
                    supportBigNumbers: true,
                    bigNumberStrings: true,
                    dateStrings: false,
                    debug: false,
                    enableKeepAlive: true,
                    keepAliveInitialDelay: 10_000,
                    // ssl: { rejectUnauthorized: false },
                },
                // Enhanced retry configuration
                retryAttempts: 5, // Increased from 3
                retryDelay: 5000, // Increased from 3000

                // Connection timeout settings
                connectTimeout: 60000, // Increased from 30000 (60 seconds)

                // Keep connections alive
                keepConnectionAlive: true,

                // Additional TypeORM settings for stability
                maxQueryExecutionTime: 30000, // 30 seconds max query time

                // Pool settings
                poolSize: 30, // Maximum pool size
            }),
            inject: [ConfigService],
        }),

        CommonModule,
        LocaleModule,
        UserModule,
        AuthModule,
        CourseModule,
        TestModule,
        QuestionsModule,
        QuestionsOptionsModule,
        TestAttemptsModule,
        AnswersModule,
        ResultsModule,
        RankingModule,
        LeaderboardModule,
        TrainingProgressModule,
        ReportsModule,
        CommunicationsModule,
        OrgModule,
        BranchModule,
        MediaManagerModule,
        CourseMaterialsModule,
        RewardsModule,
        TrainingHoursModule,
        AnalyticsModule,
        HomeInsightsModule,
        AssistanceModule,
        EngagementModule,
        DigitalSkillsModule,
        AiModule,
    ],
    controllers: [AppController],
    providers: [
        AppService,
        {
            provide: APP_GUARD,
            useClass: ThrottlerGuard,
        },
    ],
})
export class AppModule {}
