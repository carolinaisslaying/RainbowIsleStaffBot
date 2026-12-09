import { inDepartment } from "../domain/departments.js";
import { DiscordAPIError, MessageFlags, type Client, type DMChannel } from "discord.js";
import { ObjectId } from "mongodb";
import { loadConfig, type StaffBotConfig } from "../config/guildConfig.js";
import type { StaffDoc } from "../db/types.js";
import { weekRingFor } from "../domain/carryOver.js";
import { activeLeaveFor, pendingOrApprovedLeaveFor } from "../domain/leave.js";
import { getOpenShift, listOpenShifts, openPauseOf } from "../domain/shifts.js";
import { findStaffById, listActiveStaff, setToolbar } from "../domain/staff.js";
import { toolbarKey, toolbarView, type ToolbarInput, type ToolbarLeave, type ToolbarShift } from "../domain/toolbar.js";
import { editFailureAction, MoveQueue, sendFailureAction } from "../domain/toolbarQueue.js";
import { currentWeekStats } from "../domain/weekly.js";
import { toolbarCard } from "../render/toolbar.js";
import { log } from "../log.js";

/**
 * The quick actions toolbar: one card kept as the last message in each staff
 * member's DM with the bot.
 *
 * Discord has no sticky messages, so staying at the bottom means deleting the
 * card and sending it again beneath whatever buried it (`moveToolbar`, poked by
 * `events/toolbarDm.ts`). A change of state is an edit in place
 * (`refreshToolbar`). Every mutating call for one member runs through one
 * `MoveQueue` key, so a refresh and a move never interleave and two triggers can
 * never leave two toolbars.
 *
 * The queue swallows errors to keep each member's chain alive, so every task
 * here catches and logs its own.
 */

/** The last `toolbarKey` drawn per member, so an unchanged refresh costs nothing. */
const drawn = new Map<string, string>();

/** The client a debounced move runs against; set by the first poke. */
let pokeClient: Client | null = null;

const queue = new MoveQueue(async (key) => {
    if (!pokeClient) return;
    await guarded("Moving the toolbar", key, () => doMove(pokeClient as Client, new ObjectId(key)));
});

async function guarded(what: string, key: string, task: () => Promise<void>): Promise<void> {
    try {
        await task();
    } catch (error) {
        log.error(`${what} for staff ${key} failed`, error);
    }
}

function codeOf(error: unknown): number | undefined {
    return error instanceof DiscordAPIError ? Number(error.code) : undefined;
}

/** Everything the toolbar draws, gathered as `ringCardFor` gathers the ring card. */
export async function toolbarInputFor(
    staff: StaffDoc,
    config: StaffBotConfig,
    now = new Date()
): Promise<ToolbarInput> {
    const [open, stats, active] = await Promise.all([
        getOpenShift(staff._id),
        currentWeekStats(staff._id, config, now),
        activeLeaveFor(staff._id, now)
    ]);
    const ring = await weekRingFor(staff, stats, config, now);

    let shift: ToolbarShift = { kind: "off" };
    if (open) {
        const pause = openPauseOf(open);
        shift = pause
            ? {
                  kind: "away",
                  since: pause.from,
                  endsAt: new Date(pause.from.getTime() + config.autoEndAfterAwayMinutes * 60_000)
              }
            : { kind: "on", since: open.startedAt };
    }

    let leave: ToolbarLeave = { kind: "none" };
    if (active) {
        leave = {
            kind: "active",
            until: active.endDate,
            weekExempt: stats.onLeave,
            extensionTo: active.pendingExtension?.endDate ?? null
        };
    } else {
        const waiting = (await pendingOrApprovedLeaveFor(staff._id)).find(
            (record) => record.status === "pending" || record.status === "approved"
        );
        if (waiting) {
            leave = {
                kind: waiting.status === "pending" ? "requested" : "approved",
                from: waiting.startDate
            };
        }
    }

    return {
        shift,
        leave,
        minutes: stats.activityMinutes,
        target: ring.activityTarget,
        carried: ring.carriedMinutes,
        weeklyTarget: config.weeklyTargetMinutes,
        state: ring.state,
        moderator: inDepartment(staff, "moderation")
    };
}

async function dmChannelOf(client: Client, staff: StaffDoc): Promise<DMChannel> {
    const user = await client.users.fetch(staff.discordId);
    return user.createDM();
}

/** A member on the team and what their toolbar should say now; null for anybody retired. */
async function currentView(staffId: ObjectId) {
    const staff = await findStaffById(staffId);
    if (!staff || !staff.active) return null;
    const config = await loadConfig();
    const view = toolbarView(await toolbarInputFor(staff, config));
    return { staff, view, key: toolbarKey(view) };
}

/** Send a fresh toolbar beneath everything and store where it went. */
async function sendFresh(
    client: Client,
    staff: StaffDoc,
    view: ReturnType<typeof toolbarView>,
    key: string
): Promise<void> {
    const id = staff._id.toHexString();
    try {
        const channel = await dmChannelOf(client, staff);
        const message = await channel.send(toolbarCard(view));
        await setToolbar(staff._id, { channelId: channel.id, messageId: message.id });
        drawn.set(id, key);
    } catch (error) {
        const action = sendFailureAction(codeOf(error));
        if (action === "forget") {
            // Their DMs are closed. Remember this state as drawn, so an unchanged
            // refresh does not knock on the same closed door every five minutes.
            await setToolbar(staff._id, null);
            drawn.set(id, key);
            log.debug(`Could not send the toolbar to staff ${id}: DMs closed`);
            return;
        }
        drawn.delete(id);
        log.warn(`Could not send the toolbar to staff ${id}`, error);
    }
}

type Outcome = "done" | "gone" | "quiet" | "keep";

/** Act on the stored toolbar message; says what became of it. */
async function onStored(
    client: Client,
    staff: StaffDoc,
    act: (channel: DMChannel, messageId: string) => Promise<unknown>
): Promise<Outcome> {
    const stored = staff.toolbar;
    if (!stored) return "gone";
    try {
        const channel = await dmChannelOf(client, staff);
        await act(channel, stored.messageId);
        return "done";
    } catch (error) {
        const action = editFailureAction(codeOf(error));
        if (action === "send") return "gone";
        if (action === "quiet") {
            log.debug(`Could not reach the toolbar of staff ${staff._id.toHexString()}: DMs closed`);
            return "quiet";
        }
        log.warn(`Could not reach the toolbar of staff ${staff._id.toHexString()}`, error);
        return "keep";
    }
}

async function doRefresh(client: Client, staffId: ObjectId, force: boolean): Promise<void> {
    const current = await currentView(staffId);
    if (!current) return;
    const { staff, view, key } = current;
    const id = staffId.toHexString();
    if (!force && drawn.get(id) === key) return;

    const card = toolbarCard(view);
    const outcome = await onStored(client, staff, (channel, messageId) =>
        channel.messages.edit(messageId, {
            components: card.components,
            files: card.files,
            attachments: [],
            // Discord refuses SuppressNotifications on an edit.
            flags: card.flags & ~MessageFlags.SuppressNotifications
        })
    );

    if (outcome === "done") {
        drawn.set(id, key);
    } else if (outcome === "gone") {
        await sendFresh(client, staff, view, key);
    } else if (outcome === "quiet") {
        // DMs closed: the card may still be there, so its id stays stored.
        drawn.set(id, key);
    } else {
        drawn.delete(id);
    }
}

async function doMove(client: Client, staffId: ObjectId): Promise<void> {
    const current = await currentView(staffId);
    if (!current) return;
    const { staff, view, key } = current;

    const outcome = await onStored(client, staff, (channel, messageId) => channel.messages.delete(messageId));
    if (outcome === "keep") return; // Still there, maybe: sending another could leave two.
    if (outcome === "quiet") {
        // DMs closed and the card may still be there: keep its id, send nothing.
        drawn.set(staffId.toHexString(), key);
        return;
    }
    if (staff.toolbar) await setToolbar(staffId, null);
    await sendFresh(client, staff, view, key);
}

async function doRemove(client: Client, staffId: ObjectId): Promise<void> {
    const staff = await findStaffById(staffId);
    drawn.delete(staffId.toHexString());
    if (!staff?.toolbar) return;
    const outcome = await onStored(client, staff, (channel, messageId) => channel.messages.delete(messageId));
    // Closed DMs keep the id too: the card may still be there, and a later
    // return must edit it rather than send a second beside it.
    if (outcome === "done" || outcome === "gone") await setToolbar(staffId, null);
}

/** Edit in place; send if none is stored or it is gone. Skips when toolbarKey is unchanged unless force. */
export async function refreshToolbar(
    client: Client,
    staffId: ObjectId,
    options: { force?: boolean } = {}
): Promise<void> {
    const key = staffId.toHexString();
    await queue.enqueue(key, () => guarded("Refreshing the toolbar", key, () => doRefresh(client, staffId, options.force ?? false)));
}

/**
 * Fire and forget: for call sites where state changed and no DM was posted. It
 * must never delay or fail the action it follows, so a rejection is logged here.
 */
export function refreshToolbarSoon(client: Client, staffId: ObjectId): void {
    void refreshToolbar(client, staffId).catch((error) =>
        log.error("Refreshing the toolbar after a change failed", error)
    );
}

/** Delete the stored toolbar and send a fresh one beneath everything. */
export async function moveToolbar(client: Client, staffId: ObjectId): Promise<void> {
    const key = staffId.toHexString();
    await queue.enqueue(key, () => guarded("Moving the toolbar", key, () => doMove(client, staffId)));
}

export async function removeToolbar(client: Client, staffId: ObjectId): Promise<void> {
    const key = staffId.toHexString();
    await queue.enqueue(key, () => guarded("Removing the toolbar", key, () => doRemove(client, staffId)));
}

/** Debounced move, for the DM signal. */
export function pokeToolbar(client: Client, staffId: ObjectId): void {
    pokeClient = client;
    queue.poke(staffId.toHexString());
}

/**
 * After a restart: every toolbar is edited in place to the current state and
 * never moved, so a restart adds no unread to anybody's DM. Somebody with none
 * gets one sent, and one the member deleted is sent afresh. Each refresh reads
 * the configuration itself, so `config` only fixes the signature boot calls.
 */
export async function toolbarsOnBoot(client: Client, _config: StaffBotConfig): Promise<void> {
    const staff = await listActiveStaff();
    for (const member of staff) {
        await refreshToolbar(client, member._id, { force: true });
    }
    log.info(`Toolbars checked for ${staff.length} staff member(s).`);
}

/** The figure only moves on shift, so only on-shift members are refreshed. */
export async function refreshShiftToolbars(client: Client): Promise<void> {
    const shifts = await listOpenShifts();
    for (const shift of shifts) {
        await refreshToolbar(client, shift.staffId);
    }
}
