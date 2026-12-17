import { ContainerBuilder } from "discord.js";
import { separator, text } from "./cards.js";
import { DEPARTMENT_COLOUR } from "./theme.js";
import { DEPARTMENT_EMOJI, EMOJI } from "./emoji.js";
import { DEPARTMENT_LABEL } from "../domain/departments.js";
import type { CountedDepartment } from "../domain/participation.js";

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

const MEANING: Record<CountedDepartment, string> = {
    community: "Community tickets each person sent at least one message in this week.",
    appeals: "Appeals each person sent at least one message in this week."
};

const EMPTY: Record<CountedDepartment, string> = {
    community: "_Nobody in Community took part in a ticket this week._",
    appeals: "_Nobody in Appeals took part in an appeal this week._"
};

/**
 * No padlock here. Hiding yourself hides your minutes from the public
 * leaderboard, and ticket and appeal counts have no public version, so a lock
 * beside one would mark a secret that does not exist.
 *
 * One container per department, in that department's colour, so each section
 * says whose figures it holds before anybody reads the heading. Kept apart
 * from the minutes rather than as a column beside them: a ticket and a minute measure different things, and one
 * table would rank them against each other.
 */
export function departmentLogContainer(section: DepartmentLogSection): ContainerBuilder {
    const heading =
        `### ${DEPARTMENT_EMOJI[section.department]} ${DEPARTMENT_LABEL[section.department]}\n` +
        `-# ${MEANING[section.department]}`;
    const container = new ContainerBuilder()
        .setAccentColor(DEPARTMENT_COLOUR[section.department])
        .addTextDisplayComponents(text(heading))
        .addSeparatorComponents(separator());

    if (!section.counted) {
        container.addTextDisplayComponents(text("_Not counted._"));
        return container;
    }
    // Everybody on zero is said once, not listed: a column of zeros reads as
    // a fault before it reads as a quiet week.
    if (section.rows.every((row) => row.count === 0)) {
        container.addTextDisplayComponents(text(EMPTY[section.department]));
        return container;
    }
    const line = (row: CountRowView) =>
        `${row.rank}. **${row.label}**` +
        (row.staffOfWeek ? ` ${EMOJI.staffOfWeek}` : "") +
        ` ${row.figure}`;
    // Blocks of 25 for the same reason the minutes are: a text display holds
    // 4000 characters, and a block opening at "26." carries the numbering on.
    for (let start = 0; start < section.rows.length; start += 25) {
        container.addTextDisplayComponents(text(section.rows.slice(start, start + 25).map(line).join("\n")));
    }
    return container;
}
