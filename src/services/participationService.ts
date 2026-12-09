import type { ObjectId } from "mongodb";
import type { StaffBotConfig } from "../config/guildConfig.js";
import { collections } from "../db/client.js";
import type { StaffDoc } from "../db/types.js";
import { inDepartment } from "../domain/departments.js";
import { participationCutoff, type CountedDepartment } from "../domain/participation.js";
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
    if (!staff.active || !inDepartment(staff, department)) return false;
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
