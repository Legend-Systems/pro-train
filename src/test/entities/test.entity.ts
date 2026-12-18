import {
    Entity,
    PrimaryGeneratedColumn,
    Column,
    CreateDateColumn,
    UpdateDateColumn,
    ManyToOne,
    OneToMany,
    Index,
    JoinColumn,
} from 'typeorm';
import { ApiProperty } from '@nestjs/swagger';
import {
    IsString,
    IsNotEmpty,
    IsOptional,
    IsEnum,
    IsNumber,
    IsBoolean,
    Min,
} from 'class-validator';
import { Course } from '../../course/entities/course.entity';
import { Organization } from '../../org/entities/org.entity';
import { Branch } from '../../branch/entities/branch.entity';
import { User } from '../../user/entities/user.entity';
import { TestAttempt } from 'src/test_attempts/entities/test_attempt.entity';
import { Result } from 'src/results/entities/result.entity';
import { TrainingProgress } from 'src/training_progress/entities/training_progress.entity';
import { Question } from 'src/questions/entities/question.entity';

export enum TestType {
    EXAM = 'exam',
    QUIZ = 'quiz',
    TRAINING = 'training',
}

@Entity('tests')
@Index('IDX_TEST_COURSE_ACTIVE', ['courseId', 'isActive'])
export class Test {
    @PrimaryGeneratedColumn()
    @ApiProperty({
        description: 'Test unique identifier',
        example: 1,
    })
    testId: number;

    @Column()
    @Index()
    @ApiProperty({
        description: 'Course ID that this test belongs to',
        example: 1,
    })
    @IsNumber()
    @IsNotEmpty()
    courseId: number;

    @Column()
    @Index()
    @ApiProperty({
        description: 'Test title',
        example: 'Midterm Exam - Computer Science Fundamentals',
    })
    @IsString()
    @IsNotEmpty()
    title: string;

    @Column('text', { nullable: true })
    @ApiProperty({
        description: 'Test description and instructions',
        example:
            'This exam covers chapters 1-5 of the course material. You have 2 hours to complete.',
        required: false,
    })
    @IsString()
    @IsOptional()
    description?: string;

    /** Optional GCS public URL for test card thumbnail image. */
    @Column({ name: 'test_thumbnail', type: 'varchar', length: 2048, nullable: true })
    @ApiProperty({
        description: 'Public URL of the test thumbnail image in cloud storage',
        required: false,
        example: 'https://storage.googleapis.com/bucket/media/test-thumb.jpg',
    })
    @IsString()
    @IsOptional()
    testThumbnail?: string;

    @Column({
        type: 'enum',
        enum: TestType,
    })
    @ApiProperty({
        description: 'Type of test',
        example: TestType.EXAM,
        enum: TestType,
    })
    @IsEnum(TestType)
    @IsNotEmpty()
    testType: TestType;

    @Column({ nullable: true })
    @ApiProperty({
        description: 'Test duration in minutes (null for untimed tests)',
        example: 120,
        required: false,
    })
    @IsNumber()
    @IsOptional()
    @Min(1)
    durationMinutes?: number;

    @Column({ default: 1 })
    @ApiProperty({
        description: 'Maximum number of attempts allowed per user',
        example: 3,
        default: 1,
        minimum: 1,
    })
    @IsNumber()
    @IsNotEmpty()
    @Min(1)
    maxAttempts: number;

    /**
     * Start of the availability window. Replaces the former single `examDate`:
     * learners may take the test from this calendar day onwards instead of on
     * one fixed day. Null means "no scheduled start" (always open).
     */
    @Column({ type: 'datetime', precision: 6, nullable: true })
    @Index()
    @ApiProperty({
        description:
            'First calendar day/time the test may be taken (null when unscheduled)',
        example: '2026-05-18T00:00:00.000Z',
        required: false,
        nullable: true,
        type: Date,
    })
    examStartDate?: Date | null;

    /**
     * End of the availability window, inclusive of the whole calendar day.
     * Once it has passed the test is hidden from learners and no new attempts
     * may be started. Null means "open-ended".
     */
    @Column({ type: 'datetime', precision: 6, nullable: true })
    @Index()
    @ApiProperty({
        description:
            'Last calendar day/time the test may be taken, inclusive (null when open-ended)',
        example: '2026-05-22T00:00:00.000Z',
        required: false,
        nullable: true,
        type: Date,
    })
    examEndDate?: Date | null;

    @Column({ default: true })
    @Index()
    @ApiProperty({
        description:
            'Whether the test is currently active and available for attempts',
        example: true,
        default: true,
    })
    @IsBoolean()
    isActive: boolean;

    /**
     * Owner-scoped AI practice quiz. Not an official exam type — training
     * tests with this flag stay off catalogs, leaderboards, and KPIs for
     * everyone except the owner and admins.
     */
    @Column({ default: false })
    @Index()
    @ApiProperty({
        description:
            'True when this training test is a private practice quiz for one learner',
        example: false,
        default: false,
    })
    @IsBoolean()
    isPersonalPractice: boolean;

    @Column({ type: 'varchar', length: 36, nullable: true })
    @Index()
    @ApiProperty({
        description: 'Learner who owns this personal practice test',
        required: false,
        nullable: true,
        example: 'a1b2c3d4-e5f6-7890-abcd-ef1234567890',
    })
    @IsOptional()
    ownerUserId?: string | null;

    @Column({ type: 'int', nullable: true })
    @Index()
    @ApiProperty({
        description: 'Official exam this practice test was generated from',
        required: false,
        nullable: true,
        example: 42,
    })
    @IsOptional()
    sourceTestId?: number | null;

    @CreateDateColumn()
    @ApiProperty({
        description: 'Test creation timestamp',
        example: '2025-01-01T00:00:00.000Z',
    })
    createdAt: Date;

    @UpdateDateColumn()
    @ApiProperty({
        description: 'Test last update timestamp',
        example: '2025-01-15T10:30:45.123Z',
    })
    updatedAt: Date;

    @ManyToOne(() => Organization, { nullable: false })
    @ApiProperty({
        description: 'Organization this test belongs to',
        type: () => Organization,
    })
    orgId: Organization;

    @ManyToOne(() => Branch, { nullable: true })
    @ApiProperty({
        description: 'Branch this test belongs to',
        type: () => Branch,
        required: false,
    })
    branchId?: Branch;

    @ManyToOne(() => User, { nullable: true, onDelete: 'SET NULL' })
    @JoinColumn({ name: 'ownerUserId', referencedColumnName: 'id' })
    @ApiProperty({
        description: 'Learner who owns this personal practice test',
        type: () => User,
        required: false,
        nullable: true,
    })
    owner?: User | null;

    @ManyToOne(() => Test, { nullable: true, onDelete: 'SET NULL' })
    @JoinColumn({ name: 'sourceTestId', referencedColumnName: 'testId' })
    @ApiProperty({
        description: 'Official exam this practice test was generated from',
        type: () => Test,
        required: false,
        nullable: true,
    })
    sourceTest?: Test | null;

    @ManyToOne(() => Course, { onDelete: 'CASCADE' })
    @JoinColumn({ name: 'courseId', referencedColumnName: 'courseId' })
    course: Course;

    @OneToMany(() => Question, 'test')
    questions: any[];

    // Note: These relations will be added as we implement other entities
    @OneToMany(() => TestAttempt, attempt => attempt.test)
    testAttempts: TestAttempt[];

    @OneToMany(() => Result, result => result.test)
    results: Result[];

    @OneToMany(() => TrainingProgress, progress => progress.test)
    trainingProgress: TrainingProgress[];

    constructor(partial: Partial<Test>) {
        Object.assign(this, partial);
    }
}
