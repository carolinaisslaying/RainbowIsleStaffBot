import type { StaffBotConfig } from "../config/guildConfig.js";
import { inDepartment, type Department, type DepartmentSpan } from "./departments.js";

/**
 * Taking part in Community tickets and appeals, as pure rules.
 *
 * Counted from who posted in which channel, never from what anybody wrote: the
 * bot has no Message Content intent, and this does not need one. A channel
 * counts once per person per accounting week however many messages they post
 * in it. The figure is for Executives choosing Staff of the Week, for
 * information only: it never feeds the draw, eligibility or a warning.
 */

export type CountedDepartment = Extract<Department, "community" | "appeals">;

export const COUNTED_DEPARTMENTS: readonly CountedDepartment[] = ["community", "appeals"];

type CountConfig = Pick<
    StaffBotConfig,
    | "publicGuildId"
    | "appealsGuildId"
    | "ticketCategoryId"
    | "communityTicketPrefixes"
    | "appealsCategoryIds"
    | "communityDepartmentRole"
    | "appealsDepartmentRole"
>;

/** Whether a department's count is switched on. Every key it needs must be set. */
export function countingEnabled(config: CountConfig, department: CountedDepartment): boolean {
    if (department === "community") {
        return (
            config.communityDepartmentRole !== "" &&
            config.ticketCategoryId !== "" &&
            config.communityTicketPrefixes.length > 0
        );
    }
    return config.appealsDepartmentRole !== "" && config.appealsGuildId !== "" && config.appealsCategoryIds.length > 0;
}

/**
 * Which department's count a channel feeds, or null.
 *
 * A thread is judged as its parent: the caller passes the parent's name and
 * category. The name is the channel's name as the cache holds it when the
 * message arrives, so a ticket renamed on close credits nobody afterwards and
 * one renamed into a Community prefix counts from the rename on. Nothing is
 * re-checked later and nothing is taken back.
 */
export function participationDepartment(
    config: CountConfig,
    where: { guildId: string | null; categoryId: string | null; channelName: string }
): CountedDepartment | null {
    if (!where.guildId || !where.categoryId) return null;
    if (where.guildId === config.publicGuildId) {
        if (!countingEnabled(config, "community")) return null;
        if (where.categoryId !== config.ticketCategoryId) return null;
        const name = where.channelName.toLowerCase();
        return config.communityTicketPrefixes.some((prefix) => prefix && name.startsWith(prefix.toLowerCase()))
            ? "community"
            : null;
    }
    if (config.appealsGuildId && where.guildId === config.appealsGuildId) {
        if (!countingEnabled(config, "appeals")) return null;
        return config.appealsCategoryIds.includes(where.categoryId) ? "appeals" : null;
    }
    return null;
}

/**
 * Whether a member's message in a counted channel credits them: only somebody
 * still on the team and in the department the channel counts for. A moderator
 * answering in a Community ticket is not credited unless they are in Community
 * too. Read off the stored record, so a message costs no Discord request.
 */
export function creditable(
    staff: { active: boolean; departments?: DepartmentSpan[] | null },
    department: CountedDepartment
): boolean {
    return staff.active && inDepartment(staff, department);
}

/** "11 tickets", "1 appeal". */
export function countLabel(department: CountedDepartment, count: number): string {
    const noun = department === "community" ? "ticket" : "appeal";
    return `${count} ${noun}${count === 1 ? "" : "s"}`;
}

/** "took part in 6 Community tickets", for the `/sotw set` confirmation. */
export function tookPartLine(department: CountedDepartment, count: number): string {
    return department === "community"
        ? `took part in ${count} Community ticket${count === 1 ? "" : "s"}`
        : `took part in ${count} appeal${count === 1 ? "" : "s"}`;
}

/** How many weeks of rows are kept: the Staff of the Week lookback and a margin. */
export const PARTICIPATION_KEEP_WEEKS = 12;

export function participationCutoff(weekStart: Date): Date {
    return new Date(weekStart.getTime() - PARTICIPATION_KEEP_WEEKS * 7 * 86_400_000);
}

/**
 * The `/sotw set` confirmation's line about last week, one clause per
 * department the person is in. Moderation is minutes against the minimum; the
 * others are what they took part in, or "not counted" while the count is off,
 * never a zero that would read as doing nothing.
 */
export function lastWeekSummary(input: {
    moderationMinutes: number | null;
    target: number;
    counts: { department: CountedDepartment; count: number | null }[];
}): string {
    const parts: string[] = [];
    if (input.moderationMinutes !== null) parts.push(`${input.moderationMinutes} of ${input.target} minutes`);
    for (const { department, count } of input.counts) {
        parts.push(
            count === null
                ? `${department === "community" ? "Community tickets" : "appeals"} not counted`
                : tookPartLine(department, count)
        );
    }
    const figures = parts.length > 0 ? `Last week: ${parts.join("; ")}. ` : "";
    const minimum =
        input.moderationMinutes !== null ? "They do not need to meet the minimum to be picked. " : "";
    return `-# ${figures}${minimum}The bot tells them when the week starts.`;
}
