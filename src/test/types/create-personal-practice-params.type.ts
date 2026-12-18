import type { OrgBranchScope } from '../../auth/decorators/org-branch-scope.decorator';
import type { CreateTestQuestionDto } from '../dto/create-test.dto';

/** Input for persisting or refreshing a learner-owned practice training test. */
export interface CreatePersonalPracticeParams {
    readonly ownerUserId: string;
    readonly courseId: number;
    readonly title: string;
    readonly description: string;
    readonly questions: CreateTestQuestionDto[];
    readonly scope: OrgBranchScope;
    readonly sourceTestId?: number;
}
