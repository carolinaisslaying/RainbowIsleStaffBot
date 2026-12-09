import type { Client, GuildMember } from "discord.js";
import type { StaffBotConfig } from "../config/guildConfig.js";
import { env } from "../config/env.js";
import { log } from "../log.js";
import { pendingOrApprovedLeaveFor } from "./leave.js";
import { findStaffByDiscordId } from "./staff.js";
import {
    departmentsFromRoles,
    leadsFromRoles,
    openDepartments,
    type Department
} from "./departments.js";

/**
 * Three tiers, always resolved against roles in the PUBLIC guild, never the
 * staff guild. setDefaultMemberPermissions is a first filter only; every
 * handler checks here as well. Never rely on the Discord permission gate alone.
 */

export type Tier = "none" | "staff" | "lead" | "executive";

export const TIER_RANK: Record<Tier, number> = {
    none: 0,
    staff: 1,
    lead: 2,
    executive: 3
};

function hasAnyRole(member: GuildMember, roleIds: string[]): boolean {
    return roleIds.some((roleId) => roleId && member.roles.cache.has(roleId));
}

/** Fetch the member in the public guild, wherever the interaction came from. */
export async function fetchPublicMember(
    client: Client,
    config: StaffBotConfig,
    userId: string
): Promise<GuildMember | null> {
    try {
        const guild = await client.guilds.fetch(config.publicGuildId);
        return await guild.members.fetch(userId);
    } catch (error) {
        log.debug(`Could not fetch public guild member ${userId}`, error);
        return null;
    }
}

/**
 * Deployment level escape hatch, from BOOTSTRAP_ADMIN_IDS. Independent of the
 * guildConfig document, so it still works when that document is empty or wrong.
 */
export function isBootstrapAdmin(userId: string): boolean {
    return env.bootstrapAdminIds.includes(userId);
}

/**
 * Whether a `seededOnly` command may run for this caller.
 *
 * Pure, and taking both facts as arguments, so the one case that matters can be
 * tested without an environment: a deployment that names **no** administrators
 * falls back to the command's tier rather than refusing everybody. Locking
 * configuration to a list nobody is on would leave the bot unconfigurable,
 * including by the person trying to name the first administrator, and the
 * config command is the only way to fix the setting that caused it.
 */
export function seededGatePermits(options: {
    seededOnly: boolean;
    anyAdminsConfigured: boolean;
    callerIsAdmin: boolean;
}): boolean {
    if (!options.seededOnly) return true;
    if (!options.anyAdminsConfigured) return true;
    return options.callerIsAdmin;
}

/**
 * Whether the deployment has any seeded admins at all.
 *
 * A permission refusal says the bot is not set up yet only when this is false.
 * The cards are read by Moderators, so they never name the environment variable
 * behind it: a configured deployment pointing a Moderator who simply lacks a
 * role at a deployment setting tells them nothing they can act on, and
 * advertises the escape hatch to everyone who mistypes a command.
 */
export function bootstrapAdminsConfigured(): boolean {
    return env.bootstrapAdminIds.length > 0;
}

/**
 * Someone whose department role is currently removed by approved leave.
 *
 * Leave activation removes the Moderation Department role, which is exactly the
 * role `tierOf` reads. Left alone, that locks a member out of the very commands
 * they need to come back: /leave end would refuse them for not being staff.
 * Holding the on-leave role is proof enough that they were staff, and it is a
 * role only this bot grants.
 */
export function wearsOnLeaveRole(
    member: GuildMember | null,
    config: StaffBotConfig
): boolean {
    if (!member || !config.onLeaveRole) return false;
    return member.roles.cache.has(config.onLeaveRole);
}

/**
 * Where somebody stands: their tier, which departments they are in, and which
 * they lead. Tier is the unchanged lattice; departments say what they may
 * reach inside it.
 */
export interface Membership {
    tier: Tier;
    departments: Set<Department>;
    leads: Set<Department>;
}

const NOBODY: Membership = { tier: "none", departments: new Set(), leads: new Set() };

export function membershipOf(member: GuildMember | null, config: StaffBotConfig): Membership {
    if (!member) return { ...NOBODY, departments: new Set(), leads: new Set() };
    // A bot is never staff, whatever roles it has been given. One that held the
    // Moderation role for a while used to pick up a staff record and stay on
    // every leaderboard after the role was gone.
    if (member.user.bot) return { ...NOBODY, departments: new Set(), leads: new Set() };
    const roles = member.roles.cache;
    const leads = leadsFromRoles(roles, config);
    // Leading a department is being in it, with or without its base role:
    // a Moderation Lead has always been assessed and on the leaderboard.
    const departments = new Set([...departmentsFromRoles(roles, config), ...leads]);
    let tier: Tier = "none";
    if (hasAnyRole(member, config.executiveRoles)) tier = "executive";
    else if (leads.size > 0) tier = "lead";
    else if (departments.size > 0) tier = "staff";
    return { tier, departments, leads };
}

export function tierOf(member: GuildMember | null, config: StaffBotConfig): Tier {
    return membershipOf(member, config).tier;
}

/**
 * The departments a command sees for its caller.
 *
 * Roles answer first. Leave takes department roles away, so somebody whose
 * roles show none is read from their staff record instead, which leave never
 * touches; that is what lets a Community member on leave still reach
 * `/leave end`. A Lead's scope is roles alone: leave never lends anybody a
 * Lead's reach.
 */
export function effectiveMembership(
    fromRoles: Membership,
    tier: Tier,
    staff: { departments?: { department: Department; since: Date; until?: Date | null }[] | null } | null
): Membership {
    if (fromRoles.departments.size > 0 || !staff) return { ...fromRoles, tier };
    return { tier, departments: openDepartments(staff), leads: fromRoles.leads };
}

/**
 * Said once per admin per process, not once per interaction.
 *
 * The escape hatch is meant to be visible, and it was: a warning on every
 * command a seeded admin ran. On a deployment where the admin is also the
 * working Executive that is a warning per click, which buries every warning
 * that means something. Once is loud enough to notice and quiet enough to
 * leave the rest of the log readable.
 */
const announcedBootstrapUse = new Set<string>();

/** Test seam. The set is process-lifetime state, and a test is a process. */
export function forgetBootstrapAnnouncements(): void {
    announcedBootstrapUse.clear();
}

/**
 * The tier check every handler should use.
 *
 * Resolves roles in the public guild, then falls back to the bootstrap list.
 * A bootstrap admin is granted Executive even when they are not a member of the
 * public guild at all, because otherwise a fresh install with nobody yet in the
 * Rainbow Isle server could not be configured.
 */
export function resolveTier(
    userId: string,
    member: GuildMember | null,
    config: StaffBotConfig
): Tier {
    const fromRoles = tierOf(member, config);
    if (fromRoles === "executive") return fromRoles;
    if (isBootstrapAdmin(userId)) {
        if (!announcedBootstrapUse.has(userId)) {
            announcedBootstrapUse.add(userId);
            log.warn(
                `Granting Executive to ${userId} via BOOTSTRAP_ADMIN_IDS. Set executiveRoles ` +
                    "with /config set so this is no longer needed. Said once per restart."
            );
        }
        return "executive";
    }
    return fromRoles;
}

export async function tierOfUser(
    client: Client,
    config: StaffBotConfig,
    userId: string
): Promise<Tier> {
    return tierOf(await fetchPublicMember(client, config, userId), config);
}

export function atLeast(tier: Tier, required: Tier): boolean {
    return TIER_RANK[tier] >= TIER_RANK[required];
}

export function isExecutive(tier: Tier): boolean {
    return tier === "executive";
}

export function isLeadOrAbove(tier: Tier): boolean {
    return atLeast(tier, "lead");
}

export const TIER_LABEL: Record<Tier, string> = {
    none: "not staff",
    staff: "staff",
    lead: "Lead",
    executive: "Executive"
};

/**
 * Tier resolution that survives leave.
 *
 * Activating leave removes the Moderation Department role, so `tierOf` stops
 * recognising the member as staff. Without this, someone whose leave is running
 * cannot run /leave end, /leave extend or anything else, and the only way back
 * is an Executive editing roles by hand.
 *
 * Two independent signals restore Staff tier: the on-leave role, which only
 * this bot grants, and a leave record for them that is approved or active. The
 * second covers a deployment with no on-leave role configured. Neither can lift
 * anyone above Staff, so a Lead or an Executive on leave keeps whatever their
 * remaining roles say, and nobody gains anything by taking leave.
 */
export async function resolveTierAllowingLeave(
    userId: string,
    member: GuildMember | null,
    config: StaffBotConfig
): Promise<Tier> {
    const tier = resolveTier(userId, member, config);
    if (tier !== "none") return tier;

    if (wearsOnLeaveRole(member, config)) return "staff";

    const staff = await findStaffByDiscordId(userId);
    // Off the team, with leave only waiting to be closed.
    if (!staff?.active) return "none";
    const leave = await pendingOrApprovedLeaveFor(staff._id);
    const away = leave.some(
        (record) => record.status === "approved" || record.status === "active"
    );
    return away ? "staff" : "none";
}
