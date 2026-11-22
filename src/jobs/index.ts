import { Status, type Client } from "discord.js";
import { cachedConfig, loadConfig, type StaffBotConfig } from "../config/guildConfig.js";
import { everyFiveMinutes, everyHour, everyMinute, onJobFailure, schedule, startScheduler } from "./scheduler.js";
import { jobAlertDue } from "../domain/adminAlerts.js";
import { alertAdmins } from "../services/adminAlerts.js";
import { deliverFortnightReminders } from "../services/fortnightReminderService.js";
import { closeLeaveOfRetired } from "../services/retirementService.js";
import { cmd } from "../discord/commandMentions.js";
import { sweepShifts } from "../services/shiftService.js";
import { processLeaveTransitions } from "../services/leaveService.js";
import { deliverDueRecaps } from "../services/notifications.js";
import { chaseUnworkedQueues } from "../services/assessmentService.js";
import { pruneActivityCache, recomputeCounts } from "../domain/activity.js";
import { closeWeek, catchUpMissedWeeks } from "./weeklyRollup.js";
import { recordOnlineMinute } from "../domain/uptime.js";
import { nextWeekStart, weekStartFor, wallClockIn, zonedToUtc } from "../time/calendar.js";
import { nextReminderAt } from "../domain/staffOfWeek.js";
import { sendReminder, sendReminderIfDue } from "../services/sotwNotices.js";
import { refreshShiftToolbars } from "../services/toolbarService.js";
import { log } from "../log.js";

/**
 * Week close runs at 00:05 in the accounting timezone, five minutes after the
 * boundary, so a message posted at 23:59:59 has certainly been written before
 * the rollup reads it.
 */
function nextWeekClose(): (from: Date) => Date {
    return (from: Date) => {
        // Read at the moment the next boundary is computed, not captured when
        // the job was registered. The scheduler re-arms after every fire and
        // /config set invalidates this cache, so changing accountingTimezone or
        // weekStartDay moves the next close rather than waiting for a restart.
        //
        // It used to close over the config from boot while the job body called
        // loadConfig(), so the rollup ran in the new zone on a schedule still
        // firing in the old one, and the two silently disagreed.
        const config = cachedConfig();
        const zone = config.accountingTimezone;
        const currentWeek = weekStartFor(from, zone, config.weekStartDay);
        const thisWeekClose = offsetMinutes(currentWeek, 5, zone);
        if (thisWeekClose > from) return thisWeekClose;
        return offsetMinutes(nextWeekStart(currentWeek, zone, config.weekStartDay), 5, zone);
    };
}

/** Add whole minutes to a week start, staying on the local wall clock. */
function offsetMinutes(weekStart: Date, minutes: number, zone: string): Date {
    const wall = wallClockIn(weekStart, zone);
    return zonedToUtc(
        {
            year: wall.year,
            month: wall.month,
            day: wall.day,
            hour: wall.hour,
            minute: wall.minute + minutes
        },
        zone
    );
}

export async function registerJobs(client: Client): Promise<void> {
    const config = await loadConfig();

    const lastAlerts = new Map<string, number>();
    onJobFailure(async (name, message) => {
        const now = Date.now();
        if (!jobAlertDue(lastAlerts.get(name), now)) return;
        lastAlerts.set(name, now);
        await alertAdmins(
            client,
            `The ${name} job failed`,
            `\`\`\`\n${message.slice(0, 500)}\n\`\`\`\nIt tries again on its next run. ` +
                `${cmd("dev status")} shows how it is doing. You will not hear about this job ` +
                "again for six hours, however often it fails."
        );
    });

    // Away detection, auto end and the hard shift ceiling.
    schedule("shift-sweep", everyMinute, async (at) => {
        await sweepShifts(client, await loadConfig(), at);
    });

    // Whether the bot could hear messages this minute, so the heatmaps can tell
    // an hour nobody spoke in from an hour it missed. Connected to the gateway,
    // not merely running: a process that has lost its session receives no
    // messages, and that is the outage that would otherwise go unnoticed.
    schedule("uptime", everyMinute, async (at) => {
        if (!client.isReady() || client.ws.status !== Status.Ready) return;
        await recordOnlineMinute(at);
    });

    // Leave activation and return.
    //
    // Every minute rather than every hour, because leave now carries a time of
    // day: a member due back at 09:00 should have their ranks at 09:00 and not
    // whenever the next hour came round. The sweep is date driven and
    // idempotent, so a missed run still self-heals, and it costs two indexed
    // queries when nothing is due.
    schedule("leave-transitions", everyMinute, async (at) => {
        const current = await loadConfig();
        await processLeaveTransitions(client, current, at);
        await closeLeaveOfRetired(client, current, at);
    });

    // The activity figure on an on-shift member's toolbar moves as they work,
    // and nothing else announces it.
    schedule("toolbar-refresh", everyFiveMinutes, async () => {
        await refreshShiftToolbars(client);
    });

    // Recaps are held until each recipient's local 09:00, so this must tick
    // every hour rather than once a week.
    schedule("recaps", everyHour, async (at) => {
        const sent = await deliverDueRecaps(client, await loadConfig(), at);
        if (sent > 0) log.info(`Delivered ${sent} weekly recaps`);
        pruneActivityCache(at);
    });

    // The heads up before a fortnight closes, held until each member's own 09:00,
    // so it ticks hourly for the same reason the recaps do.
    schedule("fortnight-reminders", everyHour, async (at) => {
        const sent = await deliverFortnightReminders(client, await loadConfig(), at);
        if (sent > 0) log.info(`Sent ${sent} fortnight reminders`);
    });

    // Week close: rebuild the closing week, then assess if it completed a
    // fortnight.
    schedule("week-close", nextWeekClose(), async (at) => {
        await closeWeek(client, await loadConfig(), at);
    });

    // Staff of the Week's reminder, at a configurable point in the week. Read
    // from the cached config at each re-arm, like week-close, so changing the
    // offset or the calendar moves it without a restart.
    schedule(
        "sotw-reminder",
        (from) => {
            const current = cachedConfig();
            return nextReminderAt(from, {
                timeZone: current.accountingTimezone,
                weekStartDay: current.weekStartDay,
                offsetMinutes: current.staffOfWeekReminderOffsetMinutes
            });
        },
        async (at) => {
            const sent = await sendReminder(client, await loadConfig(), at);
            if (sent > 0) log.info(`Sent the Staff of the Week reminder to ${sent} Executive(s)`);
        }
    );

    // Nightly popcount recompute. The hot path treats count as advisory
    // precisely so this job is what makes it true.
    schedule(
        "count-recompute",
        (from) => {
            const next = new Date(from);
            next.setUTCHours(3, 20, 0, 0);
            if (next <= from) next.setUTCDate(next.getUTCDate() + 1);
            return next;
        },
        async () => {
            const result = await recomputeCounts();
            log.info(
                `Popcount recompute: ${result.scanned} scanned, ${result.corrected} corrected`
            );
        }
    );

    // The review queue's one reminder. Hourly rather than by the minute: it is
    // measured in days and firing it late by an hour costs nothing.
    schedule("review-reminders", everyHour, async (at) => {
        const sent = await chaseUnworkedQueues(client, await loadConfig(), at);
        if (sent > 0) log.info(`Chased ${sent} unworked review queue(s)`);
    });

    startScheduler();

    // Reconcile missed runs on boot, since the container will have restarted.
    await catchUpMissedWeeks(client, config);
    await processLeaveTransitions(client, config);

    // A reminder that fell due while the process was down still goes, once.
    await sendReminderIfDue(client, config);
}
