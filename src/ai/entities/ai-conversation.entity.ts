import {
    Column,
    CreateDateColumn,
    Entity,
    Index,
    PrimaryGeneratedColumn,
    UpdateDateColumn,
} from 'typeorm';

/**
 * Learner AI tutor conversation header.
 */
@Entity('ai_conversations')
@Index('IDX_ai_conversations_org_user', ['orgId', 'userId'])
export class AiConversation {
    @PrimaryGeneratedColumn('uuid')
    conversationId: string;

    @Column({ type: 'uuid' })
    orgId: string;

    @Column({ type: 'uuid' })
    userId: string;

    @Column({ type: 'int', nullable: true })
    courseId?: number | null;

    @Column({ type: 'int', nullable: true })
    resultId?: number | null;

    @Column({ type: 'varchar', length: 255, nullable: true })
    title?: string | null;

    @CreateDateColumn()
    createdAt: Date;

    @UpdateDateColumn()
    updatedAt: Date;
}
