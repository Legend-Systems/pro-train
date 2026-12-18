import type { SelectQueryBuilder } from 'typeorm';

import type { OrgBranchScope } from '../../auth/decorators/org-branch-scope.decorator';
import { isLearnerRole } from '../../user/entities/user.entity';
import { Test } from '../entities/test.entity';

/**
 * Restricts list queries so learners only see their own personal practice tests.
 * Admins, owners, and master admins keep org-wide visibility.
 */
export function applyPersonalPracticeVisibility(
    query: SelectQueryBuilder<Test>,
    scope: OrgBranchScope,
): void {
    if (!isLearnerRole(scope.userRole)) {
        return;
    }

    query.andWhere(
        '(test.isPersonalPractice = false OR test.ownerUserId = :practiceOwnerUserId)',
        { practiceOwnerUserId: scope.userId },
    );
}

/**
 * True when this caller may open or start the given test.
 * Personal practice is owner-only for learners; official tests are unchanged.
 */
export function canLearnerViewPersonalPractice(
    test: Pick<Test, 'isPersonalPractice' | 'ownerUserId'>,
    scope: OrgBranchScope,
): boolean {
    if (!test.isPersonalPractice) {
        return true;
    }

    if (!isLearnerRole(scope.userRole)) {
        return true;
    }

    return test.ownerUserId === scope.userId;
}
