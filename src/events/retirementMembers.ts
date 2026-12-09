import { Events, type Client } from "discord.js";
import { loadConfig } from "../config/guildConfig.js";
import { membershipOf } from "../domain/permissions.js";
import { openDepartments, recordedDepartments, type Department } from "../domain/departments.js";
import { findStaffByDiscordId } from "../domain/staff.js";
import { applyLiveReading } from "../services/retirementService.js";
import { log } from "../log.js";

/**
 * Somebody leaving the community server, or their roles changing. The cached
 * staff lookup answers for the 110,000 members who are nothing to do with this,
 * and a member whose standing matches their record stops there.
 */
export function registerRetirementHandler(client: Client): void {
    client.on(Events.GuildMemberRemove, async (member) => {
        try {
            const config = await loadConfig();
            if (member.guild.id !== config.publicGuildId) return;
            const staff = await findStaffByDiscordId(member.id);
            if (staff) await applyLiveReading(client, config, member.guild, staff, null);
        } catch (error) {
            log.error(`Handling the departure of ${member.id} failed`, error);
        }
    });

    client.on(Events.GuildMemberUpdate, async (_before, after) => {
        try {
            const config = await loadConfig();
            if (after.guild.id !== config.publicGuildId) return;
            const staff = await findStaffByDiscordId(after.id);
            if (!staff) return;
            // Nothing to do when their standing and their departments both
            // still match the record. Leave and seeded admins are decided in
            // the service; this is only the cheap way out.
            const membership = membershipOf(after, config);
            const sameStanding = (membership.tier !== "none") === staff.active;
            const sameDepartments = sameSet(
                recordedDepartments(membership.tier, membership.departments),
                openDepartments(staff)
            );
            if (sameStanding && sameDepartments && staff.departments) return;
            await applyLiveReading(client, config, after.guild, staff, after);
        } catch (error) {
            log.error(`Handling a role change for ${after.id} failed`, error);
        }
    });
}

function sameSet(left: ReadonlySet<Department>, right: ReadonlySet<Department>): boolean {
    return left.size === right.size && [...left].every((department) => right.has(department));
}
