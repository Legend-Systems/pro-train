import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import {
    IsInt,
    IsNotEmpty,
    IsOptional,
    IsString,
    IsUUID,
    Max,
    Min,
    MinLength,
} from 'class-validator';

export class GetExplanationDto {
    @ApiProperty()
    @IsInt()
    attemptId: number;

    @ApiProperty()
    @IsInt()
    questionId: number;

    @ApiPropertyOptional({ enum: ['question', 'attempt'] })
    @IsOptional()
    @IsString()
    scope?: 'question' | 'attempt';
}

export class CreateTutorConversationDto {
    @ApiPropertyOptional()
    @IsOptional()
    @IsInt()
    courseId?: number;

    @ApiPropertyOptional()
    @IsOptional()
    @IsInt()
    resultId?: number;

    @ApiPropertyOptional()
    @IsOptional()
    @IsString()
    title?: string;
}

export class TutorAskDto {
    @ApiProperty()
    @IsUUID()
    conversationId: string;

    @ApiProperty()
    @IsString()
    @IsNotEmpty()
    @MinLength(2)
    message: string;
}

export class GeneratePracticeDto {
    @ApiPropertyOptional({ default: 5 })
    @IsOptional()
    @IsInt()
    @Min(1)
    @Max(15)
    count?: number;

    @ApiPropertyOptional({
        description: 'Official exam this practice quiz is generated from',
    })
    @IsOptional()
    @IsInt()
    sourceTestId?: number;

    @ApiPropertyOptional({
        description:
            'Failed result the learner opened Practice from — used to resolve sourceTestId and course',
    })
    @IsOptional()
    @IsInt()
    resultId?: number;
}
