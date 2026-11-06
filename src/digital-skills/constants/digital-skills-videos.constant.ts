/**
 * Skill-to-video catalogue for Digital Skills recommended training.
 *
 * Each row maps one uploaded media `originalName` to the self-assessment
 * skill keys that should receive it when the learner rates 1 or 2.
 *
 * Add Word, Explorer, Outlook, or other skill videos here later — the
 * assignment, visibility, and engagement paths all read this list.
 */

export const DIGITAL_SKILLS_VIDEO_TITLE_PREFIX = 'Digital Skills Video — ';

export interface DigitalSkillsVideoDefinition {
    readonly originalName: string;
    readonly title: string;
    readonly skillKeys: readonly string[];
}

const EXCEL_OVERALL = 'excel-overall';
const EXCEL_ENTERING = 'excel-entering-information';
const EXCEL_CREATING = 'excel-creating-spreadsheets';
const EXCEL_FORMULAS = 'excel-basic-formulas';
const EXCEL_SORTING = 'excel-sorting-filtering';

/**
 * Current Excel 2016 set. Word / Explorer entries follow the same shape:
 * `{ originalName, title, skillKeys: ['word-overall', ...] }`.
 */
export const DIGITAL_SKILLS_VIDEO_CATALOGUE: readonly DigitalSkillsVideoDefinition[] =
    [
        {
            originalName: 'excel_2016_Module1_Basics.mp4',
            title: 'Excel Basics',
            skillKeys: [EXCEL_OVERALL, EXCEL_ENTERING, EXCEL_CREATING],
        },
        {
            originalName: 'excel_2016_Module2_01_SUM_Function.mp4',
            title: 'Excel SUM Function',
            skillKeys: [EXCEL_OVERALL, EXCEL_FORMULAS],
        },
        {
            originalName: 'excel_2016_Module2_02_AVERAGE_MAX_MIN.mp4',
            title: 'Excel AVERAGE, MAX and MIN',
            skillKeys: [EXCEL_OVERALL, EXCEL_FORMULAS],
        },
        {
            originalName: 'excel_2016_Module3_Formatting_Spreadsheet.mp4',
            title: 'Formatting a Spreadsheet',
            skillKeys: [EXCEL_OVERALL, EXCEL_ENTERING, EXCEL_CREATING],
        },
        {
            originalName: 'excel_2016_Module4_Core_Math.mp4',
            title: 'Excel Core Math',
            skillKeys: [EXCEL_OVERALL, EXCEL_FORMULAS],
        },
        {
            originalName: 'excel_2016_Module4_Quick_Analysis_Tools.mp4',
            title: 'Excel Quick Analysis Tools',
            skillKeys: [EXCEL_OVERALL, EXCEL_FORMULAS],
        },
        {
            originalName: 'excel_2016_Module5_Sorting_Filtering.mp4',
            title: 'Sorting and Filtering',
            skillKeys: [EXCEL_OVERALL, EXCEL_SORTING],
        },
        {
            originalName: 'excel_2016_Module6_Cell_References.mp4',
            title: 'Cell References',
            skillKeys: [EXCEL_OVERALL, EXCEL_CREATING, EXCEL_FORMULAS],
        },
        {
            originalName: 'excel_2016_Module7_Basic_Charts.mp4',
            title: 'Basic Charts',
            skillKeys: [EXCEL_OVERALL, EXCEL_SORTING],
        },
        {
            originalName: 'excel_2016_Module8_Cross_Sheet_Math.mp4',
            title: 'Cross-Sheet Math',
            skillKeys: [EXCEL_OVERALL, EXCEL_CREATING, EXCEL_FORMULAS],
        },
        {
            originalName: 'excel_2016_Module8_Flash_Fill.mp4',
            title: 'Flash Fill',
            skillKeys: [EXCEL_OVERALL, EXCEL_ENTERING],
        },
        {
            originalName: 'excel_2016_Module8_Named_References.mp4',
            title: 'Named References',
            skillKeys: [EXCEL_OVERALL, EXCEL_CREATING],
        },
        {
            originalName: 'excel_2016_Module9_3D_Maps.mp4',
            title: '3D Maps',
            skillKeys: [EXCEL_OVERALL, EXCEL_SORTING],
        },
        {
            originalName: 'excel_2016_Module9_Calculating_Percentages.mp4',
            title: 'Calculating Percentages',
            skillKeys: [EXCEL_OVERALL, EXCEL_FORMULAS],
        },
        {
            originalName: 'excel_2016_Module9_Data_Gathering.mp4',
            title: 'Data Gathering',
            skillKeys: [EXCEL_OVERALL, EXCEL_ENTERING, EXCEL_SORTING],
        },
        {
            originalName: 'excel_2016_Module9_Financial_Charts.mp4',
            title: 'Financial Charts',
            skillKeys: [EXCEL_OVERALL, EXCEL_SORTING],
        },
        {
            originalName: 'excel_2016_Module9_Financial_Functions.mp4',
            title: 'Financial Functions',
            skillKeys: [EXCEL_OVERALL, EXCEL_FORMULAS],
        },
        {
            originalName: 'excel_2016_Module9_Forecasting.mp4',
            title: 'Forecasting',
            skillKeys: [EXCEL_OVERALL, EXCEL_FORMULAS],
        },
        {
            originalName: 'excel_2016_Module9_Freeze_Panes.mp4',
            title: 'Freeze Panes',
            skillKeys: [EXCEL_OVERALL, EXCEL_ENTERING],
        },
        {
            originalName: 'excel_2016_Module9_IF_Statement.mp4',
            title: 'IF Statements',
            skillKeys: [EXCEL_OVERALL, EXCEL_FORMULAS],
        },
        {
            originalName: 'excel_2016_Module9_Modern_Charts.mp4',
            title: 'Modern Charts',
            skillKeys: [EXCEL_OVERALL, EXCEL_SORTING],
        },
        {
            originalName: 'excel_2016_Module9_PivotTables.mp4',
            title: 'PivotTables',
            skillKeys: [EXCEL_OVERALL, EXCEL_SORTING],
        },
    ];

/** Course-material title for one skill video (assignment-gated for learners). */
export function digitalSkillsVideoTitle(title: string): string {
    return `${DIGITAL_SKILLS_VIDEO_TITLE_PREFIX}${title}`;
}

/** Media original names that should be assigned for a weak skill rating. */
export function originalNamesForSkillKey(skillKey: string): readonly string[] {
    return DIGITAL_SKILLS_VIDEO_CATALOGUE.filter(item =>
        item.skillKeys.includes(skillKey),
    ).map(item => item.originalName);
}

/** Normalizes the JSON column that stores extra assigned video material IDs. */
export function parseVideoMaterialIds(value: unknown): number[] {
    if (Array.isArray(value)) {
        return uniquePositiveIntegers(value);
    }
    if (typeof value === 'string' && value.trim().length > 0) {
        try {
            const parsed: unknown = JSON.parse(value);
            return Array.isArray(parsed) ? uniquePositiveIntegers(parsed) : [];
        } catch {
            return [];
        }
    }
    return [];
}

/** True when two assigned-video ID lists contain the same materials. */
export function videoMaterialIdsEqual(
    left: readonly number[],
    right: readonly number[],
): boolean {
    if (left.length !== right.length) {
        return false;
    }
    const rightSet = new Set(right);
    return left.every(id => rightSet.has(id));
}

function uniquePositiveIntegers(values: readonly unknown[]): number[] {
    return [
        ...new Set(
            values.filter(
                (item): item is number =>
                    typeof item === 'number' && Number.isInteger(item) && item > 0,
            ),
        ),
    ];
}
