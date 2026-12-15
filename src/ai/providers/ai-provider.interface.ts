/**
 * Contract implemented by OpenAI Responses and the noop test adapter.
 */
export interface AiStructuredGenerationResult<T> {
    readonly output: T;
    readonly inputTokens: number;
    readonly outputTokens: number;
    readonly model: string;
}

export interface AiTextGenerationResult {
    readonly text: string;
    readonly inputTokens: number;
    readonly outputTokens: number;
    readonly model: string;
}

export interface AiProvider {
    /**
     * Generates structured JSON conforming to the provided JSON Schema.
     */
    generateStructured<T>(params: {
        readonly system: string;
        readonly user: string;
        readonly schema: Record<string, unknown>;
        readonly schemaName: string;
        readonly model?: string;
    }): Promise<AiStructuredGenerationResult<T>>;

    /**
     * Generates free-form text for narratives, briefs, and tutor replies.
     */
    generateText(params: {
        readonly system: string;
        readonly user: string;
        readonly model?: string;
    }): Promise<AiTextGenerationResult>;
}
