import type { Client } from "discord.js";
import { ObjectId } from "mongodb";
import type { StaffBotConfig } from "../config/guildConfig.js";
import { collections } from "../db/client.js";
import { tryDm } from "../discord/roles.js";
import { findStaffById, listModerationStaff } from "../domain/staff.js";
import {
    computeStreak,
    currentWeekStats,
    leaveNoteFor,
    previousWeekWindow,
    weekWindowFor,
    type WeekWindow
} from "../domain/weekly.js";
import { activeLeaveFor } from "../domain/leave.js";
import { weekRingFor } from "../domain/carryOver.js";
import { noticeCard, ringCard, ringGalleryCard, type RenderedMessage } from "../render/cards.js";
import { localHourIn } from "../time/timezones.js";
import { formatMinutes, ts } from "../time/format.js";
import { COLOUR } from "../render/theme.js";
import { log } from "../log.js";
import { staffDisplayName } from "../discord/displayName.js";

/**
 * Ring closure DMs, weekly recaps and milestones.
 *
 * Delivery state lives in a small collection rather than in memory, because the
 * container restarts and a recap must not be sent twice or dropped.
 */

/**
 * Claim the one announcement a fortnight gets.
 *
 * Returns false when it has already been announced. Assessments are re-run
 * routinely, by `/admin recompute`, by the boot backfill and by paging through
 * a review backlog, and every one of those used to DM every member their
 * outcome again. The receipt is what makes "assessing twice refreshes the
 * figures" true of the notifications as well as of the documents.
 */
export async function claimFortnightAnnouncement(index: number): Promise<boolean> {
    return claim(`fortnight-announced:${index}`);
}

/** Claim the one team recap a week gets, for the same reason as the fortnight. */
export async function claimTeamRecap(weekStart: Date): Promise<boolean> {
    return claim(`team-recap:${weekStart.getTime()}`);
}

/** A member's one heads up before a fortnight closes. */
export async function claimFortnightReminder(staffId: ObjectId, index: number): Promise<boolean> {
    return claim(`fortnight-reminder:${staffId.toHexString()}:${index}`);
}

/** The closed week's leaderboard, logged once. */
export async function claimLeaderboardLog(weekStart: Date): Promise<boolean> {
    return claim(`leaderboard-log:${weekStart.getTime()}`);
}

/** The week's one Staff of the Week reminder to the Executives. */
export async function claimSotwReminder(weekStart: Date): Promise<boolean> {
    return claim(`sotw-reminder:${weekStart.getTime()}`);
}

/**
 * The week's one handoff. Claimed before the role moves rather than after,
 * unlike the recaps: a handoff always has something to do, even for an empty
 * week, and running one twice would move the role and DM the holder twice.
 */
export async function claimSotwHandoff(weekStart: Date): Promise<boolean> {
    return claim(`sotw-handoff:${weekStart.getTime()}`);
}

/** Whether a week's handoff has been claimed, without claiming it. */
export async function sotwHandedOff(weekStart: Date): Promise<boolean> {
    const found = await collections
        .deliveries()
        .findOne({ _id: `sotw-handoff:${weekStart.getTime()}` });
    return found !== null;
}

/** One late-change notice per subject per week, so a flapping change does not repeat. */
export async function claimSotwNotice(key: string): Promise<boolean> {
    return claim(`sotw-notice:${key}`);
}

/** Claim a one-shot delivery. Returns false if it has already been sent. */
async function claim(key: string): Promise<boolean> {
    try {
        await collections.deliveries().insertOne({ _id: key, at: new Date() });
        return true;
    } catch {
        return false; // duplicate key: already delivered
    }
}

export const MILESTONES = {
    firstRing: "first ring closed",
    streak4: "4 weeks in a row meeting the target",
    streak12: "12 weeks in a row meeting the target"
} as const;

/**
 * Fires the moment the outer ring reaches 100 percent. Called after a credit,
 * so it must be cheap and must never fire twice for the same week.
 */
export async function maybeRingClosure(
    client: Client,
    config: StaffBotConfig,
    staffId: ObjectId,
    now = new Date()
): Promise<void> {
    const stats = await currentWeekStats(staffId, config, now);
    // A carry only ever raises the target, so this stays the cheap early exit
    // it was for nearly every credit.
    if (stats.activityMinutes < config.weeklyTargetMinutes) return;
    if (stats.onLeave) return;

    const staff = await findStaffById(staffId);
    if (!staff) return;

    // Closed means the ring the member is looking at, carry included, so the
    // card it sends never shows an open ring under "Ring closed".
    const ring = await weekRingFor(staff, stats, config, now);
    if (stats.activityMinutes < ring.activityTarget) return;

    const window = weekWindowFor(now, config);
    const key = `ring:${staffId.toHexString()}:${window.start.getTime()}`;
    if (!(await claim(key))) return;

    const streak = await computeStreak(staffId, config, now);

    const card = ringGalleryCard({
        staffId: staffId.toHexString(),
        displayName: await staffDisplayName(client, config, staff.discordId, "You"),
        weekStart: window.start,
        weekEnd: window.end,
        activityMinutes: stats.activityMinutes,
        activityTarget: ring.activityTarget,
        carriedMinutes: ring.carriedMinutes,
        shiftMs: stats.shiftMs,
        shiftTargetHours: config.weeklyShiftTargetHours,
        activeDays: stats.activeDays,
        activeDaysTarget: config.weeklyActiveDaysTarget,
        state: ring.state,
        softRingsEnabled: config.softRingsEnabled,
        face: staff.ringFace,
        streak,
        heading: "## Ring closed"
    });

    await tryDm(client, staff.discordId, { ...card });

    // Milestones. The list is deliberately short.
    const closedBefore = await collections
        .weeklyStats()
        .countDocuments({ staffId, ringState: "green" });
    if (closedBefore === 0) await sendMilestone(client, staff.discordId, MILESTONES.firstRing);
    if (streak + 1 === 4) await sendMilestone(client, staff.discordId, MILESTONES.streak4);
    if (streak + 1 === 12) await sendMilestone(client, staff.discordId, MILESTONES.streak12);
}

async function sendMilestone(
    client: Client,
    discordId: string,
    milestone: string
): Promise<void> {
    const key = `milestone:${discordId}:${milestone}`;
    if (!(await claim(key))) return;
    await tryDm(client, discordId, {
        ...noticeCard("Milestone", `**${milestone}**. Nice work.`, {
            colour: COLOUR.milestone
        })
    });
}

/**
 * Weekly recap, held until the recipient's local 09:00 on the week's first day.
 * The scheduler calls this every hour; each member is delivered exactly once
 * per week, whenever their own 09:00 comes round.
 */
export async function deliverDueRecaps(
    client: Client,
    config: StaffBotConfig,
    now = new Date()
): Promise<number> {
    const closed = previousWeekWindow(now, config);
    const staff = await listModerationStaff();
    let sent = 0;

    // Team total for the closed week, quoted in every recap.
    const teamRows = await collections
        .weeklyStats()
        .find({ weekStart: closed.start })
        .toArray();
    const teamMinutes = teamRows.reduce((total, row) => total + row.activityMinutes, 0);

    for (const member of staff) {
        if (!member.timezone) continue;
        if (localHourIn(now, member.timezone) !== 9) continue;

        // Nothing to recap is not a delivery. `sendRecap` returns null when the
        // closed week has no rollup for this member, and claiming the receipt
        // first spent their one recap on a week that could not be sent — so a
        // recompute that filled the rollup in an hour later found the receipt
        // already gone and they were never told.
        if (!(await hasRollupFor(member._id, closed))) continue;

        const key = `recap:${member._id.toHexString()}:${closed.start.getTime()}`;
        if (!(await claim(key))) continue;

        try {
            await sendRecap(client, config, member._id, closed, teamMinutes, teamRows.length);
            sent += 1;
        } catch (error) {
            log.error(`Recap delivery failed for ${member._id.toHexString()}`, error);
        }
    }
    return sent;
}

/**
 * Whether the closed week left this member anything to recap.
 *
 * Asked before the receipt is claimed rather than discovered inside the send,
 * because a claim is spent whether or not anything went out.
 */
async function hasRollupFor(staffId: ObjectId, closed: WeekWindow): Promise<boolean> {
    const one = await collections
        .weeklyStats()
        .findOne({ staffId, weekStart: closed.start }, { projection: { _id: 1 } });
    return one !== null;
}

/**
 * Build and send one member's recap on demand, ignoring both gates.
 *
 * The real delivery waits for the member's own local 09:00 and claims a receipt
 * so it happens once. A rehearsal has to ignore both or it could only ever be
 * tested for one hour a week, once. It claims nothing, so the real recap still
 * arrives normally afterwards.
 */
export async function rehearseRecap(
    client: Client,
    config: StaffBotConfig,
    staffId: ObjectId,
    now = new Date()
): Promise<RenderedMessage | null> {
    const closed = previousWeekWindow(now, config);
    const teamRows = await collections
        .weeklyStats()
        .find({ weekStart: closed.start })
        .toArray();
    const teamMinutes = teamRows.reduce((total, row) => total + row.activityMinutes, 0);

    return sendRecap(client, config, staffId, closed, teamMinutes, teamRows.length, true);
}

async function sendRecap(
    client: Client,
    config: StaffBotConfig,
    staffId: ObjectId,
    closed: WeekWindow,
    teamMinutes: number,
    teamSize: number,
    rehearsal = false
): Promise<RenderedMessage | null> {
    const staff = await findStaffById(staffId);
    if (!staff) return null;

    const stored = await collections.weeklyStats().findOne({ staffId, weekStart: closed.start });
    // No rollup for the closed week means there is nothing to recap. Real
    // delivery just skips; a rehearsal has to say so, or it looks broken.
    if (!stored) return null;

    const previous = await collections
        .weeklyStats()
        .find({ weekStart: closed.start })
        .sort({ activityMinutes: -1 })
        .toArray();
    const rank = previous.findIndex((row) => row.staffId.equals(staffId)) + 1;

    const priorWeek = previousWeekWindow(closed.start, config);
    const priorRows = await collections
        .weeklyStats()
        .find({ weekStart: priorWeek.start })
        .sort({ activityMinutes: -1 })
        .toArray();
    const priorRank = priorRows.findIndex((row) => row.staffId.equals(staffId)) + 1;

    const movement =
        priorRank === 0 || rank === 0
            ? "no previous position to compare"
            : priorRank === rank
              ? `unchanged`
              : priorRank > rank
                ? `up ${priorRank - rank}`
                : `down ${rank - priorRank}`;

    const streak = await computeStreak(staffId, config);
    const ring = await weekRingFor(staff, stored, config);

    const card = ringCard({
        staffId: staffId.toHexString(),
        displayName: await staffDisplayName(client, config, staff.discordId, "You"),
        weekStart: closed.start,
        weekEnd: closed.end,
        activityMinutes: stored.activityMinutes,
        activityTarget: ring.activityTarget,
        carriedMinutes: ring.carriedMinutes,
        shiftMs: stored.shiftMs,
        shiftTargetHours: config.weeklyShiftTargetHours,
        activeDays: stored.activeDays,
        activeDaysTarget: config.weeklyActiveDaysTarget,
        state: ring.state,
        softRingsEnabled: config.softRingsEnabled,
        face: staff.ringFace,
        streak,
        heading: "## Your week",
        footnote:
            (leaveNoteFor(stored, config.minimumLeaveDays) ?? "") +
            (stored.leaveDays > 0 && !stored.onLeave ? " " : "") +
            `Rank ${rank || "unranked"} of ${teamSize} (${movement}). ` +
            `The team recorded ${formatMinutes(teamMinutes)} between them. ` +
            `This week closes ${ts(weekWindowFor(new Date(), config).end, "F")}.`
    });

    // A rehearsal hands the card back to the person who asked for it instead of
    // messaging the member, so a recap can be read without anybody receiving one.
    if (rehearsal) return card;

    await tryDm(client, staff.discordId, { ...card });
    return card;
}

/** Sent after a fortnight assessment, telling the member their own outcome. */
/**
 * Returns whether it arrived. The caller counts what did not: a member with
 * closed DMs is never told their fortnight closed, and used to be indistinguishable
 * from one who was told, because this discarded what `tryDm` handed back.
 */
export async function sendFortnightOutcome(
    client: Client,
    discordId: string,
    body: string,
    colour: number = COLOUR.admin
): Promise<boolean> {
    return tryDm(client, discordId, {
        ...noticeCard("Fortnight closed", body, { colour })
    });
}

export type { RenderedMessage };
