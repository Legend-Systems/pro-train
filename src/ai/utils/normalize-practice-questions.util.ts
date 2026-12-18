import type { AiDraftQuestion } from '../types/ai-draft-question.type';

const TRUE_FALSE_OPTION_TEXTS = ['True', 'False'] as const;

/**
 * Practice weak-area tests only support multiple_choice and true_false.
 * Open-ended drafts (short_answer, essay, fill_in_blank) and items with
 * fewer than two selectable options are dropped so learners always see choices.
 */
export function normalizePracticeQuestions(
    questions: AiDraftQuestion[],
): AiDraftQuestion[] {
    return questions
        .map((question) => normalizePracticeQuestion(question))
        .filter((question): question is AiDraftQuestion => question !== null);
}

function normalizePracticeQuestion(
    question: AiDraftQuestion,
): AiDraftQuestion | null {
    const questionText = question.questionText?.trim();
    if (!questionText) {
        return null;
    }

    if (isOpenEndedPracticeType(question.questionType)) {
        return null;
    }

    const isTrueFalse = isTrueFalseQuestion(question);
    const questionType = isTrueFalse ? 'true_false' : 'multiple_choice';
    const usableOptions = usableDraftOptions(question.options);

    const options = isTrueFalse
        ? buildTrueFalseOptions(question, usableOptions)
        : usableOptions;

    if (options.length < 2) {
        return null;
    }

    const withCorrect = ensureOneCorrectOption(options);

    return {
        questionText,
        questionType,
        points: Number(question.points) > 0 ? Number(question.points) : 1,
        explanation: question.explanation,
        hint: question.hint,
        difficulty: question.difficulty ?? 'medium',
        tags: question.tags,
        options: withCorrect.map((option, index) => ({
            optionText: option.optionText,
            isCorrect: option.isCorrect,
            orderIndex: index + 1,
        })),
    };
}

function isOpenEndedPracticeType(questionType: string | undefined): boolean {
    return (
        questionType === 'short_answer' ||
        questionType === 'essay' ||
        questionType === 'fill_in_blank'
    );
}

function isTrueFalseQuestion(question: AiDraftQuestion): boolean {
    if (question.questionType === 'true_false') {
        return true;
    }

    return /^true\s*or\s*false\b/i.test(question.questionText ?? '');
}

function usableDraftOptions(
    options: AiDraftQuestion['options'] | undefined,
): AiDraftQuestion['options'] {
    return (options ?? [])
        .map((option, index) => ({
            optionText: (option.optionText ?? '').trim(),
            isCorrect: Boolean(option.isCorrect),
            orderIndex: option.orderIndex ?? index + 1,
        }))
        .filter((option) => option.optionText.length > 0);
}

function buildTrueFalseOptions(
    question: AiDraftQuestion,
    existing: AiDraftQuestion['options'],
): AiDraftQuestion['options'] {
    const trueOption = existing.find((option) =>
        /^true$/i.test(option.optionText),
    );
    const falseOption = existing.find((option) =>
        /^false$/i.test(option.optionText),
    );

    if (trueOption && falseOption) {
        return [
            {
                optionText: 'True',
                isCorrect: trueOption.isCorrect && !falseOption.isCorrect,
                orderIndex: 1,
            },
            {
                optionText: 'False',
                isCorrect: falseOption.isCorrect && !trueOption.isCorrect,
                orderIndex: 2,
            },
        ];
    }

    const falseIsCorrect = explanationMarksStatementFalse(question);

    return TRUE_FALSE_OPTION_TEXTS.map((optionText, index) => ({
        optionText,
        isCorrect: optionText === 'False' ? falseIsCorrect : !falseIsCorrect,
        orderIndex: index + 1,
    }));
}

function explanationMarksStatementFalse(question: AiDraftQuestion): boolean {
    const explanation = (question.explanation ?? '').toLowerCase();
    if (!explanation) {
        const markedFalse = question.options?.find(
            (option) =>
                /^false$/i.test(option.optionText ?? '') && option.isCorrect,
        );
        return Boolean(markedFalse);
    }

    return (
        explanation.includes('statement is false') ||
        explanation.includes('this is false') ||
        explanation.includes('the claim is false') ||
        (/\bfalse\b/.test(explanation) && !/\btrue\b/.test(explanation))
    );
}

function ensureOneCorrectOption(
    options: AiDraftQuestion['options'],
): AiDraftQuestion['options'] {
    if (options.some((option) => option.isCorrect)) {
        return options;
    }

    return options.map((option, index) => ({
        ...option,
        isCorrect: index === 0,
    }));
}
