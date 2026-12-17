import { departmentEnabled, inDepartment, openDepartmentFilter } from "../domain/departments.js";
import {
    COUNTED_DEPARTMENTS,
    countingEnabled,
    countLabel,
    rankByCount,
    type CountedDepartment
} from "../domain/participation.js";
import { participationCounts } from "./participationService.js";
import { leaderboardLogMessage, type DepartmentLogSection } from "../render/leaderboardLog.js";
import type { Client, SendableChannels } from "discord.js";
import { ObjectId } from "mongodb";
import { collections } from "../db/client.js";
import type { StaffBotConfig } from "../config/guildConfig.js";
import type { StaffDoc, WeeklyStatsDoc } from "../db/types.js";
import type { WeekWindow } from "../domain/weekly.js";
import { leaderboardVisibility, logStandings } from "../domain/leaderboard.js";
import { appearsInClosedWeek } from "../domain/retirement.js";
import { creditedHolders } from "../domain/staffOfWeek.js";
import { findWeek, toHolderRecord } from "../domain/staffOfWeekStore.js";
import { staffChannel } from "./leaveService.js";
import { claimLeaderboardLog } from "./notifications.js";
import { leaderboardCard, type RenderedMessage } from "../render/cards.js";
import { staffDisplayName } from "../discord/displayName.js";
import { labelWindow } from "../time/format.js";
import { log } from "../log.js";

/**
 * A closed week's leaderboard, posted once to `leaderboardLogChannelId` as a
 * record of how that week finished.
 *
 * The live leaderboard answers "where do we stand now" and forgets the week the
 * moment it closes. This is the same standings frozen at the close, read from
 * the week's rollups rather than counted live, so the log agrees with the team
 * recap and with every member's own recap for that week.
 *
 * An Executive record, in a channel only Executives read, so it lists everybody:
 * hidden members sit in their real place, marked with the padlock, as they do
 * on a Lead's copy of `/stats leaderboard`. It used to be the public view, which
 * left them out and ranked everyone beneath them wrongly. No buttons: every row
 * is on the one card, because a record that has to be paged is a record nobody
 * scrolls back through.
 */
export async function buildLeaderboardLog(
    client: Client,
    config: StaffBotConfig,
    week: WeekWindow
): Promise<RenderedMessage | null> {
    const rollups = await collections.weeklyStats().find({ weekStart: week.start }).toArray();
    if (rollups.length === 0) return null;

    // The log is frozen history: it marks whoever held that closed week.
    const credited = new Set(creditedHolders(toHolderRecord(await findWeek(week.start))));

    const staff = await collections
        .staff()
        .find({ _id: { $in: rollups.map((row) => row.staffId) } })
        .toArray();
    const byId = new Map(staff.map((member) => [member._id.toHexString(), member]));

    const inputs = rollups.flatMap((row) => {
        const member = byId.get(row.staffId.toHexString());
        // A rollup whose member has since been removed has nobody to name.
        if (!member) return [];
        const moderating = member.active && inDepartment(member, "moderation");
        if (!appearsInClosedWeek({ active: moderating, minutes: row.activityMinutes })) return [];
        return [
            {
                member: { staff: member, rollup: row },
                minutes: row.activityMinutes,
                onLeave: row.onLeave,
                optedOut: member.leaderboardOptOut
            }
        ];
    });

    const { rows, hiddenCount } = logStandings<{ staff: StaffDoc; rollup: WeeklyStatsDoc }>(
        inputs
    );

    const views = [];
    for (const row of rows) {
        views.push({
            rank: row.rank,
            label: await staffDisplayName(
                client,
                config,
                row.member.staff.discordId,
                `<@${row.member.staff.discordId}>`
            ),
            activityMinutes: row.minutes,
            target: config.weeklyTargetMinutes,
            state: row.member.rollup.ringState,
            isViewer: false,
            onLeave: row.onLeave,
            hidden: row.hidden,
            staffOfWeek: credited.has(row.member.staff._id.toHexString())
        });
    }

    const sections = await departmentSections(client, config, week, credited);
    const title = "Weekly leaderboard";
    const windowLabel = `Week of ${labelWindow(week.start, week.end, config.accountingTimezone)}`;
    const totalMinutes = rows.reduce((sum, row) => sum + row.minutes, 0);
    const footnote = leaderboardVisibility({
        privileged: true,
        viewerHidden: false,
        hiddenCount,
        executiveRecord: true
    }).note;

    // With Community and Appeals counted, the log is a card per department in
    // one shape. Without them it stays the single card it always was.
    if (sections.length > 0) {
        return leaderboardLogMessage({
            title,
            windowLabel,
            moderation: { rows: views, totalMinutes, footnote },
            departments: sections
        });
    }
    return leaderboardCard({
        title,
        windowLabel,
        rows: views,
        viewerRow: null,
        page: 1,
        pageCount: 1,
        scope: "log",
        totalMinutes,
        participants: rows.length,
        footnote
    });
}

/**
 * Community and Appeals for the same closed week, one section each, under the
 * minutes. Everybody in the department now, plus anybody who took part that
 * week and has since left it, so the record keeps who did the work. A
 * department whose role is unset draws nothing; one whose count is off says so.
 */
async function departmentSections(
    client: Client,
    config: StaffBotConfig,
    week: WeekWindow,
    credited: ReadonlySet<string>
): Promise<DepartmentLogSection[]> {
    const sections: DepartmentLogSection[] = [];
    for (const department of COUNTED_DEPARTMENTS) {
        if (!departmentEnabled(config, department)) continue;
        if (!countingEnabled(config, department)) {
            sections.push({ department, counted: false, rows: [] });
            continue;
        }
        sections.push({ department, counted: true, rows: await countRows(client, config, week, department, credited) });
    }
    return sections;
}

async function countRows(
    client: Client,
    config: StaffBotConfig,
    week: WeekWindow,
    department: CountedDepartment,
    credited: ReadonlySet<string>
) {
    const counts = await participationCounts(week.start, department);
    const members = await collections
        .staff()
        .find({
            $or: [
                { active: true, ...openDepartmentFilter(department) },
                { _id: { $in: [...counts.keys()].map((id) => new ObjectId(id)) } }
            ]
        })
        .toArray();
    const named = [];
    for (const member of members) {
        const id = member._id.toHexString();
        named.push({
            name: await staffDisplayName(client, config, member.discordId, `<@${member.discordId}>`),
            count: counts.get(id) ?? 0,
            staffOfWeek: credited.has(id)
        });
    }
    return rankByCount(named).map((row) => ({
        rank: row.rank,
        label: row.name,
        count: row.count,
        figure: countLabel(department, row.count),
        staffOfWeek: row.staffOfWeek
    }));
}

/**
 * Post it, once per week, ever. The same receipt rule as the team recap: built
 * before the claim, because a claim is spent whether or not anything posts, and
 * a failed send is logged rather than retried, because retrying is how a week
 * gets posted twice.
 */
export async function postLeaderboardLog(
    client: Client,
    config: StaffBotConfig,
    week: WeekWindow
): Promise<boolean> {
    const channel = await logChannel(client, config);
    if (!channel) return false;

    const card = await buildLeaderboardLog(client, config, week);
    if (!card) return false;

    if (!(await claimLeaderboardLog(week.start))) return false;

    try {
        await sendLog(channel, card);
    } catch (error) {
        log.error(
            `The leaderboard log for the week starting ${week.start.toISOString()} could not ` +
                "be posted. Its receipt is spent, so it will not be posted automatically later.",
            error
        );
        return false;
    }
    return true;
}

export type ResendResult =
    | { ok: true; url: string }
    | { ok: false; reason: "unset" | "channel" | "empty" };

/**
 * `/admin leaderboard-log`: post a closed week's log again, now. The same card
 * the week close builds, and no receipt, because the Executive asking for it is
 * the deliberate act the receipt exists to stand in for. It posts beside the
 * old copy rather than replacing it: the bot keeps no record of that message.
 * A failed send throws, so the command can say so to the person who asked.
 */
export async function resendLeaderboardLog(
    client: Client,
    config: StaffBotConfig,
    week: WeekWindow
): Promise<ResendResult> {
    if (!config.leaderboardLogChannelId) return { ok: false, reason: "unset" };
    const channel = await logChannel(client, config);
    if (!channel) return { ok: false, reason: "channel" };

    const card = await buildLeaderboardLog(client, config, week);
    if (!card) return { ok: false, reason: "empty" };

    const message = await sendLog(channel, card);
    return { ok: true, url: message.url };
}

async function logChannel(client: Client, config: StaffBotConfig) {
    if (!config.leaderboardLogChannelId) return null;
    const channel = await staffChannel(client, config, config.leaderboardLogChannelId);
    if (!channel) {
        log.warn("leaderboardLogChannelId is set but the channel could not be fetched.");
    }
    return channel;
}

function sendLog(channel: SendableChannels, card: RenderedMessage) {
    // Names are display names, but a member with no fetchable name falls back
    // to a mention. The client default keeps that from pinging.
    return channel.send(card);
}
