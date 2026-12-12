import type { Client, Guild, GuildMember } from "discord.js";
import { readMember } from "../discord/roles.js";
import { loadConfig, type StaffBotConfig } from "../config/guildConfig.js";
import type { StaffDoc } from "../db/types.js";
import { pendingOrApprovedLeaveFor } from "../domain/leave.js";
import { isBootstrapAdmin, membershipOf, wearsOnLeaveRole } from "../domain/permissions.js";
import { openDepartments, type Department } from "../domain/departments.js";
import {
    departmentExitsOverThreshold,
    departmentPlan,
    isOnLeaveNow,
    leaveCloseDue,
    retirementAction,
    staffRolesProblem,
    sweepOverThreshold,
    type MemberReading,
    type RetirementAction
} from "../domain/retirement.js";
import { listAllStaff, listRetiredStaff, retireStaff, returnStaff, syncDepartments } from "../domain/staff.js";
import { cancelLeave, endLeave } from "./leaveService.js";
import { finishShift } from "./shiftService.js";
import { refreshToolbarSoon, removeToolbar } from "./toolbarService.js";
import { log } from "../log.js";

/**
 * Keeps `StaffDoc.active` true to the facts: a live reading from the member
 * events, and a sweep at boot and at week close for whatever those missed while
 * the bot was down. The sweep's first run is also what retires everybody who
 * went out of date before this existed.
 *
 * Retiring tells nobody. The audit row is the record, and the role change is
 * already visible in Discord.
 */

const CLOSED_LEAVE_REASON = "No longer on the team.";

export type SweepBlock =
    | { kind: "roles"; reason: string }
    | {
          kind: "threshold";
          discordIds: string[];
          roster: number;
          /** Departments a sweep would empty too fast, when that is what stopped it. */
          departments?: Department[];
      };

export type SweepOutcome = {
    retired: number;
    returned: number;
    block: SweepBlock | null;
};

/** The last sweep's answer, for `/dev status`. A boot always runs one first. */
let lastBlock: SweepBlock | null = null;

export function sweepBlock(): SweepBlock | null {
    return lastBlock;
}

interface Decision {
    action: RetirementAction;
    /** What the record's departments should become, or null to leave them. */
    departments: Set<Department> | null;
}

async function decide(
    config: StaffBotConfig,
    staff: StaffDoc,
    reading: MemberReading,
    member: GuildMember | null,
    now: Date
): Promise<Decision> {
    const membership = membershipOf(member, config);
    const resolved: MemberReading =
        reading.kind === "present" ? { kind: "present", hasTier: membership.tier !== "none" } : reading;
    const seeded = isBootstrapAdmin(staff.discordId);
    const onLeave = isOnLeaveNow(
        await pendingOrApprovedLeaveFor(staff._id),
        wearsOnLeaveRole(member, config),
        now
    );
    const action = retirementAction({ active: staff.active, seeded, onLeave, reading: resolved });
    // Retiring closes every department; anything else follows the roles.
    const departments =
        action.kind === "retire"
            ? new Set<Department>()
            : departmentPlan({
                  seeded,
                  onLeave,
                  reading: resolved,
                  tier: membership.tier,
                  held: membership.departments
              });
    return { action, departments };
}

/** Whether a plan moves somebody's departments at all. */
function departmentsMove(staff: StaffDoc, planned: Set<Department> | null): boolean {
    if (!planned) return false;
    const open = openDepartments(staff);
    if (!staff.departments) return true;
    if (open.size !== planned.size) return true;
    for (const department of planned) if (!open.has(department)) return true;
    return false;
}

/**
 * End a retired person's shift. It keeps its minutes, and the summary card it
 * returns goes nowhere: all DMs stop on retirement. Idempotent, so a failure here
 * is finished by the next sweep.
 */
async function closeShift(
    client: Client,
    config: StaffBotConfig,
    staff: StaffDoc,
    now: Date
): Promise<void> {
    try {
        await finishShift(client, config, staff, "You", "retired", now);
    } catch (error) {
        log.error(`Closing the shift of retired ${staff._id.toHexString()} failed`, error);
    }
}

/**
 * Close the leave of anybody retired for longer than `LEAVE_CLOSE_DELAY_MS`.
 *
 * Runs on the minute with the other leave transitions and goes by `retiredAt`, so
 * a restart in the middle loses nothing. Cancelled leave cannot be brought back,
 * and moving somebody between roles in two steps retires them for a moment; by
 * the time this looks they have returned and are not on the list.
 */
export async function closeLeaveOfRetired(
    client: Client,
    config: StaffBotConfig,
    now = new Date()
): Promise<void> {
    for (const staff of await listRetiredStaff()) {
        if (!leaveCloseDue(staff.retiredAt, now)) continue;
        for (const leave of await pendingOrApprovedLeaveFor(staff._id)) {
            try {
                if (leave.status === "active") {
                    // Only leaving the server retires somebody who is on leave,
                    // and then there is nobody to give roles back to.
                    if (staff.retiredCause === "left_server") {
                        await endLeave(client, config, leave, {
                            kind: "retired",
                            reason: CLOSED_LEAVE_REASON
                        });
                    }
                } else {
                    await cancelLeave(client, config, leave, null, CLOSED_LEAVE_REASON);
                }
            } catch (error) {
                log.error(`Closing leave ${leave._id.toHexString()} on retirement failed`, error);
            }
        }
    }
}

async function apply(
    client: Client,
    config: StaffBotConfig,
    staff: StaffDoc,
    decision: Decision,
    now: Date
): Promise<void> {
    const { action } = decision;
    if (decision.departments && departmentsMove(staff, decision.departments)) {
        const moved = await syncDepartments(staff, decision.departments, now);
        // Somebody who left Moderation and stayed on the team has no shift to
        // keep open and no rings for the toolbar to draw.
        if (moved.closed.includes("moderation") && action.kind !== "retire") {
            await closeShift(client, config, staff, now);
        }
        if (moved.opened.length > 0 || moved.closed.length > 0) refreshToolbarSoon(client, staff._id);
    }
    if (action.kind === "retire") {
        const retired = await retireStaff(staff._id, action.cause, now);
        if (retired) {
            await closeShift(client, config, retired, now);
            void removeToolbar(client, staff._id).catch((error) =>
                log.error("Removing the toolbar of a retired member failed", error)
            );
        }
    } else if (action.kind === "return") {
        await returnStaff(staff, now);
        refreshToolbarSoon(client, staff._id);
    }
}

/**
 * Apply one member event. Stands down when the role settings cannot be trusted,
 * because a deleted role fires an update for everybody who wore it.
 */
export async function applyLiveReading(
    client: Client,
    config: StaffBotConfig,
    guild: Guild,
    staff: StaffDoc,
    member: GuildMember | null,
    now = new Date()
): Promise<void> {
    const problem = staffRolesProblem(config, new Set(guild.roles.cache.keys()));
    if (problem) {
        log.warn(`Not updating who is on the team from a member event: ${problem}`);
        return;
    }
    const reading: MemberReading = member
        ? { kind: "present", hasTier: false }
        : { kind: "absent" };
    const decision = await decide(config, staff, reading, member, now);
    if (decision.departments && departmentsMove(staff, decision.departments)) {
        log.info(
            `Departments for ${staff._id.toHexString()}: ` +
                `${[...openDepartments(staff)].join(", ") || "none"} -> ` +
                `${[...decision.departments].join(", ") || "none"}`
        );
    }
    await apply(client, config, staff, decision, now);
}

let resyncTimer: NodeJS.Timeout | null = null;

/** How long a burst of configuration changes is left to settle before one re-read. */
export const RESYNC_DELAY_MS = 10_000;

/**
 * Re-read every record shortly after a key in `MEMBERSHIP_KEYS` changes. An
 * import or a run of `/config add` writes several in a row, so the timer
 * restarts on each and the sweep runs once. It is the same sweep boot and the
 * week close run, with every guard it has: a role that is unset or deleted, or
 * more than a quarter of a department leaving at once, stops it and shows on
 * `/dev status`.
 */
export function resyncTeamSoon(client: Client): void {
    if (resyncTimer) clearTimeout(resyncTimer);
    resyncTimer = setTimeout(() => {
        resyncTimer = null;
        void (async () => {
            try {
                await runRetirementSweep(client, await loadConfig());
            } catch (error) {
                log.error("Re-reading the team after a configuration change failed", error);
            }
        })();
    }, RESYNC_DELAY_MS);
    resyncTimer.unref?.();
}

/**
 * Check every record against Discord. Decides the whole roster before writing
 * anything, so a sweep that stops has changed nothing. `pastThreshold` is an
 * administrator confirming the list; it never overrides untrustworthy roles.
 */
export async function runRetirementSweep(
    client: Client,
    config: StaffBotConfig,
    options: { pastThreshold?: boolean } = {},
    now = new Date()
): Promise<SweepOutcome> {
    const plan = await planRetirementSweep(client, config, now);
    if (plan.block?.kind === "roles") {
        lastBlock = plan.block;
        log.error(`Not updating who is on the team: ${plan.block.reason}`);
        return { retired: 0, returned: 0, block: plan.block };
    }

    // Coming back is safe whatever is wrong with the retirements.
    for (const { staff, decision } of plan.returning) await apply(client, config, staff, decision, now);

    if (plan.block && !options.pastThreshold) {
        lastBlock = plan.block;
        log.error(
            `Not retiring ${plan.retiring.length} of ${plan.block.roster} staff at once. ` +
                "That looks like a fault; /dev status lists them and can confirm it."
        );
        return { retired: 0, returned: plan.returning.length, block: plan.block };
    }

    for (const { staff, decision } of plan.retiring) await apply(client, config, staff, decision, now);
    for (const { staff, decision } of plan.moving) await apply(client, config, staff, decision, now);

    // Finishes anything a failure left behind on an earlier retirement.
    for (const staff of await listRetiredStaff()) await closeShift(client, config, staff, now);

    lastBlock = null;
    log.info(
        `Who is on the team: ${plan.retiring.length} retired, ${plan.returning.length} returned.`
    );
    return { retired: plan.retiring.length, returned: plan.returning.length, block: null };
}

export async function planRetirementSweep(
    client: Client,
    config: StaffBotConfig,
    now = new Date()
): Promise<{
    block: SweepBlock | null;
    retiring: { staff: StaffDoc; decision: Decision }[];
    returning: { staff: StaffDoc; decision: Decision }[];
    /** On the team either side, with their departments changing. */
    moving: { staff: StaffDoc; decision: Decision }[];
}> {
    const guild = await client.guilds.fetch(config.publicGuildId);
    const problem = staffRolesProblem(config, new Set((await guild.roles.fetch()).keys()));
    if (problem) {
        return { block: { kind: "roles", reason: problem }, retiring: [], returning: [], moving: [] };
    }

    const everyone = await listAllStaff();
    const retiring: { staff: StaffDoc; decision: Decision }[] = [];
    const returning: { staff: StaffDoc; decision: Decision }[] = [];
    const moving: { staff: StaffDoc; decision: Decision }[] = [];
    const exits: Department[] = [];
    const exiting = new Set<string>();
    const openCounts: Partial<Record<Department, number>> = {};
    for (const staff of everyone) {
        if (staff.active) {
            for (const department of openDepartments(staff)) {
                openCounts[department] = (openCounts[department] ?? 0) + 1;
            }
        }
        const read = await readMember(client, guild.id, staff.discordId);
        const member = read.kind === "present" ? read.member : null;
        const reading: MemberReading =
            read.kind === "present" ? { kind: "present", hasTier: false } : read;
        const decision = await decide(config, staff, reading, member, now);
        if (decision.action.kind === "retire") retiring.push({ staff, decision });
        else if (decision.action.kind === "return") returning.push({ staff, decision });
        else if (departmentsMove(staff, decision.departments)) moving.push({ staff, decision });

        // A record written before departments existed is only being filled
        // in, not leaving anything, so it never counts as an exit.
        if (staff.active && staff.departments && decision.departments) {
            for (const department of openDepartments(staff)) {
                if (!decision.departments.has(department)) {
                    exits.push(department);
                    if (decision.action.kind !== "retire") exiting.add(staff.discordId);
                }
            }
        }
    }

    const roster = everyone.filter(
        (staff) => staff.active && !isBootstrapAdmin(staff.discordId)
    ).length;
    const emptied = departmentExitsOverThreshold(exits, openCounts);
    const overRoster = sweepOverThreshold(retiring.length, roster);
    const block: SweepBlock | null =
        overRoster || emptied.length > 0
            ? {
                  kind: "threshold",
                  discordIds: [
                      ...new Set([...retiring.map(({ staff }) => staff.discordId), ...exiting])
                  ],
                  roster,
                  ...(emptied.length > 0 ? { departments: emptied } : {})
              }
            : null;
    // Over the threshold, department moves wait with the retirements: a
    // deleted Community role is the same fault as a deleted Moderation one.
    return { block, retiring, returning, moving };
}
