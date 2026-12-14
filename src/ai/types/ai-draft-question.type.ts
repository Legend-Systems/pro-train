/**
 * Draft question payload returned by generation / practice / document parse.
 * Aligns with CreateQuestion fields plus options for admin review before publish.
 */
export interface AiDraftQuestionOption {
    readonly optionText: string;
    readonly isCorrect: boolean;
    readonly orderIndex: number;
}

export interface AiDraftQuestion {
    readonly questionText: string;
    readonly questionType: string;
    readonly points: number;
    readonly explanation?: string;
    readonly hint?: string;
    readonly difficulty?: string;
    readonly tags?: string[];
    readonly options: AiDraftQuestionOption[];
}

export interface AiDraftQuestionsPayload {
    readonly questions: AiDraftQuestion[];
}
