import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
    IsArray,
    IsBoolean,
    IsInt,
    IsNotEmpty,
    IsObject,
    IsOptional,
    IsString,
    Max,
    Min,
    MinLength,
    ValidateNested,
} from 'class-validator';

export class GenerateQuestionsDto {
    @ApiProperty()
    @IsString()
    @IsNotEmpty()
    @MinLength(3)
    prompt: string;

    @ApiPropertyOptional({ type: [Number] })
    @IsOptional()
    @IsArray()
    @IsInt({ each: true })
    materialIds?: number[];

    @ApiPropertyOptional({ default: 5 })
    @IsOptional()
    @IsInt()
    @Min(1)
    @Max(20)
    count?: number;
}

export class GenerateExplanationsDto {
    @ApiProperty()
    @IsInt()
    testId: number;
}

export class DocumentExtractDto {
    @ApiProperty({ description: 'Raw quiz document text' })
    @IsString()
    @IsNotEmpty()
    @MinLength(20)
    rawText: string;
}

export class ReportNarrativeDto {
    @ApiProperty({ type: Object })
    @IsObject()
    overview: Record<string, unknown>;
}

export class AtRiskInterventionDto {
    @ApiProperty()
    @IsString()
    userId: string;

    @ApiPropertyOptional()
    @IsOptional()
    @IsString()
    firstName?: string;

    @ApiPropertyOptional()
    @IsOptional()
    @IsString()
    lastName?: string;

    @ApiPropertyOptional()
    @IsOptional()
    averageScore?: number;

    @ApiPropertyOptional()
    @IsOptional()
    improvementDelta?: number;

    @ApiPropertyOptional()
    @IsOptional()
    resultsCount?: number;

    @ApiProperty({ type: [String] })
    @IsArray()
    @IsString({ each: true })
    riskReasons: string[];
}

export class AcceptGradeSuggestionDto {
    @ApiProperty()
    @IsInt()
    answerId: number;

    @ApiProperty({
        description:
            'When true, apply the suggested (or provided) grade. When false, discard suggestions.',
    })
    @IsBoolean()
    accept: boolean;

    @ApiPropertyOptional({
        description: 'Override points when accepting (defaults to AI suggestion)',
    })
    @IsOptional()
    pointsAwarded?: number;

    @ApiPropertyOptional({
        description: 'Override feedback when accepting (defaults to AI suggestion)',
    })
    @IsOptional()
    @IsString()
    feedback?: string;
}

export class TranslationPostEditDto {
    @ApiProperty({ description: 'Source text to improve or simplify' })
    @IsString()
    @IsNotEmpty()
    @MinLength(3)
    text: string;

    @ApiPropertyOptional({
        description: 'Target locale for the rewrite (default pt-PT)',
        example: 'pt-PT',
    })
    @IsOptional()
    @IsString()
    locale?: string;

    @ApiPropertyOptional({
        description: 'post_edit improves fluency; simplify lowers reading level',
        enum: ['post_edit', 'simplify'],
    })
    @IsOptional()
    @IsString()
    mode?: 'post_edit' | 'simplify';
}

export class DraftQuestionOptionDto {
    @ApiProperty()
    @IsString()
    optionText: string;

    @ApiProperty()
    isCorrect: boolean;

    @ApiProperty()
    @IsInt()
    orderIndex: number;
}

export class DraftQuestionDto {
    @ApiProperty()
    @IsString()
    questionText: string;

    @ApiProperty()
    @IsString()
    questionType: string;

    @ApiProperty()
    points: number;

    @ApiPropertyOptional()
    @IsOptional()
    @IsString()
    explanation?: string;

    @ApiPropertyOptional()
    @IsOptional()
    @IsString()
    hint?: string;

    @ApiPropertyOptional()
    @IsOptional()
    @IsString()
    difficulty?: string;

    @ApiPropertyOptional({ type: [String] })
    @IsOptional()
    @IsArray()
    tags?: string[];

    @ApiProperty({ type: [DraftQuestionOptionDto] })
    @IsArray()
    @ValidateNested({ each: true })
    @Type(() => DraftQuestionOptionDto)
    options: DraftQuestionOptionDto[];
}

export class QualityReviewDto {
    @ApiProperty({ type: [DraftQuestionDto] })
    @IsArray()
    @ValidateNested({ each: true })
    @Type(() => DraftQuestionDto)
    questions: DraftQuestionDto[];
}
