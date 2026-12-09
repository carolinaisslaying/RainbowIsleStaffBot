import type { Client } from "discord.js";
import type { StaffBotConfig } from "../config/guildConfig.js";
import {
    hasNoWeeklyRollups,
    missingWeekWindows,
    previousWeekWindow,
    rebuildWeekForAll,
    weekWindowFor
} from "../domain/weekly.js";
import { assessFortnight, backfillPlan, closingFortnightIndex } from "../domain/assessments.js";
import { currentExecutives, runFortnightAssessment } from "../services/assessmentService.js";
import {
    claimFortnightAnnouncement,
    claimLeaderboardLog,
    claimTeamRecap
} from "../services/notifications.js";
import { postTeamRecap } from "../services/teamRecapService.js";
import { postLeaderboardLog } from "../services/leaderboardLogService.js";
import { handoffOnBoot, runHandoffSafely } from "../services/sotwHandoff.js";
import { runRetirementSweep } from "../services/retirementService.js";
import { refreshToolbar } from "../services/toolbarService.js";
import { listActiveStaff } from "../domain/staff.js";
import { pruneParticipation } from "../services/participationService.js";
import { log } from "../log.js";

/**
 * Week close. Rebuilds the week that just ended, then assesses if that week
 * completed a fortnight. Idempotent: rebuilding a week that is already correct
 * writes the same values, and assessing a fortnight twice refreshes the figures
 * without touching any review decision already recorded.
 */
export async function closeWeek(
    client: Client,
    config: StaffBotConfig,
    at = new Date()
): Promise<void> {
    const closing = previousWeekWindow(at, config);
    try {
        await runRetirementSweep(client, config, {}, at);
    } catch (error) {
        log.error("Checking who is on the team failed at week close", error);
    }
    await rebuildWeekForAll(closing, config, at);
    log.info(`Closed week starting ${closing.start.toISOString()}`);

    // Ticket and appeal counts are read for a few weeks at most. Pruning
    // swallows its own failure: a table that grows is no reason to stop a close.
    const pruned = await pruneParticipation(closing.end);
    if (pruned > 0) log.info(`Pruned ${pruned} old participation rows.`);

    // Staff of the Week changes hands for the week that has just begun. After
    // the rollup, because the draw reads the closed week's frozen figures; before
    // the recap, which names the new holder.
    await runHandoffSafely(client, config, weekWindowFor(closing.end, config), at);

    // The team's week, once. Claimed against a receipt like the fortnight
    // announcement, so a rebuild refreshes the figures without posting again.
    try {
        if (await postTeamRecap(client, config, closing)) {
            log.info("Posted the team recap for the closed week.");
        }
    } catch (error) {
        // A recap nobody could post must not stop the assessment that follows.
        log.error("Team recap failed to post", error);
    }

    // The week's final standings, kept in their own channel, on the same
    // receipt rule.
    try {
        if (await postLeaderboardLog(client, config, closing)) {
            log.info("Posted the leaderboard log for the closed week.");
        }
    } catch (error) {
        log.error("Leaderboard log failed to post", error);
    }

    try {
        const fortnightIndex = closingFortnightIndex(closing, config);
        if (fortnightIndex === null) {
            log.info("Week does not complete a fortnight; no assessment run.");
        } else {
            log.info(`Week completes fortnight ${fortnightIndex}; assessing.`);
            await runFortnightAssessment(client, config, fortnightIndex);
        }
    } finally {
        // Last of all: a new week changes every ring on every toolbar.
        await refreshAllToolbars(client);
    }
}

async function refreshAllToolbars(client: Client): Promise<void> {
    try {
        const staff = await listActiveStaff();
        for (const member of staff) {
            await refreshToolbar(client, member._id);
        }
    } catch (error) {
        log.error("Refreshing the toolbars at week close failed", error);
    }
}

/**
 * Boot reconciliation for the scheduler: recompute weeklyStats for any
 * completed week missing a rollup, and run any assessment that was due while
 * the process was down.
 */
export async function catchUpMissedWeeks(
    client: Client,
    config: StaffBotConfig,
    lookbackWeeks = 8,
    at = new Date()
): Promise<void> {
    // Asked before anything is rebuilt, because rebuilding is what stops it
    // being true. A database with no rollups at all is a first boot, not eight
    // weeks of downtime, and the difference decides whether anyone is told.
    const coldStart = await hasNoWeeklyRollups();

    const missing = await missingWeekWindows(config, lookbackWeeks, at);
    if (missing.length === 0) {
        log.info("No missing weekly rollups.");
        await handoffOnBoot(client, config, coldStart, at);
        return;
    }

    log.warn(
        `Rebuilding ${missing.length} missing weekly rollup(s)` +
            (coldStart ? " on a first boot; no reviews will be announced." : " after downtime.")
    );

    for (const window of missing) {
        // The rollup itself is always rebuilt. It is derived from raw activity
        // and shifts, so recomputing it writes the same numbers and tells
        // nobody anything.
        await rebuildWeekForAll(window, config, at);

        // The week that has just closed hands Staff of the Week over before its
        // recap is posted, as the live close does. Older weeks never do.
        if (!coldStart && window.end.getTime() === weekWindowFor(at, config).start.getTime()) {
            await runHandoffSafely(client, config, weekWindowFor(window.end, config), at);
        }

        // The team recap and the leaderboard log follow the same rule as the
        // fortnight announcement: a first boot spends the receipt without
        // posting, so a fresh deployment does not fill either channel with
        // eight weeks of history that closed before it existed.
        if (coldStart) {
            await claimTeamRecap(window.start);
            await claimLeaderboardLog(window.start);
        } else {
            try {
                await postTeamRecap(client, config, window);
            } catch (error) {
                log.error("Team recap failed to post during catch-up", error);
            }
            try {
                await postLeaderboardLog(client, config, window);
            } catch (error) {
                log.error("Leaderboard log failed to post during catch-up", error);
            }
        }

        const fortnightIndex = closingFortnightIndex(window, config);
        if (fortnightIndex === null) continue;

        const plan = backfillPlan({
            coldStart,
            index: fortnightIndex,
            alreadyAnnounced: false
        });

        if (plan === "seed") {
            // Store the figures, then spend the fortnight's one announcement
            // without making it, so it is never announced later either.
            await assessFortnight(
                fortnightIndex,
                config,
                false,
                await currentExecutives(client, config)
            );
            await claimFortnightAnnouncement(fortnightIndex);
            log.info(
                `Fortnight ${fortnightIndex} assessed on a first boot; nobody notified, ` +
                    "and it will not be announced later."
            );
            continue;
        }

        if (plan === "announce") {
            await runFortnightAssessment(client, config, fortnightIndex);
        }
    }

    await handoffOnBoot(client, config, coldStart, at);
}
