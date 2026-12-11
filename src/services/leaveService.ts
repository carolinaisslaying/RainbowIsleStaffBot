import type { Client, GuildMember, SendableChannels } from "discord.js";
import type { ObjectId } from "mongodb";
import type { LeaveDoc, StaffDoc } from "../db/types.js";
import type { StaffBotConfig } from "../config/guildConfig.js";
import {
    addRole,
    existingRoleIds,
    fetchMember,
    guildRoleNames,
    readMember,
    removeRole,
    tryDm
} from "../discord/roles.js";
import { planLeaveRoleRemoval, planRoleRestore, rolesToRestore } from "../domain/reconcile.js";
import {
    allDepartmentRoles,
    departmentRolesOf,
    departmentsFromRoles,
    openDepartments,
    type Department
} from "../domain/departments.js";
import {
    leaveDueToActivate,
    actualEnd,
    leaveDueToEnd,
    markLeaveActive,
    markLeaveCancelled,
    markLeaveEnded,
    noteAppealsServer,
    findLeave,
    otherCountingLeave,
    recordLeaveCard
} from "../domain/leave.js";
import { describeLeaveEffect, leaveEffect, type LeaveSpan } from "../domain/leaveDays.js";
import { fortnightAnchorDate } from "../config/guildConfig.js";
import { findStaffById } from "../domain/staff.js";
import { getOpenShift } from "../domain/shifts.js";
import { finishShift } from "./shiftService.js";
import { audit } from "../domain/audit.js";
import {
    leaveCancelledCard,
    leaveRequestCard,
    noticeCard,
    type RenderedMessage,
    quote
} from "../render/cards.js";
import { leaveHistory } from "../render/leaveHistory.js";
import { leaveTermsText } from "../render/leaveTerms.js";
import { refreshToolbarSoon } from "./toolbarService.js";
import { log } from "../log.js";
import { formatDays, labelDate, ts } from "../time/format.js";
import { EMOJI } from "../render/emoji.js";
import { COLOUR } from "../render/theme.js";
import { cmd } from "../discord/commandMentions.js";
import { staffDisplayName } from "../discord/displayName.js";
import { sendOptions } from "../discord/respond.js";
import { pingExecutives, pingKey, resolvePing } from "./pings.js";
import { reassessAfterLeaveChange } from "./leaveReassess.js";

export async function staffChannel(
    client: Client,
    config: StaffBotConfig,
    channelId: string
): Promise<SendableChannels | null> {
    if (!channelId) return null;
    try {
        const channel = await client.channels.fetch(channelId);
        if (channel?.isSendable()) return channel;
    } catch (error) {
        log.warn(`Could not fetch channel ${channelId}`, error);
    }
    return null;
}

/**
 * Activate approved leave. Snapshots exactly the roles removed, so the return
 * restores exactly what was taken and nothing more.
 */
export async function activateLeave(
    client: Client,
    config: StaffBotConfig,
    leave: LeaveDoc
): Promise<void> {
    const staff = await findStaffById(leave.staffId);
    if (!staff) return;
    // Retired and waiting to have this closed, or to come back and keep it. Either
    // way it does not start: that would take roles and DM somebody off the team.
    if (!staff.active) return;

    const member = await fetchMember(client, config.publicGuildId, staff.discordId);
    let removed: string[] = [];
    // Read before anything is taken: the roles say which departments they are
    // in, and the record answers for somebody who could not be fetched.
    const fromRoles = member ? departmentsFromRoles(member.roles.cache, config) : new Set<Department>();
    const departmentsAtStart = [
        ...(fromRoles.size > 0 ? fromRoles : openDepartments(staff))
    ] as Department[];

    if (member) {
        removed = planLeaveRoleRemoval(
            new Set(member.roles.cache.map((role) => role.id)),
            allDepartmentRoles(config),
            config.staffRankRoles
        );
        for (const roleId of removed) {
            await removeRole(member, roleId, "Leave activated", staff._id);
        }
        await addRole(member, config.onLeaveRole, "Leave activated", staff._id);
        await removeRole(member, config.moderationAvailabilityRole, "Leave activated", staff._id);
    }

    const open = await getOpenShift(staff._id);
    if (open) {
        await finishShift(
            client,
            config,
            staff,
            await staffDisplayName(client, config, staff.discordId, "You"),
            "leave_started"
        );
    }

    const appeals = await stripAppealsRoles(client, config, staff, departmentsAtStart);

    if (
        !(await markLeaveActive(leave._id, removed, {
            departmentsAtStart,
            removedAppealsRoles: appeals.removed,
            appealsServerNote: appeals.note
        }))
    ) {
        // Cancelled between the sweep reading it and now. The roles just taken
        // go straight back, and the member is not told a leave started that
        // they have already been told is off.
        if (member) {
            for (const roleId of removed) {
                await addRole(member, roleId, "Leave cancelled", staff._id);
            }
            await removeRole(member, config.onLeaveRole, "Leave cancelled", staff._id);
        }
        if (appeals.member) {
            for (const roleId of appeals.removed) {
                await addRole(appeals.member, roleId, "Leave cancelled", staff._id);
            }
            await removeRole(appeals.member, config.appealsServerOnLeaveRole, "Leave cancelled", staff._id);
        }
        log.warn(`Leave ${leave._id.toHexString()} was cancelled while activating; roles put back`);
        return;
    }
    refreshToolbarSoon(client, staff._id);
    await audit("leave.activate", {
        targetStaffId: staff._id,
        detail: {
            leaveId: leave._id.toHexString(),
            removedRoles: removed,
            departmentsAtStart,
            removedAppealsRoles: appeals.removed,
            appealsServerNote: appeals.note
        }
    });
    // The card says in one line what could not be done in the appeals server.
    if (appeals.note) {
        const fresh = await findLeave(leave._id);
        if (fresh) await updateLeaveCard(client, config, fresh);
    }

    await tryDm(client, staff.discordId, {
        ...noticeCard(
            `Your leave has started`,
            `You are due back ${ts(leave.endDate, "D")}, ${ts(leave.endDate, "R")}. ` +
                `Use ${cmd("leave end")} if you are back sooner.\n\n` +
                leaveTermsText(config.minimumLeaveDays),
            { colour: COLOUR.settled }
        )
    });
}

/**
 * What a leave change would do to the member's requirements, as the lines the
 * confirmation card and the leave card print.
 *
 * A request is measured against the member's other leave; an extension against
 * the same leave ending on its current date. Either way the member's other
 * counting leave is included, because two leaves in one week add up.
 */
export async function describeLeaveChange(
    config: StaffBotConfig,
    staffId: ObjectId,
    change:
        | { kind: "request"; startDate: Date; endDate: Date }
        | { kind: "extension"; leave: LeaveDoc; endDate: Date }
): Promise<string[]> {
    const others = await otherCountingLeave(
        staffId,
        change.kind === "extension" ? change.leave._id : null
    );
    const before: LeaveSpan[] = others.map((record) => ({
        startDate: record.startDate,
        endDate: record.endDate
    }));
    const span: LeaveSpan =
        change.kind === "request"
            ? { startDate: change.startDate, endDate: change.endDate }
            : { startDate: change.leave.endDate, endDate: change.endDate };
    if (change.kind === "extension") {
        before.push({ startDate: change.leave.startDate, endDate: change.leave.endDate });
    }
    const after =
        change.kind === "request"
            ? [...before, span]
            : [
                  ...before.slice(0, -1),
                  { startDate: change.leave.startDate, endDate: change.endDate }
              ];

    const effect = leaveEffect({
        span,
        before,
        after,
        rules: {
            anchor: fortnightAnchorDate(config),
            timeZone: config.accountingTimezone,
            weekStartDay: config.weekStartDay
        },
        minimumLeaveDays: config.minimumLeaveDays,
        weeklyTargetMinutes: config.weeklyTargetMinutes
    });
    return describeLeaveEffect(effect, {
        kind: change.kind,
        label: (date) => labelDate(date, config.accountingTimezone),
        minimumLeaveDays: config.minimumLeaveDays
    });
}

/**
 * Why a leave ended, which is the only thing that separates three otherwise
 * identical restores. The member reads a different sentence in each case, and
 * only the Executive one is recorded on the document.
 */
export type LeaveEndReason =
    /** Its end date arrived and the sweep closed it. */
    | { kind: "schedule" }
    /** The member ran `/leave end` themselves. */
    | { kind: "member" }
    /** An Executive ended it early from the leave channel, and said why. */
    | { kind: "executive"; discordId: string; staffId: ObjectId; reason: string }
    /** They left the server while on leave. Nobody is told; there is nobody to welcome back. */
    | { kind: "retired"; reason: string };

/**
 * The one renderer for a leave record's card, wherever it is being drawn.
 *
 * Four places used to build this card and each knew a slightly different amount
 * about the record, so the same leave could read as "Approved" in the channel
 * and "ended" in the database. The card is derived from the document here, once,
 * and every state change re-renders through this.
 */
export async function leaveCardFor(
    client: Client,
    config: StaffBotConfig,
    leave: LeaveDoc,
    extra: { purged?: { by: string; at: Date } | null } = {}
): Promise<RenderedMessage> {
    const subject = await findStaffById(leave.staffId);
    const name = subject
        ? await staffDisplayName(client, config, subject.discordId, "Departed member")
        : "an unknown member";
    // Everybody the history names, looked up once, so the history itself is a
    // pure function of the record and can be tested without a database.
    const ids = [
        leave.decidedBy,
        leave.endedEarlyBy,
        leave.cancelledBy,
        ...(leave.extensions ?? []).map((record) => record.decidedBy)
    ].filter((id): id is ObjectId => Boolean(id));
    const names = new Map<string, string>();
    for (const id of ids) {
        const staff = await findStaffById(id);
        names.set(id.toHexString(), staff ? `<@${staff.discordId}>` : "an Executive who has since left");
    }
    const { history, ending, withdrawn } = leaveHistory(
        leave,
        (id) => (id ? names.get(id.toHexString()) ?? "an Executive" : "an Executive")
    );

    const approvedExtensions = (leave.extensions ?? []).filter(
        (record) => record.outcome === "approved"
    );

    const extension = leave.pendingExtension;
    return leaveRequestCard({
        leaveId: leave._id.toHexString(),
        displayName: subject ? `${name} (<@${subject.discordId}>)` : name,
        startDate: leave.startDate,
        endDate: leave.endDate,
        plannedEndDate: leave.plannedEndDate,
        reason: leave.reason,
        status: leave.status,
        history,
        ending,
        withdrawn,
        originalEndDate: approvedExtensions[0]?.fromEndDate ?? null,
        extensionCount: approvedExtensions.length,
        purged: extra.purged ?? null,
        appealsServerNote: leave.appealsServerNote ?? null,
        effectLines:
            leave.status === "pending"
                ? await describeLeaveChange(config, leave.staffId, {
                      kind: "request",
                      startDate: leave.startDate,
                      endDate: leave.endDate
                  })
                : [],
        pendingExtension: extension
            ? {
                  endDate: extension.endDate,
                  reason: extension.reason,
                  effectLines: await describeLeaveChange(config, leave.staffId, {
                      kind: "extension",
                      leave,
                      endDate: extension.endDate
                  })
              }
            : null
    });
}

/**
 * Redraw the request's card in the leave channel to match the record.
 *
 * Best effort by design: the channel card is a record, not the record. A
 * deleted message, a channel the bot lost access to, or a leave from before the
 * card location was stored must not turn a completed restore into an error the
 * member or the Executive has to interpret.
 */
export async function updateLeaveCard(
    client: Client,
    config: StaffBotConfig,
    leave: LeaveDoc
): Promise<void> {
    if (!leave.logChannelId || !leave.logMessageId) return;
    try {
        const channel = await client.channels.fetch(leave.logChannelId);
        if (!channel?.isTextBased()) return;
        const message = await channel.messages.fetch(leave.logMessageId);
        await message.edit(sendOptions(await leaveCardFor(client, config, leave)) as never);
    } catch (error) {
        log.warn(`Could not update the card for leave ${leave._id.toHexString()}`, error);
    }
}

/** Remember where a freshly posted request card lives, so it can be updated. */
export async function rememberLeaveCard(
    leaveId: ObjectId,
    channelId: string,
    messageId: string
): Promise<void> {
    await recordLeaveCard(leaveId, channelId, messageId);
}

/**
 * End leave and restore the snapshot. A role deleted while the member was away
 * is recorded rather than allowed to block the rest of the restore.
 *
 * Returns the card the member was sent, so a caller who ended their own leave
 * can show them the same words rather than composing a second, shorter version
 * of them that then drifts.
 */
export async function endLeave(
    client: Client,
    config: StaffBotConfig,
    leave: LeaveDoc,
    endedBy: LeaveEndReason = { kind: "schedule" },
    /**
     * Where the returned copy will be read, when a caller intends to show it.
     * The DM always gets the direct message registration's command ids; a
     * caller replying in the staff server needs that server's, and one string
     * cannot carry both.
     */
    readIn?: string | null
): Promise<RenderedMessage | null> {
    const staff = await findStaffById(leave.staffId);
    if (!staff) return null;

    const member = await fetchMember(client, config.publicGuildId, staff.discordId);
    const roleNames = await guildRoleNames(client, config.publicGuildId);
    let errors: string[] = [];
    let restored: string[] = [];

    if (member) {
        // The department role goes back whether or not the snapshot names it.
        // Leave that activated before the role was configured, or a role pulled
        // by hand while the member was away, would otherwise leave them locked
        // out of the department they just returned to.
        const wanted = rolesToRestore(
            leave.removedRoles,
            departmentRolesOf(config, leave.departmentsAtStart ?? ["moderation"])
        );
        const plan = planRoleRestore(wanted, new Set(roleNames.keys()));
        errors = plan.errors;
        restored = plan.restore;

        for (const roleId of plan.restore) {
            await addRole(member, roleId, "Leave ended", staff._id);
        }
        await removeRole(member, config.onLeaveRole, "Leave ended", staff._id);
    }

    // The appeals server's half, unless they left the community server: then
    // there is nobody on the team to give anything back to.
    const appealsNote =
        endedBy.kind === "retired" ? null : await restoreAppealsRoles(client, config, staff, leave);

    const earlyBy = endedBy.kind === "executive" ? endedBy.staffId : null;
    const earlyReason =
        endedBy.kind === "executive" || endedBy.kind === "retired" ? endedBy.reason : null;
    let ended = await markLeaveEnded(leave, errors, earlyBy, new Date(), earlyReason);
    // Somebody else ended it first (a second press, the sweep): they sent the
    // DM, wrote the audit row and reassessed, so this call does none of it.
    if (!ended) return null;
    if (appealsNote !== (leave.appealsServerNote ?? null)) {
        await noteAppealsServer(leave._id, appealsNote);
        ended = { ...ended, appealsServerNote: appealsNote };
    }
    refreshToolbarSoon(client, staff._id);
    await audit("leave.end", {
        actorId: endedBy.kind === "executive" ? endedBy.discordId : staff.discordId,
        targetStaffId: staff._id,
        detail: {
            leaveId: leave._id.toHexString(),
            endedBy: endedBy.kind,
            restoreErrors: errors,
            early: endedBy.kind === "executive" || cutShort(leave),
            reason: earlyReason,
            droppedExtension: leave.pendingExtension ?? null
        }
    });

    const summary = {
        leave,
        endedBy,
        restored: restored.map((roleId) => roleNames.get(roleId) ?? "a staff role that no longer exists"),
        missing: errors.map((roleId) => roleNames.get(roleId) ?? roleId),
        inGuild: member !== null,
        minimumLeaveDays: config.minimumLeaveDays
    };
    if (endedBy.kind !== "retired") {
        await tryDm(client, staff.discordId, { ...welcomeBackCard(summary) });
    }

    // The channel card follows the record into its final state, so the leave
    // channel shows one row per request from "pending" through to "back".
    await updateLeaveCard(client, config, ended);
    // An extension nobody decided has nothing left to extend.
    await resolvePing(client, pingKey.extension(leave._id));

    // Ending early shortens the leave actually taken, which can un-exempt a
    // week in a fortnight that has already closed.
    if (ended.endDate.getTime() < leave.endDate.getTime()) {
        await reassessAfterLeaveChange(
            client,
            config,
            leave.staffId,
            [{ startDate: leave.startDate, endDate: leave.endDate }],
            "leave ended early"
        );
    }

    if (errors.length > 0) {
        const line =
            `<@${staff.discordId}> is back from leave, but these staff roles no longer exist ` +
            "and did not come back: " +
            errors.map((roleId) => `**${roleNames.get(roleId) ?? roleId}**`).join(", ") +
            ". Grant the current equivalents by hand.";
        if (leave.logChannelId && leave.logMessageId) {
            await pingExecutives(
                client,
                config,
                pingKey.restore(leave._id),
                { channelId: leave.logChannelId, messageId: leave.logMessageId },
                line
            );
        } else {
            const channel = await staffChannel(client, config, config.leaveChannelId);
            await channel?.send({
                ...noticeCard("Some staff roles could not be restored", line, {
                    colour: COLOUR.adverse,
                    emoji: EMOJI.warning
                })
            });
        }
    }

    return welcomeBackCard({ ...summary, guildId: readIn });
}

/**
 * Call off leave before it starts: approved leave, by an Executive or the
 * member, or a request still waiting on a decision, by the member.
 *
 * Separate from `endLeave` because nothing has happened yet that needs
 * undoing: no roles were removed, nobody was away, and the member is told the
 * leave is off rather than welcomed back from it. The member is DMed only when
 * somebody else cancelled it; they are looking at the reply otherwise. Returns
 * false when the sweep activated the leave first, or a decision declined it,
 * so the caller can say so or end it instead.
 */
export async function cancelLeave(
    client: Client,
    config: StaffBotConfig,
    leave: LeaveDoc,
    /** Null when nobody decided it: they came off the team. Nobody is DMed. */
    by: { discordId: string; staffId: ObjectId } | null,
    reason: string | null
): Promise<boolean> {
    const cancelled = await markLeaveCancelled(leave, by?.staffId ?? null, reason);
    if (!cancelled) return false;

    const staff = await findStaffById(leave.staffId);
    refreshToolbarSoon(client, leave.staffId);
    await audit("leave.cancel", {
        actorId: by?.discordId ?? null,
        targetStaffId: leave.staffId,
        detail: {
            leaveId: leave._id.toHexString(),
            start: leave.startDate,
            end: leave.endDate,
            reason,
            status: leave.status,
            droppedExtension: leave.pendingExtension ?? null
        }
    });

    const themselves = by?.staffId.equals(leave.staffId) ?? false;
    if (by && staff && !themselves && reason) {
        await tryDm(client, staff.discordId, {
            ...leaveCancelledCard({
                startDate: leave.startDate,
                endDate: leave.endDate,
                cancelledBy: by.discordId,
                reason
            })
        });
    }

    await updateLeaveCard(client, config, cancelled);
    // A request withdrawn before a decision leaves nothing for anybody to
    // decide, so the ping that asked for one goes too.
    await resolvePing(client, pingKey.leave(leave._id));
    await resolvePing(client, pingKey.extension(leave._id));

    // Approved leave counts towards exemptions from the moment it is approved,
    // so a leave whose start had already passed when it was called off can
    // have exempted a week that is now closed.
    await reassessAfterLeaveChange(
        client,
        config,
        leave.staffId,
        [{ startDate: leave.startDate, endDate: leave.endDate }],
        "leave cancelled"
    );
    return true;
}

/** Whether the leave stopped before the date it was booked to. */
function cutShort(leave: LeaveDoc, at = new Date()): boolean {
    return leave.endDate.getTime() > at.getTime();
}

/**
 * The message a member gets on the way back in.
 *
 * The old one was a single sentence, "You have your ranks back", which answers
 * none of the questions somebody has after two weeks away:
 * whether the leave is really over, what came back, what starts counting again,
 * and, if they did not end it themselves, who did and why it stopped early. It
 * says all of that, in that order, because that is the order they are asked.
 */
function welcomeBackCard(options: {
    leave: LeaveDoc;
    endedBy: LeaveEndReason;
    restored: string[];
    missing: string[];
    inGuild: boolean;
    minimumLeaveDays: number;
    guildId?: string | null;
}): RenderedMessage {
    const { leave, endedBy } = options;
    const now = new Date();
    // Never before the start, so the range cannot run backwards however this
    // is reached. Cancelling leave that has not started goes to
    // `cancelLeave` instead; this is the floor under that.
    const back = actualEnd(leave, now);
    const away = formatDays(back.getTime() - leave.startDate.getTime());

    const opening =
        endedBy.kind === "executive"
            ? `**Your leave has been ended early** by <@${endedBy.discordId}>. ` +
              `You were booked back ${ts(leave.endDate, "D")}; you are back as of now.\n` +
              `**Why**\n${quote(endedBy.reason)}`
            : endedBy.kind === "member"
              ? "**Your leave is closed** because you ended it."
              : `**Your leave is over.** It ran its full course and closed ` +
                `${ts(leave.endDate, "R")}, as booked.`;

    const lines = [
        opening,
        `You were away ${away}, from ${ts(leave.startDate, "D")} to ${ts(back, "D")}.`,
        ""
    ];

    if (!options.inGuild) {
        lines.push(
            "**Your staff roles are not back.** You are not in the community server, so there was " +
                "nothing to restore them onto. Rejoin and ask an Executive to put them back."
        );
    } else if (options.restored.length > 0) {
        lines.push(
            `**Staff roles restored:** ${options.restored.map((name) => `**${name}**`).join(", ")}.`
        );
    } else {
        lines.push("**No staff roles needed restoring.** None were removed when you left.");
    }

    if (options.missing.length > 0) {
        lines.push(
            `**Not restored:** ${options.missing.map((name) => `**${name}**`).join(", ")}. ` +
                "These no longer exist. The Executives have been told and will sort out the " +
                "current equivalent."
        );
    }

    lines.push(
        "",
        "**What starts again now**",
        "- Your activity counts again from today. Weeks with at least " +
            `${options.minimumLeaveDays} days of your leave in them stay exempt` +
            (cutShort(leave, now)
                ? ", counted on the leave you took rather than the leave you booked."
                : "."),
        "- Your run of weeks in a row meeting the target carries on where it was. Exempt " +
            "weeks didn't break it.",
        "- Your rings and your leaderboard row are no longer greyed out.",
        "",
        `Run ${cmd("shift start", options.guildId)} when you are ready to go on shift.`
    );

    return noticeCard("Welcome back", lines.join("\n"), {
        colour: COLOUR.approved,
        emoji: EMOJI.welcome
    });
}

/**
 * Boundary sweep. Activates approved leave whose start has arrived and ends
 * active leave whose end date has passed. Idempotent, and it reconciles missed
 * runs by looking at dates rather than at what it did last time.
 */
export async function processLeaveTransitions(
    client: Client,
    config: StaffBotConfig,
    now = new Date()
): Promise<void> {
    for (const leave of await leaveDueToActivate(now)) {
        try {
            await activateLeave(client, config, leave);
        } catch (error) {
            log.error(`Failed to activate leave ${leave._id.toHexString()}`, error);
        }
    }
    for (const leave of await leaveDueToEnd(now)) {
        try {
            await endLeave(client, config, leave);
        } catch (error) {
            log.error(`Failed to end leave ${leave._id.toHexString()}`, error);
        }
    }
}

export async function leaveStaffId(leave: LeaveDoc): Promise<ObjectId> {
    return leave.staffId;
}

/** The appeals server, when the deployment names one and the bot can see it. */
async function appealsGuildRoleIds(client: Client, config: StaffBotConfig): Promise<Set<string> | null> {
    if (!config.appealsGuildId) return null;
    try {
        return await existingRoleIds(client, config.appealsGuildId);
    } catch (error) {
        log.warn("Could not read the appeals server's roles", error);
        return null;
    }
}

/**
 * Leave's second pass, for somebody in Appeals: their staff roles in the
 * appeals server. Never stops the leave: a member who is not there, or a strip
 * that fails, leaves the main-server leave going ahead and a line on the card
 * saying what to do by hand.
 */
async function stripAppealsRoles(
    client: Client,
    config: StaffBotConfig,
    staff: StaffDoc,
    departmentsAtStart: readonly Department[]
): Promise<{ removed: string[]; note: string | null; member: GuildMember | null }> {
    const none = { removed: [], note: null, member: null };
    if (!departmentsAtStart.includes("appeals") || !config.appealsGuildId) return none;
    if (
        !config.appealsServerStaffRole &&
        config.appealsServerRankRoles.length === 0 &&
        !config.appealsServerOnLeaveRole
    ) {
        return none;
    }

    const read = await readMember(client, config.appealsGuildId, staff.discordId);
    if (read.kind === "absent") {
        return { ...none, note: "They are not in the appeals server, so the bot took no roles there." };
    }
    if (read.kind === "unknown") {
        return { ...none, note: "The bot could not reach the appeals server. Take their roles there by hand." };
    }
    const planned = planLeaveRoleRemoval(
        new Set(read.member.roles.cache.map((role) => role.id)),
        config.appealsServerStaffRole,
        config.appealsServerRankRoles
    );
    // The on-leave role goes on before anything comes off: the appeals bot
    // kicks members with no role it recognises, and a moment between the two
    // with neither is enough for it.
    const onLeaveGiven = config.appealsServerOnLeaveRole
        ? await addRole(read.member, config.appealsServerOnLeaveRole, "Leave activated", staff._id)
        : true;
    const removed: string[] = [];
    const failed: string[] = [];
    for (const roleId of planned) {
        if (await removeRole(read.member, roleId, "Leave activated", staff._id)) removed.push(roleId);
        else failed.push(roleId);
    }
    const notes = [
        failed.length > 0
            ? `The bot could not take ${failed.length === 1 ? "one role" : `${failed.length} roles`} in the ` +
              "appeals server. Take them by hand."
            : null,
        onLeaveGiven ? null : "The bot could not give them the on-leave role in the appeals server. Give it by hand."
    ].filter((line): line is string => line !== null);
    return { removed, note: notes.length > 0 ? notes.join(" ") : null, member: read.member };
}

/**
 * Put back what leave took in the appeals server: the snapshot, plus the base
 * staff role if they were in Appeals when it started. Returns the line for the
 * card when something could not be done, or null.
 */
async function restoreAppealsRoles(
    client: Client,
    config: StaffBotConfig,
    staff: StaffDoc,
    leave: LeaveDoc
): Promise<string | null> {
    const departments = leave.departmentsAtStart ?? ["moderation"];
    const removed = leave.removedAppealsRoles ?? [];
    const base = departments.includes("appeals") ? [config.appealsServerStaffRole] : [];
    const wanted = rolesToRestore(removed, base);
    const onLeave = departments.includes("appeals") ? config.appealsServerOnLeaveRole : "";
    if ((wanted.length === 0 && !onLeave) || !config.appealsGuildId) return null;

    const read = await readMember(client, config.appealsGuildId, staff.discordId);
    if (read.kind === "absent") {
        return removed.length > 0 ? "They have left the appeals server, so the bot gave nothing back there." : null;
    }
    if (read.kind === "unknown") {
        return "The bot could not reach the appeals server. Give their roles back there by hand.";
    }
    const existing = (await appealsGuildRoleIds(client, config)) ?? new Set<string>();
    const plan = planRoleRestore(wanted, existing);
    let failed = plan.errors.length;
    for (const roleId of plan.restore) {
        if (!(await addRole(read.member, roleId, "Leave ended", staff._id))) failed += 1;
    }
    // Off only once their staff roles are back, for the reason it went on first.
    const onLeaveTaken = onLeave ? await removeRole(read.member, onLeave, "Leave ended", staff._id) : true;
    const notes = [
        failed > 0
            ? `The bot could not give back ${failed === 1 ? "one role" : `${failed} roles`} in the appeals ` +
              "server. Give them back by hand."
            : null,
        onLeaveTaken ? null : "The bot could not take the on-leave role off them in the appeals server. Take it by hand."
    ].filter((line): line is string => line !== null);
    return notes.length > 0 ? notes.join(" ") : null;
}
