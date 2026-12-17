import { ContainerBuilder } from "discord.js";
import {
    V2_FLAGS,
    leaderboardRowLine,
    separator,
    text,
    type LeaderboardRowView,
    type RenderedMessage,
    type TopLevelComponent
} from "./cards.js";
import { DEPARTMENT_COLOUR } from "./theme.js";
import { DEPARTMENT_EMOJI, EMOJI } from "./emoji.js";
import { DEPARTMENT_LABEL } from "../domain/departments.js";
import type { CountedDepartment } from "../domain/participation.js";
import { formatMinutes } from "../time/format.js";

/** One person's line in a department's section of the leaderboard log. */
export interface CountRowView {
    rank: number;
    label: string;
    count: number;
    /** Already worded: "3 tickets", "1 appeal". */
    figure: string;
    staffOfWeek: boolean;
}

/**
 * A department's count for the closed week, under the log's minutes. `counted:
 * false` is a count switched off, which reads "Not counted." rather than as
 * everybody on zero.
 */
export interface DepartmentLogSection {
    department: CountedDepartment;
    counted: boolean;
    rows: CountRowView[];
}

export interface ModerationLogSection {
    rows: LeaderboardRowView[];
    totalMinutes: number;
    /** Who hid themselves, and what the reader may do with that. */
    footnote: string;
}

const MEANING: Record<CountedDepartment, string> = {
    community: "Counts the Community tickets each person sent at least one message in.",
    appeals: "Counts the appeals each person sent at least one message in."
};

const EMPTY: Record<CountedDepartment, string> = {
    community: "_Nobody in Community took part in a ticket this week._",
    appeals: "_Nobody in Appeals took part in an appeal this week._"
};

const UNIT: Record<CountedDepartment, [string, string]> = {
    community: ["ticket", "tickets"],
    appeals: ["appeal", "appeals"]
};

/** Rows in blocks of 25: a text display holds 4000 characters, and a block opening at "26." carries the numbering on. */
function addRows(container: ContainerBuilder, lines: string[]): void {
    for (let start = 0; start < lines.length; start += 25) {
        container.addTextDisplayComponents(text(lines.slice(start, start + 25).join("\n")));
    }
}

/**
 * Every department's card has the same shape, so the three read as one record:
 * its emoji and name, a summary line, a divider, the rows, then one footnote.
 * The accent is the department's own colour, from its shield emoji.
 */
function sectionCard(
    department: keyof typeof DEPARTMENT_COLOUR,
    summary: string | null,
    body: string[],
    footnote: string
): ContainerBuilder {
    const heading = `### ${DEPARTMENT_EMOJI[department]} ${DEPARTMENT_LABEL[department]}`;
    const container = new ContainerBuilder()
        .setAccentColor(DEPARTMENT_COLOUR[department])
        .addTextDisplayComponents(text(summary ? `${heading}\n-# ${summary}` : heading))
        .addSeparatorComponents(separator());
    addRows(container, body);
    container.addTextDisplayComponents(text(`-# ${footnote}`));
    return container;
}

export function moderationLogContainer(section: ModerationLogSection): ContainerBuilder {
    return sectionCard(
        "moderation",
        `${section.rows.length} tracked, ${formatMinutes(section.totalMinutes)} between them`,
        section.rows.map(leaderboardRowLine),
        section.footnote
    );
}

/**
 * No padlock here. Hiding yourself hides your minutes from the public
 * leaderboard, and ticket and appeal counts have no public version, so a lock
 * beside one would mark a secret that does not exist.
 *
 * Kept apart from the minutes rather than as a column beside them: a ticket
 * and a minute measure different things, and one table would rank them
 * against each other.
 */
export function departmentLogContainer(section: DepartmentLogSection): ContainerBuilder {
    const { department } = section;
    if (!section.counted) {
        return sectionCard(department, null, ["_Not counted._"], MEANING[department]);
    }
    const total = section.rows.reduce((sum, row) => sum + row.count, 0);
    const [one, many] = UNIT[department];
    const summary = `${section.rows.length} tracked, ${total} ${total === 1 ? one : many} between them`;
    // Everybody on zero is said once, not listed: a column of zeros reads as
    // a fault before it reads as a quiet week.
    const body = section.rows.every((row) => row.count === 0)
        ? [EMPTY[department]]
        : section.rows.map(
              (row) =>
                  `${row.rank}. **${row.label}**` +
                  (row.staffOfWeek ? ` ${EMOJI.staffOfWeek}` : "") +
                  ` ${row.figure}`
          );
    return sectionCard(department, summary, body, MEANING[department]);
}

/**
 * The whole log once Community or Appeals is counted: the title and week once,
 * above the cards rather than inside Moderation's, then a card per department.
 */
export function leaderboardLogMessage(input: {
    title: string;
    windowLabel: string;
    moderation: ModerationLogSection;
    departments: DepartmentLogSection[];
}): RenderedMessage {
    const components: TopLevelComponent[] = [
        text(`## ${input.title}\n${input.windowLabel}`),
        moderationLogContainer(input.moderation),
        ...input.departments.map(departmentLogContainer)
    ];
    return { components, files: [], flags: V2_FLAGS };
}
