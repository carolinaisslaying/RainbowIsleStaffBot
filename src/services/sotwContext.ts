import type { Client } from "discord.js";
import type { StaffBotConfig } from "../config/guildConfig.js";
import type { StaffDoc, StaffOfWeekDoc } from "../db/types.js";
import { fetchPublicMember, resolveTier, wearsOnLeaveRole } from "../domain/permissions.js";
import { activeLeaveFor, leaveOverlapping, pendingSpansOverlapping } from "../domain/leave.js";
import { weekLeave } from "../domain/leaveDays.js";
import { findStaffById, listActiveStaff } from "../domain/staff.js";
import { previousWeekWindow, weekWindowFor, type WeekWindow } from "../domain/weekly.js";
import {
    barredIds,
    barredAsTrial,
    eligibilityFor,
    handoffSettled,
    isHolding,
    targetWeeks,
    type Candidate,
    type Eligibility
} from "../domain/staffOfWeek.js";
import { findWeek, findWeeks, toHolderRecord } from "../domain/staffOfWeekStore.js";
import { sotwHandedOff } from "./notifications.js";
import { staffDisplayName } from "../discord/displayName.js";
import { countMinutesBetween } from "../domain/activity.js";
import {
    DEPARTMENT_LABEL,
    DEPARTMENTS,
    departmentEnabled,
    inDepartment,
    openDepartments
} from "../domain/departments.js";
import { countLabel, countingEnabled } from "../domain/participation.js";
import type { DepartmentStanding } from "../render/sotwCards.js";
import { participationCounts } from "./participationService.js";

/** The facts `eligibilityFor` needs, gathered from Discord and the database. */

export interface WeekSlots {
    current: WeekWindow;
    next: WeekWindow;
    handedOff: boolean;
}

export async function weekSlots(config: StaffBotConfig, now = new Date()): Promise<WeekSlots> {
    const calendarWeek = weekWindowFor(now, config);
    const previous = previousWeekWindow(now, config);
    const following = weekWindowFor(calendarWeek.end, config);
    const handedOff = handoffSettled({
        claimed: await sotwHandedOff(calendarWeek.start),
        now,
        weekStart: calendarWeek.start
    });
    const slots = targetWeeks({
        previousStart: previous.start,
        currentStart: calendarWeek.start,
        nextStart: following.start,
        currentHandedOff: handedOff
    });
    return {
        current: weekWindowFor(slots.current, config),
        next: weekWindowFor(slots.next, config),
        handedOff
    };
}

export async function candidateFor(
    client: Client,
    config: StaffBotConfig,
    staff: StaffDoc,
    week: WeekWindow
): Promise<Candidate> {
    const member = await fetchPublicMember(client, config, staff.discordId);
    // Leave removes the department role, which is the role tiers read. Somebody
    // on leave now is still staff, and whether their leave touches the week
    // being assigned is the leave rule's question, not this one's.
    const resolved = resolveTier(staff.discordId, member, config);
    const tier = resolved === "none" && wearsOnLeaveRole(member, config) ? "staff" : resolved;

    const [counting, pending] = await Promise.all([
        leaveOverlapping(staff._id, week.start, week.end),
        pendingSpansOverlapping(staff._id, week.start, week.end)
    ]);
    const exempt = weekLeave(counting, week.start, week.end, config.minimumLeaveDays).exempt;
    const exemptIfApproved = weekLeave(
        [...counting, ...pending],
        week.start,
        week.end,
        config.minimumLeaveDays
    ).exempt;

    const leave = wearsOnLeaveRole(member, config) ? await activeLeaveFor(staff._id) : null;

    return {
        staffId: staff._id.toHexString(),
        active: staff.active,
        tier,
        barredAsTrial: barredAsTrial({
            trialRole: config.trialStaffRole,
            allowTrial: config.staffOfWeekAllowTrialStaff,
            wornRoles: member ? [...member.roles.cache.keys()] : [],
            rolesTakenByLeave: leave?.removedRoles ?? []
        }),
        exemptByLeave: exempt,
        pendingLeave: !exempt && exemptIfApproved
    };
}

/** The credited holders of exactly the two week slots before `week`. */
export async function barredFor(week: WeekWindow, config: StaffBotConfig): Promise<Set<string>> {
    const first = previousWeekWindow(week.start, config).start;
    const second = previousWeekWindow(first, config).start;
    const docs = await findWeeks([first, second]);
    return barredIds([
        toHolderRecord(docs.get(first.getTime()) ?? null),
        toHolderRecord(docs.get(second.getTime()) ?? null)
    ]);
}

export async function eligibilityOf(
    client: Client,
    config: StaffBotConfig,
    staff: StaffDoc,
    week: WeekWindow,
    barred?: Set<string>
): Promise<Eligibility> {
    return eligibilityFor(
        await candidateFor(client, config, staff, week),
        barred ?? (await barredFor(week, config))
    );
}

export async function rosterFor(
    client: Client,
    config: StaffBotConfig,
    week: WeekWindow
): Promise<{ staff: StaffDoc; eligibility: Eligibility }[]> {
    const barred = await barredFor(week, config);
    const roster = [];
    for (const staff of await listActiveStaff()) {
        roster.push({ staff, eligibility: await eligibilityOf(client, config, staff, week, barred) });
    }
    return roster;
}

export async function currentHolder(
    config: StaffBotConfig,
    now = new Date()
): Promise<{ doc: StaffOfWeekDoc; staff: StaffDoc; week: WeekWindow } | null> {
    const week = weekWindowFor(now, config);
    const doc = await findWeek(week.start);
    if (!doc || !doc.staffId || !isHolding(doc.status)) return null;
    const staff = await findStaffById(doc.staffId);
    return staff ? { doc, staff, week } : null;
}

export async function nameOf(client: Client, config: StaffBotConfig, staff: StaffDoc): Promise<string> {
    return staffDisplayName(client, config, staff.discordId, `<@${staff.discordId}>`);
}

/**
 * Everybody who can be picked, split by department, each with the figure their
 * department is judged on this week so far: minutes for Moderation, tickets or
 * appeals taken part in for the others. Somebody in two departments is in both.
 * A department whose role is unset is left out, so it draws no heading.
 */
export async function departmentStandings(
    client: Client,
    config: StaffBotConfig,
    roster: { staff: StaffDoc; eligibility: Eligibility }[],
    since: Date,
    now: Date
): Promise<DepartmentStanding[]> {
    const eligible = roster.flatMap((entry) =>
        entry.eligibility.eligible ? [{ staff: entry.staff, eligibility: entry.eligibility }] : []
    );
    const names = new Map<string, string>();
    for (const entry of eligible) {
        names.set(entry.staff._id.toHexString(), await nameOf(client, config, entry.staff));
    }

    const sections: DepartmentStanding[] = [];
    for (const department of DEPARTMENTS) {
        if (!departmentEnabled(config, department)) continue;
        const members = eligible.filter((entry) => inDepartment(entry.staff, department));
        const barred = roster.filter(
            (entry) => !entry.eligibility.eligible && inDepartment(entry.staff, department)
        );
        const also = (staff: StaffDoc) =>
            [...openDepartments(staff)]
                .filter((other) => other !== department)
                .map((other) => DEPARTMENT_LABEL[other]);

        if (department === "moderation") {
            const rows = [];
            for (const entry of members) {
                const minutes = await countMinutesBetween(entry.staff._id, since, now);
                rows.push({
                    name: names.get(entry.staff._id.toHexString()) ?? "",
                    figure: `${minutes} min`,
                    value: minutes,
                    pendingLeave: entry.eligibility.pendingLeave,
                    also: also(entry.staff)
                });
            }
            let barredCounted = 0;
            for (const entry of barred) {
                if ((await countMinutesBetween(entry.staff._id, since, now)) > 0) barredCounted += 1;
            }
            sections.push({ department, counted: true, rows, barredCounted });
            continue;
        }

        if (!countingEnabled(config, department)) {
            sections.push({ department, counted: false, rows: [] });
            continue;
        }
        const counts = await participationCounts(weekWindowFor(since, config).start, department);
        sections.push({
            department,
            counted: true,
            rows: members.map((entry) => {
                const count = counts.get(entry.staff._id.toHexString()) ?? 0;
                return {
                    name: names.get(entry.staff._id.toHexString()) ?? "",
                    figure: countLabel(department, count),
                    value: count,
                    pendingLeave: entry.eligibility.pendingLeave,
                    also: also(entry.staff)
                };
            }),
            barredCounted: barred.filter((entry) => (counts.get(entry.staff._id.toHexString()) ?? 0) > 0).length
        });
    }
    return sections;
}
