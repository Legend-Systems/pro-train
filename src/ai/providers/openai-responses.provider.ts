import {
    Injectable,
    Logger,
    ServiceUnavailableException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import OpenAI from 'openai';
import {
    AI_DEFAULT_GRADING_MODEL,
    AI_DEFAULT_MODEL,
} from '../ai.constants';
import type {
    AiProvider,
    AiStructuredGenerationResult,
    AiTextGenerationResult,
} from './ai-provider.interface';

interface OpenAiUsageLike {
    readonly input_tokens?: number;
    readonly output_tokens?: number;
    readonly prompt_tokens?: number;
    readonly completion_tokens?: number;
}

/**
 * OpenAI Responses API provider with structured JSON Schema outputs.
 */
@Injectable()
export class OpenAiResponsesProvider implements AiProvider {
    private readonly logger = new Logger(OpenAiResponsesProvider.name);
    private readonly client: OpenAI | null;
    private readonly defaultModel: string;
    private readonly gradingModel: string;

    constructor(private readonly configService: ConfigService) {
        const apiKey = this.configService.get<string>('OPENAI_API_KEY')?.trim();
        this.defaultModel =
            this.configService.get<string>('OPENAI_MODEL_DEFAULT')?.trim() ||
            AI_DEFAULT_MODEL;
        this.gradingModel =
            this.configService.get<string>('OPENAI_MODEL_GRADING')?.trim() ||
            AI_DEFAULT_GRADING_MODEL;
        // Read OPENAI_STORE for config parity; Responses calls always pass store: false.
        void this.configService.get<string>('OPENAI_STORE');

        this.client = apiKey ? new OpenAI({ apiKey }) : null;
    }

    /**
     * Generates structured JSON via Responses API json_schema when available.
     */
    async generateStructured<T>(params: {
        readonly system: string;
        readonly user: string;
        readonly schema: Record<string, unknown>;
        readonly schemaName: string;
        readonly model?: string;
    }): Promise<AiStructuredGenerationResult<T>> {
        const client = this.requireClient();
        const model = params.model ?? this.defaultModel;

        try {
            const response = await client.responses.create({
                model,
                store: false,
                input: [
                    { role: 'system', content: params.system },
                    { role: 'user', content: params.user },
                ],
                text: {
                    format: {
                        type: 'json_schema',
                        name: params.schemaName,
                        strict: true,
                        schema: params.schema,
                    },
                },
            });

            const text = this.extractOutputText(response);
            const output = this.parseJson<T>(text, params.schemaName);
            const usage = this.extractUsage(response.usage as OpenAiUsageLike);

            return {
                output,
                inputTokens: usage.inputTokens,
                outputTokens: usage.outputTokens,
                model: response.model ?? model,
            };
        } catch (error) {
            this.logger.warn(
                `Structured Responses call failed for ${params.schemaName}; falling back to text JSON parse: ${
                    error instanceof Error ? error.message : String(error)
                }`,
            );

            const fallback = await this.generateText({
                system: `${params.system}\n\nRespond with JSON only matching schema "${params.schemaName}".`,
                user: params.user,
                model,
            });

            return {
                output: this.parseJson<T>(fallback.text, params.schemaName),
                inputTokens: fallback.inputTokens,
                outputTokens: fallback.outputTokens,
                model: fallback.model,
            };
        }
    }

    /**
     * Generates free-form text via the Responses API.
     */
    async generateText(params: {
        readonly system: string;
        readonly user: string;
        readonly model?: string;
    }): Promise<AiTextGenerationResult> {
        const client = this.requireClient();
        const model = params.model ?? this.defaultModel;

        const response = await client.responses.create({
            model,
            // Always false for privacy (OPENAI_STORE is read for config parity)
            store: false,
            input: [
                { role: 'system', content: params.system },
                { role: 'user', content: params.user },
            ],
        });

        const text = this.extractOutputText(response);
        const usage = this.extractUsage(response.usage as OpenAiUsageLike);

        return {
            text,
            inputTokens: usage.inputTokens,
            outputTokens: usage.outputTokens,
            model: response.model ?? model,
        };
    }

    /** Resolves the grading-specific model name. */
    getGradingModel(): string {
        return this.gradingModel;
    }

    private requireClient(): OpenAI {
        if (!this.client) {
            throw new ServiceUnavailableException(
                'OpenAI is not configured. Set OPENAI_API_KEY or switch AI_PROVIDER=noop.',
            );
        }
        return this.client;
    }

    private extractOutputText(response: {
        readonly output_text?: string;
        readonly output?: Array<{
            readonly type?: string;
            readonly content?: Array<{
                readonly type?: string;
                readonly text?: string;
            }>;
        }>;
    }): string {
        if (typeof response.output_text === 'string' && response.output_text) {
            return response.output_text;
        }

        const chunks: string[] = [];
        for (const item of response.output ?? []) {
            for (const part of item.content ?? []) {
                if (part.type === 'output_text' && part.text) {
                    chunks.push(part.text);
                }
            }
        }

        const joined = chunks.join('\n').trim();
        if (!joined) {
            throw new ServiceUnavailableException(
                'OpenAI Responses API returned an empty output.',
            );
        }
        return joined;
    }

    private extractUsage(usage: OpenAiUsageLike | undefined): {
        inputTokens: number;
        outputTokens: number;
    } {
        return {
            inputTokens: usage?.input_tokens ?? usage?.prompt_tokens ?? 0,
            outputTokens: usage?.output_tokens ?? usage?.completion_tokens ?? 0,
        };
    }

    private parseJson<T>(raw: string, schemaName: string): T {
        const trimmed = raw.trim();
        try {
            return JSON.parse(trimmed) as T;
        } catch {
            const fenced = trimmed.match(/```(?:json)?\s*([\s\S]*?)```/i);
            if (fenced?.[1]) {
                return JSON.parse(fenced[1].trim()) as T;
            }
            const start = trimmed.indexOf('{');
            const end = trimmed.lastIndexOf('}');
            if (start >= 0 && end > start) {
                return JSON.parse(trimmed.slice(start, end + 1)) as T;
            }
            this.logger.error(
                `Failed to parse JSON for schema ${schemaName}: ${trimmed.slice(0, 200)}`,
            );
            throw new ServiceUnavailableException(
                `OpenAI returned invalid JSON for schema "${schemaName}".`,
            );
        }
    }
}
