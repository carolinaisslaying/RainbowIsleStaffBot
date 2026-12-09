import { scopeTier } from "../domain/departments.js";
import type { CommandContext } from "./types.js";
import type { StaffDoc } from "../db/types.js";
import { collections } from "../db/client.js";
import { countHiddenStaff, listModerationStaff } from "../domain/staff.js";
import { countMinutesBetween } from "../domain/activity.js";
import { staffExemptDuring } from "../domain/leave.js";
import { weekWindowFor } from "../domain/weekly.js";
import { currentFortnightIndex, windowForIndex } from "../domain/assessments.js";
import { ringStateFor } from "../domain/rings.js";
import { carriesIntoWeek, weekRingFor } from "../domain/carryOver.js";
import { isLeadOrAbove } from "../domain/permissions.js";
import { leaderboardRowVisible, leaderboardVisibility } from "../domain/leaderboard.js";
import { leaderboardCard, type LeaderboardRowView } from "../render/cards.js";
import { currentHolder } from "../services/sotwContext.js";
import { describeRings, renderRings, ringsCacheKey } from "../render/rings.js";
import { currentWeekStats } from "../domain/weekly.js";
import { defer, respond } from "../discord/respond.js";
import { labelWindow } from "../time/format.js";
import { staffDisplayName } from "../discord/displayName.js";

/** Page at 10 rows. The 40 component ceiling is not negotiable. */
const PAGE_SIZE = 10;

export type LeaderboardScope = "week" | "fortnight" | "alltime";

export interface LeaderboardEntry {
    staff: StaffDoc;
    minutes: number;
    onLeave: boolean;
    /**
     * This row's own target, when it differs from the card's: the week view's
     * second week adds what the member was short in the first.
     */
    target?: number;
}

export async function buildLeaderboard(
    scope: LeaderboardScope,
    config: import("../config/guildConfig.js").StaffBotConfig,
    now = new Date()
): Promise<{ entries: LeaderboardEntry[]; label: string; target: number }> {
    const staff = await listModerationStaff();

    if (scope === "alltime") {
        const rows = await collections
            .weeklyStats()
            .aggregate<{ _id: unknown; total: number }>([
                { $group: { _id: "$staffId", total: { $sum: "$activityMinutes" } } }
            ])
            .toArray();
        const totals = new Map(rows.map((row) => [String(row._id), row.total]));
        const entries = staff.map((member) => ({
            staff: member,
            minutes: totals.get(member._id.toHexString()) ?? 0,
            onLeave: false
        }));
        return { entries, label: "All time", target: config.weeklyTargetMinutes };
    }

    const fortnight = windowForIndex(currentFortnightIndex(config, now), config);
    const window =
        scope === "week"
            ? weekWindowFor(now, config)
            : { start: fortnight.week1Start, end: fortnight.end };

    // "On leave" here is the assessment's own test: a week holding enough leave
    // to be exempt, or for the fortnight, both weeks exempt. Anyone short of
    // that worked the rest of the window and is ranked on what they earned.
    const onLeave =
        scope === "week"
            ? await staffExemptDuring(window.start, window.end, config.minimumLeaveDays)
            : await (async () => {
                  const [first, second] = await Promise.all([
                      staffExemptDuring(
                          fortnight.week1Start,
                          fortnight.week2Start,
                          config.minimumLeaveDays
                      ),
                      staffExemptDuring(fortnight.week2Start, fortnight.end, config.minimumLeaveDays)
                  ]);
                  return new Set([...first].filter((key) => second.has(key)));
              })();
    // The week view measures each row the way that member's own ring does,
    // shortfall carried from the fortnight's first week included. Ranking is
    // still by minutes, so the carry moves a percentage and never a position.
    const carries =
        scope === "week"
            ? await carriesIntoWeek(staff, window.start, onLeave, config, now)
            : new Map<string, number>();
    const baseTarget =
        scope === "week" ? config.weeklyTargetMinutes : config.weeklyTargetMinutes * 2;

    const entries: LeaderboardEntry[] = [];
    for (const member of staff) {
        const key = member._id.toHexString();
        entries.push({
            staff: member,
            minutes: await countMinutesBetween(member._id, window.start, window.end),
            onLeave: onLeave.has(key),
            target: baseTarget + (carries.get(key) ?? 0)
        });
    }

    return {
        entries,
        label: `${scope === "week" ? "This week" : "This fortnight"}, ${labelWindow(
            window.start,
            window.end,
            config.accountingTimezone
        )}`,
        target: baseTarget
    };
}

/** `/stats leaderboard`. The drawing is `renderLeaderboard`, which paging reuses. */
export async function showLeaderboard({
    client,
    config,
    interaction,
    staff,
    tier: callerTier,
    membership
}: CommandContext): Promise<void> {
    // A Lead of another department sees Moderation's leaderboard as staff do.
    const tier = scopeTier(callerTier, membership.leads, "moderation");
    // Decided before the defer, because ephemerality is fixed at defer time
    // and cannot be changed on the edit. One count is cheap enough to run
    // inside the three seconds Discord allows; building the leaderboard is
    // not, which is why this cannot simply be read off the finished card.
    const visibility = leaderboardVisibility({
        privileged: isLeadOrAbove(tier),
        viewerHidden: staff.leaderboardOptOut,
        hiddenCount: await countHiddenStaff()
    });
    await defer(interaction, visibility.ephemeral);

    const scope = (interaction.options.getString("scope") ?? "week") as LeaderboardScope;
    const page = interaction.options.getInteger("page") ?? 1;

    await respond(
        interaction,
        await renderLeaderboard(client, config, staff, tier, scope, page)
    );
}

export async function renderLeaderboard(
    client: import("discord.js").Client,
    config: import("../config/guildConfig.js").StaffBotConfig,
    viewer: StaffDoc,
    tier: import("../domain/permissions.js").Tier,
    scope: LeaderboardScope,
    page: number,
    /**
     * The card is going into a channel, so it must be the everyone view.
     *
     * Paging edits the message the buttons are on, and anybody can press them.
     * Forcing the reader's tier down to Staff covers a Lead turning the page —
     * but not a member who has hidden themselves, because their own row is
     * admitted by the exception below and pinned at the bottom whatever their
     * rank. Pressing Next on a public card therefore rewrote that public card
     * with their hidden row, and their rings, in front of the room they had
     * hidden from. In a channel there is no viewer to make an exception for.
     */
    publicView = false,
    /**
     * The card is a private reply whatever it shows (the DM toolbar's copy, and
     * a page turned on any ephemeral copy), so its footnote must not speak to
     * a room. Never true together with `publicView`.
     */
    privateReply = false
) {
    const { entries, label, target } = await buildLeaderboard(scope, config);

    // Opt-out is a display preference only, set with /settings privacy. Tracking
    // and assessment remain mandatory, and Lead and Executive views still show
    // everybody: a hidden row is marked rather than removed for them, so the
    // ranks they read are the real ranks.
    const privileged = isLeadOrAbove(tier) && !publicView;
    const visible = entries.filter((entry) =>
        leaderboardRowVisible({
            optedOut: entry.staff.leaderboardOptOut,
            isViewer: entry.staff._id.equals(viewer._id),
            privileged,
            publicView
        })
    );

    const ranked = [...visible].sort((left, right) => right.minutes - left.minutes);

    // The trophy marks this week's holder whichever window is shown: it is who
    // holds the role now, not a ranking of the window.
    const holder = await currentHolder(config);

    const toView = async (
        entry: LeaderboardEntry,
        rank: number
    ): Promise<LeaderboardRowView> => {
        return {
            rank,
            label: await staffDisplayName(
                client,
                config,
                entry.staff.discordId,
                `<@${entry.staff.discordId}>`
            ),
            activityMinutes: entry.minutes,
            target: entry.target ?? target,
            state: ringStateFor({
                activityMinutes: entry.minutes,
                weeklyTargetMinutes: entry.target ?? target,
                amberThresholdPercent: config.amberThresholdPercent,
                onLeave: entry.onLeave
            }),
            isViewer: entry.staff._id.equals(viewer._id),
            onLeave: entry.onLeave,
            // Every hidden row that reaches a copy carries the padlock: a Lead's
            // copy, and the member's own row on theirs. A public copy never
            // admits one, so this is false there whatever the flag says.
            hidden: !publicView && entry.staff.leaderboardOptOut,
            staffOfWeek: holder?.staff._id.equals(entry.staff._id) ?? false
        };
    };

    const pageCount = Math.max(1, Math.ceil(ranked.length / PAGE_SIZE));
    const safePage = Math.min(Math.max(1, page), pageCount);
    const slice = ranked.slice((safePage - 1) * PAGE_SIZE, safePage * PAGE_SIZE);

    const rows: LeaderboardRowView[] = [];
    for (let index = 0; index < slice.length; index += 1) {
        rows.push(await toView(slice[index], (safePage - 1) * PAGE_SIZE + index + 1));
    }

    // The viewer's own row is pinned at the bottom regardless of position —
    // except on a card going into a channel, where the person who pressed the
    // button is not the audience. `leaderboardCard` draws the viewer's rings
    // inside this block, so dropping the row drops those with it.
    const viewerIndex = publicView
        ? -1
        : ranked.findIndex((entry) => entry.staff._id.equals(viewer._id));
    const viewerRow =
        viewerIndex >= 0 ? await toView(ranked[viewerIndex], viewerIndex + 1) : null;

    const optedOut = entries.filter((entry) => entry.staff.leaderboardOptOut).length;

    // The viewer's own rings ride along with their pinned row, so the card
    // answers "where am I" and "how am I doing" in one glance.
    const window = weekWindowFor(new Date(), config);
    const viewerStats = await currentWeekStats(viewer._id, config);
    const viewerRing = await weekRingFor(viewer, viewerStats, config);
    const ringsInput = {
        activityMinutes: viewerStats.activityMinutes,
        activityTarget: viewerRing.activityTarget,
        carriedMinutes: viewerRing.carriedMinutes,
        shiftHours: viewerStats.shiftMs / 3_600_000,
        shiftTarget: config.weeklyShiftTargetHours,
        activeDays: viewerStats.activeDays,
        activeDaysTarget: config.weeklyActiveDaysTarget,
        state: viewerRing.state,
        softRingsEnabled: config.softRingsEnabled,
        face: viewer.ringFace,
        cacheKey: ringsCacheKey(viewer._id.toHexString(), window.start, {
            activityMinutes: viewerStats.activityMinutes,
            shiftHours: Math.round((viewerStats.shiftMs / 3_600_000) * 100) / 100,
            activeDays: viewerStats.activeDays,
            state: viewerRing.state,
            softRingsEnabled: config.softRingsEnabled,
            face: viewer.ringFace,
            carriedMinutes: viewerRing.carriedMinutes
        })
    };

    return leaderboardCard({
        title: "Activity leaderboard",
        windowLabel: label,
        rows,
        viewerRow,
        page: safePage,
        pageCount,
        scope,
        totalMinutes: ranked.reduce((sum, entry) => sum + entry.minutes, 0),
        participants: ranked.length,
        viewerRings: { png: renderRings(ringsInput), alt: describeRings(ringsInput) },
        // Who can read this card, said on the card. The old footnote described
        // the roster; this describes the room, which is the thing somebody about
        // to screenshot it needs to know.
        //
        // The whole sentence comes back from one call. A second clause used to
        // be appended here whenever rows had been left out, which contradicted
        // the sentence it was appended to: the card said nobody was hidden and
        // then counted the hidden in the same breath.
        footnote: leaderboardVisibility({
            privileged,
            // Nothing on a public card is the viewer's own, so nothing on it is
            // withheld from the room. Passing their hidden flag here would make
            // the card claim to be private while sitting in a channel.
            viewerHidden: publicView ? false : viewer.leaderboardOptOut,
            hiddenCount: optedOut,
            privateReply: privateReply && !publicView
        }).note
    });
}
