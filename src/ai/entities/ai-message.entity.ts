import {
    Column,
    CreateDateColumn,
    Entity,
    Index,
    PrimaryGeneratedColumn,
} from 'typeorm';

export type AiMessageRole = 'user' | 'assistant' | 'system';

/**
 * Individual message within an AI tutor conversation.
 */
@Entity('ai_messages')
@Index('IDX_ai_messages_conversation', ['conversationId'])
export class AiMessage {
    @PrimaryGeneratedColumn('uuid')
    messageId: string;

    @Column({ type: 'uuid' })
    conversationId: string;

    @Column({ type: 'varchar', length: 16 })
    role: AiMessageRole;

    @Column({ type: 'text' })
    content: string;

    @CreateDateColumn()
    createdAt: Date;
}
