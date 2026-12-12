import type { Client, GuildMember } from "discord.js";
import type { ObjectId } from "mongodb";
import type { StaffBotConfig } from "../config/guildConfig.js";
import { collections } from "../db/client.js";
import type { StaffDoc } from "../db/types.js";
import { fetchMember } from "../discord/roles.js";
import { openDepartments, recordedDepartments } from "../domain/departments.js";
import {
    creditable,
    creditableByRoles,
    participationCutoff,
    type CountedDepartment
} from "../domain/participation.js";
import { membershipOf } from "../domain/permissions.js";
import { ensureStaff, findStaffByDiscordId } from "../domain/staff.js";
import { applyLiveReading } from "./retirementService.js";
import { weekWindowFor } from "../domain/weekly.js";
import { log } from "../log.js";

/**
 * Credit somebody with a channel for the week, if they are in the department
 * the channel counts for. Membership is read off the stored record, which the
 * staff lookup already has cached, so a message costs no Discord request.
 * A repeat is a no-op upsert.
 */
export async function creditParticipation(
    config: StaffBotConfig,
    staff: StaffDoc,
    department: CountedDepartment,
    channelId: string,
    at: Date
): Promise<boolean> {
    if (!creditable(staff, department)) return false;
    return writeRow(config, staff, department, channelId, at);
}

/**
 * Credit a message in a counted channel, deciding membership from the author's
 * roles in the community server rather than from the stored record.
 *
 * The record learns a department only from a member event or the sweep, and
 * neither fires when an Executive configures a department role that people
 * already hold, so a Community member answering a ticket the day the role was
 * set was credited with nothing. Somebody in Community who had never run a
 * command had no record at all and could not be credited either. The roles
 * settle it: a member in the department gets a record if they lack one, and a
 * record that disagrees is brought up to date before the row is written.
 *
 * A ticket message carries its author's roles, so it costs no request. An
 * appeal is in another server and costs one lookup in the community server;
 * appeals are few. Without the roles, the record decides, as before.
 */
export async function creditParticipationFrom(
    client: Client,
    config: StaffBotConfig,
    discordId: string,
    publicMember: GuildMember | null,
    department: CountedDepartment,
    channelId: string,
    at: Date
): Promise<boolean> {
    const member = publicMember ?? (await fetchMember(client, config.publicGuildId, discordId));
    if (!member) {
        const staff = await findStaffByDiscordId(discordId);
        return staff ? creditParticipation(config, staff, department, channelId, at) : false;
    }

    const membership = membershipOf(member, config);
    if (!creditableByRoles(membership, department)) return false;

    let staff =
        (await findStaffByDiscordId(discordId)) ??
        (await ensureStaff(discordId, recordedDepartments(membership.tier, membership.departments)));
    if (!staff.active || !openDepartments(staff).has(department)) {
        try {
            await applyLiveReading(client, config, member.guild, staff, member, at);
        } catch (error) {
            log.error(`Bringing ${discordId}'s departments up to date failed`, error);
        }
        staff = (await findStaffByDiscordId(discordId)) ?? staff;
    }
    return writeRow(config, staff, department, channelId, at);
}

async function writeRow(
    config: StaffBotConfig,
    staff: StaffDoc,
    department: CountedDepartment,
    channelId: string,
    at: Date
): Promise<boolean> {
    const weekStart = weekWindowFor(at, config).start;
    const result = await collections.departmentParticipation().updateOne(
        { staffId: staff._id, weekStart, channelId },
        { $setOnInsert: { staffId: staff._id, weekStart, channelId, department, firstAt: at } },
        { upsert: true }
    );
    return result.upsertedCount > 0;
}

/** Channels taken part in per member, for one department and week, keyed by staffId hex. */
export async function participationCounts(
    weekStart: Date,
    department: CountedDepartment
): Promise<Map<string, number>> {
    const rows = await collections
        .departmentParticipation()
        .aggregate<{ _id: ObjectId; count: number }>([
            { $match: { weekStart, department } },
            { $group: { _id: "$staffId", count: { $sum: 1 } } }
        ])
        .toArray();
    return new Map(rows.map((row) => [row._id.toHexString(), row.count]));
}

/** Drop rows older than the lookback. Run from the weekly job. */
export async function pruneParticipation(weekStart: Date): Promise<number> {
    try {
        const result = await collections
            .departmentParticipation()
            .deleteMany({ weekStart: { $lt: participationCutoff(weekStart) } });
        return result.deletedCount;
    } catch (error) {
        log.error("Pruning participation counts failed", error);
        return 0;
    }
}
