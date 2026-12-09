import { Client, GatewayIntentBits, Partials, type MessageMentionOptions } from "discord.js";
import type { StaffBotConfig } from "../config/guildConfig.js";
import { log } from "../log.js";

/**
 * The bot pings nobody unless a send says exactly who.
 *
 * This is the client default, so it covers every send, reply, follow-up, edit
 * and DM, including ones nobody has written yet. A send that passes its own
 * `allowedMentions` replaces this outright rather than merging with it, so the
 * only sends allowed to do that are the two that exist to ping, each naming one
 * role: Executive pings (`services/pings.ts`) and `/callmod`
 * (`commands/callmod.ts`). `test/allowedMentions.test.ts` fails if anything
 * else sets its own.
 */
export const NO_MENTIONS: MessageMentionOptions = { parse: [], repliedUser: false };

/**
 * Intents: Guilds, GuildMembers, GuildMessages, GuildPresences, DirectMessages.
 *
 * DirectMessages lets the bot see that something arrived in a staff member's DM
 * with it, so the toolbar can move back beneath it (`events/toolbarDm.ts`). It
 * is not privileged, and without MessageContent it carries no text either.
 *
 * MessageContent is deliberately absent. The bot never reads message text.
 * messageCreate still fires with author, channel and timestamp without it,
 * which is all the minute accounting needs. This is a privacy decision, not an
 * oversight: do not add the intent to "improve" anything.
 */
export function createClient(): Client {
    return new Client({
        intents: [
            GatewayIntentBits.Guilds,
            GatewayIntentBits.GuildMembers,
            GatewayIntentBits.GuildMessages,
            GatewayIntentBits.GuildPresences,
            GatewayIntentBits.DirectMessages
        ],
        partials: [Partials.GuildMember, Partials.User, Partials.Channel],
        allowedMentions: NO_MENTIONS
    });
}

/**
 * The bot's highest role must sit above every role it manages in the public
 * guild hierarchy, or role changes will fail silently at exactly the wrong
 * moment. Fatal at startup rather than at 3am during a leave activation.
 */
export async function assertRoleHierarchy(
    client: Client,
    config: StaffBotConfig
): Promise<boolean> {
    const guild = await client.guilds.fetch(config.publicGuildId);
    const me = await guild.members.fetchMe();
    const highest = me.roles.highest;

    const managed = [
        config.availabilityRole,
        config.moderationDepartmentRole,
        config.communityDepartmentRole,
        config.appealsDepartmentRole,
        config.onLeaveRole,
        ...config.staffRankRoles
    ].filter(Boolean);

    const blocked: string[] = [];
    for (const roleId of managed) {
        const role = guild.roles.cache.get(roleId) ?? (await guild.roles.fetch(roleId));
        if (!role) {
            log.error(`Managed role ${roleId} does not exist in the public guild.`);
            blocked.push(roleId);
            continue;
        }
        if (role.comparePositionTo(highest) >= 0) {
            log.error(
                `FATAL: managed role ${role.name} (${role.id}) sits at or above the bot's ` +
                    `highest role ${highest.name}. Role changes will fail.`
            );
            blocked.push(roleId);
        }
    }

    if (!me.permissions.has("ManageRoles")) {
        log.error("FATAL: the bot lacks Manage Roles in the public guild.");
        return false;
    }

    const appealsOk = await assertAppealsRoleHierarchy(client, config);
    return blocked.length === 0 && appealsOk;
}

/**
 * The same check in the appeals server, where leave takes and gives back
 * Appeals staff roles. Nothing to check when the deployment names no appeals
 * server or no roles there. Never read for tier: that is the community
 * server's alone.
 */
export async function assertAppealsRoleHierarchy(client: Client, config: StaffBotConfig): Promise<boolean> {
    const managed = [config.appealsServerStaffRole, ...config.appealsServerRankRoles].filter(Boolean);
    if (!config.appealsGuildId || managed.length === 0) return true;
    try {
        const guild = await client.guilds.fetch(config.appealsGuildId);
        const me = await guild.members.fetchMe();
        if (!me.permissions.has("ManageRoles")) {
            log.error("FATAL: the bot lacks Manage Roles in the appeals server.");
            return false;
        }
        let ok = true;
        for (const roleId of managed) {
            const role = guild.roles.cache.get(roleId) ?? (await guild.roles.fetch(roleId));
            if (!role) {
                log.error(`Managed role ${roleId} does not exist in the appeals server.`);
                ok = false;
            } else if (role.comparePositionTo(me.roles.highest) >= 0) {
                log.error(
                    `FATAL: appeals server role ${role.name} (${role.id}) sits at or above the bot's ` +
                        `highest role there. Leave cannot take or give it back.`
                );
                ok = false;
            }
        }
        return ok;
    } catch (error) {
        log.error("Could not check roles in the appeals server. Is the bot in it?", error);
        return false;
    }
}
