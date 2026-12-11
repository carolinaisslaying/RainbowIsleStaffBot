import type { ObjectId } from "mongodb";
import type { ShiftDoc } from "../db/types.js";

/**
 * Boot reconciliation, as a pure plan.
 *
 * The container restarts. Roles outlive the process, open shift documents
 * outlive the process, and the two drift apart whenever the bot dies mid-shift.
 * Planning the repair separately from applying it means the interesting logic
 * is testable against a seeded fixture rather than only against a live guild.
 */

export interface ReconcileInput {
    /** Discord IDs currently holding moderationAvailabilityRole in the public guild. */
    roleHolders: string[];
    /** Every shift document with endedAt: null. */
    openShifts: ShiftDoc[];
    /** staffId hex to current Discord ID, for the open shifts we know about. */
    staffDiscordIds: Map<string, string>;
    /** Discord IDs still present in the public guild. */
    presentMembers: Set<string>;
    maxShiftHours: number;
    now: Date;
}

export interface ReconcilePlan {
    /** Wearing the role with no open shift: strip it. */
    stripRoleFrom: string[];
    /** Open shift, member no longer holds the role or has left: close reconciled. */
    closeReconciled: { shiftId: ObjectId; staffId: ObjectId; reason: "reconciled" }[];
    /** Open shift older than the ceiling: close max_duration. */
    closeMaxDuration: { shiftId: ObjectId; staffId: ObjectId; reason: "max_duration" }[];
}

export function planReconciliation(input: ReconcileInput): ReconcilePlan {
    const plan: ReconcilePlan = {
        stripRoleFrom: [],
        closeReconciled: [],
        closeMaxDuration: []
    };

    const maxDurationMs = input.maxShiftHours * 3_600_000;
    const holders = new Set(input.roleHolders);
    const discordIdsWithOpenShift = new Set<string>();

    for (const shift of input.openShifts) {
        const staffKey = shift.staffId.toHexString();
        const discordId = input.staffDiscordIds.get(staffKey);

        // Step 3 first: the ceiling applies whether or not the role survived.
        const age = input.now.getTime() - shift.startedAt.getTime();
        if (age > maxDurationMs) {
            plan.closeMaxDuration.push({
                shiftId: shift._id,
                staffId: shift.staffId,
                reason: "max_duration"
            });
            continue;
        }

        // Step 2: the member left the guild, or lost the role while we were down.
        if (!discordId || !input.presentMembers.has(discordId) || !holders.has(discordId)) {
            plan.closeReconciled.push({
                shiftId: shift._id,
                staffId: shift.staffId,
                reason: "reconciled"
            });
            continue;
        }

        discordIdsWithOpenShift.add(discordId);
    }

    // Step 1: wearing the role with nothing backing it.
    for (const holder of holders) {
        if (!discordIdsWithOpenShift.has(holder)) plan.stripRoleFrom.push(holder);
    }

    return plan;
}

/**
 * Leave role restoration, as a pure plan. A role deleted while the member was
 * away must not block the rest of the restore; it is recorded and reported.
 */
export function planRoleRestore(
    removedRoles: string[],
    existingRoleIds: Set<string>
): { restore: string[]; errors: string[] } {
    const restore: string[] = [];
    const errors: string[] = [];
    for (const roleId of removedRoles) {
        if (existingRoleIds.has(roleId)) restore.push(roleId);
        else errors.push(roleId);
    }
    return { restore, errors };
}

/**
 * Which roles leave activation strips: every department role the member holds
 * plus every rank they actually hold. The snapshot is exactly what was
 * removed, so a member who never had a given rank does not acquire it on
 * return. The appeals server's pass uses the same rule with its own base role
 * and ranks.
 */
export function planLeaveRoleRemoval(
    memberRoleIds: ReadonlySet<string>,
    departmentRoles: string | readonly string[],
    staffRankRoles: readonly string[]
): string[] {
    const remove: string[] = [];
    const bases = typeof departmentRoles === "string" ? [departmentRoles] : departmentRoles;
    for (const role of [...bases, ...staffRankRoles]) {
        if (role && memberRoleIds.has(role) && !remove.includes(role)) remove.push(role);
    }
    return remove;
}

/**
 * What a restore asks for: the snapshot, plus each base role that goes back
 * whether or not the snapshot names it. Leave that activated before a role was
 * configured, or a role pulled by hand while the member was away, would
 * otherwise leave them locked out of the department they just returned to.
 * The base roles come from the departments they were in when leave started,
 * never from now, so a role change during leave cannot widen the restore.
 */
export function rolesToRestore(removedRoles: readonly string[], baseRoles: readonly string[]): string[] {
    const wanted = [...removedRoles];
    for (const role of baseRoles) if (role && !wanted.includes(role)) wanted.push(role);
    return wanted;
}

/**
 * Roles somebody on active leave is wearing again that leave took: handed back
 * by hand while they were away, or by a restore that raced the activation.
 * Only what this leave took, or a base role of a department they were in when
 * it started, ever comes off; a role somebody gave them for another reason is
 * not this bot's to take.
 */
export function planLeaveReStrip(
    memberRoleIds: ReadonlySet<string>,
    removedRoles: readonly string[],
    baseRoles: readonly string[]
): string[] {
    return rolesToRestore(removedRoles, baseRoles).filter((role) => memberRoleIds.has(role));
}
