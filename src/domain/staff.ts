import { ObjectId } from "mongodb";
import { collections } from "../db/client.js";
import type { RetiredCause, SotwColour, StaffDoc } from "../db/types.js";
import { audit } from "./audit.js";
import { LruCache } from "../util/cache.js";
import {
    openDepartmentFilter,
    reconcileDepartmentSpans,
    type Department,
    type DepartmentSpan
} from "./departments.js";

/**
 * Discord ID to staff record, cached.
 *
 * `messageCreate` asks this of every message in a 110,000 member server, before
 * it knows whether the author is staff at all, so almost every call is a miss
 * that costs a round trip to Mongo. Misses are cached too — that is the whole
 * point, since they are the common case — but only briefly, so somebody who
 * joins the department is picked up without a restart.
 *
 * Every write that changes who a Discord ID resolves to invalidates it:
 * `ensureStaff`, `relinkStaff`, `retireStaff` and `returnStaff`.
 *
 * Both hits and misses also expire, which is the belt to that braces. The other
 * writers here — `setTimezone`, `setRingFace`, `setLeaderboardOptOut` — take a
 * staffId and have no Discord ID to invalidate by, so a document they edit
 * would otherwise be served stale from a cached hit indefinitely. A short life
 * means any such gap heals itself within a minute instead of lasting until a
 * restart. The hot path still avoids essentially every query it used to make:
 * one lookup per member per minute against one per message.
 */
const HIT_TTL_MS = 60_000;
const MISS_TTL_MS = 60_000;
const staffByDiscordId = new LruCache<string, { doc: StaffDoc | null; at: number }>(2000);

export function forgetStaffLookup(discordId?: string): void {
    if (discordId === undefined) staffByDiscordId.clear();
    else staffByDiscordId.delete(discordId);
}

export async function findStaffByDiscordId(discordId: string): Promise<StaffDoc | null> {
    const cached = staffByDiscordId.get(discordId);
    if (cached) {
        const age = Date.now() - cached.at;
        if (age < (cached.doc === null ? MISS_TTL_MS : HIT_TTL_MS)) return cached.doc;
    }

    const doc = await collections.staff().findOne({ discordId });
    staffByDiscordId.set(discordId, { doc, at: Date.now() });
    return doc;
}

export async function findStaffById(staffId: ObjectId): Promise<StaffDoc | null> {
    return collections.staff().findOne({ _id: staffId });
}

export async function findManyStaff(staffIds: ObjectId[]): Promise<Map<string, StaffDoc>> {
    if (staffIds.length === 0) return new Map();
    const docs = await collections.staff().find({ _id: { $in: staffIds } }).toArray();
    return new Map(docs.map((doc) => [doc._id.toHexString(), doc]));
}

/**
 * Everybody on the team, in every department.
 *
 * For leave, conduct warnings and Staff of the Week eligibility only. Anything
 * about minutes, rings, shifts or the fortnight review wants
 * `listModerationStaff`: a Community member read through this would be assessed
 * at zero and sit on the leaderboard at zero. `test/departmentRosters.test.ts`
 * holds the list of files allowed to call it.
 */
export async function listActiveStaff(): Promise<StaffDoc[]> {
    return collections.staff().find({ active: true }).toArray();
}

/**
 * The Moderation team: active records with an open Moderation entry, and
 * every record written before departments existed, which were all Moderation.
 */
export async function listModerationStaff(): Promise<StaffDoc[]> {
    return collections
        .staff()
        .find({ active: true, ...openDepartmentFilter("moderation") })
        .toArray();
}

/** Everybody with a record, on the team or not. */
export async function listAllStaff(): Promise<StaffDoc[]> {
    return collections.staff().find({}).toArray();
}

export async function listRetiredStaff(): Promise<StaffDoc[]> {
    return collections.staff().find({ active: false }).toArray();
}

export async function countRetiredStaff(): Promise<number> {
    return collections.staff().countDocuments({ active: false });
}

/**
 * How many active members are hiding from the leaderboard.
 *
 * A count rather than the records, because the one caller needs it before it
 * has acknowledged an interaction: Discord allows three seconds, the leaderboard
 * itself takes longer than that to build, and whether the reply is ephemeral has
 * to be decided at the moment it is deferred.
 */
export async function countHiddenStaff(): Promise<number> {
    return collections
        .staff()
        .countDocuments({ active: true, leaderboardOptOut: true, ...openDepartmentFilter("moderation") });
}

/**
 * Registration is implicit: the first time we see a member of any department,
 * they get a record. Timezone stays null until they set it, and the onboarding
 * gate refuses every other command until they do.
 *
 * `departments` is what their roles say, when the caller knows. A record
 * created without it has no `departments` field and reads as Moderation, as
 * every record did before departments existed; the next role event or boot
 * sweep writes the real answer.
 */
export async function ensureStaff(discordId: string, departments?: ReadonlySet<Department>): Promise<StaffDoc> {
    const now = new Date();
    const spans: DepartmentSpan[] | undefined =
        departments && departments.size > 0
            ? [...departments].map((department) => ({ department, since: now, until: null }))
            : undefined;
    const result = await collections.staff().findOneAndUpdate(
        { discordId },
        {
            $setOnInsert: {
                _id: new ObjectId(),
                discordId,
                previousDiscordIds: [],
                timezone: null,
                timezoneSetAt: null,
                joinedTeamAt: now,
                active: true,
                leaderboardOptOut: false,
                ringFace: null,
                ...(spans ? { departments: spans } : {}),
                createdAt: now
            },
            $set: { updatedAt: now }
        },
        { upsert: true, returnDocument: "after" }
    );
    if (!result) throw new Error(`Failed to upsert staff record for ${discordId}`);
    // The record now exists, or its contents moved. Either way the cached
    // answer for this ID is out of date, and a cached miss would keep a
    // brand-new member unrecognised until it expired.
    forgetStaffLookup(discordId);
    return result;
}

/**
 * Where the member's toolbar is, or null when there is none. Clears the lookup
 * cache so the DM handler compares against the id just stored.
 */
export async function setToolbar(staffId: ObjectId, toolbar: StaffDoc["toolbar"]): Promise<void> {
    const result = await collections
        .staff()
        .findOneAndUpdate({ _id: staffId }, { $set: { toolbar: toolbar ?? null } }, { projection: { discordId: 1 } });
    if (result) forgetStaffLookup(result.discordId);
}

export async function setTimezone(staffId: ObjectId, timezone: string): Promise<void> {
    const now = new Date();
    await collections.staff().updateOne(
        { _id: staffId },
        { $set: { timezone, timezoneSetAt: now, updatedAt: now } }
    );
    await audit("timezone.set", { targetStaffId: staffId, detail: { timezone } });
}

/**
 * The second half of onboarding. Cosmetic, and still required: a member who has
 * never been asked has no face, and the whole point is that the first ring card
 * they ever see is one they chose.
 */
export async function setRingFace(staffId: ObjectId, faceId: string): Promise<void> {
    await collections.staff().updateOne(
        { _id: staffId },
        { $set: { ringFace: faceId, updatedAt: new Date() } }
    );
    await audit("face.set", { targetStaffId: staffId, detail: { face: faceId } });
}

/** Has this member ever chosen a face? */
export function needsRingFace(staff: StaffDoc | null): boolean {
    return !staff || !staff.ringFace;
}

/**
 * A member's own Staff of the Week colour. Only they change it, whether or not
 * they hold the role; applying it to the role is the service's job.
 */
export async function setSotwColour(staffId: ObjectId, colour: SotwColour | null): Promise<void> {
    const now = new Date();
    await collections
        .staff()
        .updateOne({ _id: staffId }, { $set: { sotwColour: colour, sotwColourUpdatedAt: now, updatedAt: now } });
}

export async function setLeaderboardOptOut(
    staffId: ObjectId,
    optOut: boolean
): Promise<void> {
    await collections.staff().updateOne(
        { _id: staffId },
        { $set: { leaderboardOptOut: optOut, updatedAt: new Date() } }
    );
}

export async function setShiftReminderOptOut(
    staffId: ObjectId,
    optOut: boolean
): Promise<void> {
    await collections.staff().updateOne(
        { _id: staffId },
        { $set: { shiftReminderOptOut: optOut, updatedAt: new Date() } }
    );
}

/**
 * Claim the next shift reminder for this member, if the cooldown allows one.
 *
 * One conditional write, so two messages landing together cannot both win. It
 * lives on the record, so a restart cannot hand everybody a fresh reminder.
 */
export async function claimShiftReminder(
    staffId: ObjectId,
    now: Date,
    cooldownMs: number
): Promise<boolean> {
    const result = await collections.staff().updateOne(
        {
            _id: staffId,
            $or: [
                { lastShiftReminderAt: { $exists: false } },
                { lastShiftReminderAt: null },
                { lastShiftReminderAt: { $lte: new Date(now.getTime() - cooldownMs) } }
            ]
        },
        { $set: { lastShiftReminderAt: now } }
    );
    return result.modifiedCount > 0;
}

/**
 * Take somebody off the team. Null when they were already off it, so a member
 * event and a sweep reaching the same person cannot both act.
 */
export async function retireStaff(
    staffId: ObjectId,
    cause: RetiredCause,
    at = new Date()
): Promise<StaffDoc | null> {
    const result = await collections.staff().findOneAndUpdate(
        { _id: staffId, active: true },
        { $set: { active: false, retiredAt: at, retiredCause: cause, updatedAt: at } },
        { returnDocument: "after" }
    );
    if (!result) return null;
    // `active` is read off the cached document by reviewRowFor to decide whether
    // somebody has departed, so a stale copy would draw a departed member as
    // present and offer buttons that refuse.
    forgetStaffLookup(result.discordId);
    await audit("staff.retired", { targetStaffId: staffId, detail: { cause } });
    return result;
}

/** Put somebody back on the team, keeping their settings, history and join date. */
export async function returnStaff(staff: StaffDoc, at = new Date()): Promise<void> {
    const result = await collections.staff().findOneAndUpdate(
        { _id: staff._id, active: false },
        {
            $set: { active: true, retiredAt: null, retiredCause: null, updatedAt: at },
            $push: { retiredPeriods: { from: staff.retiredAt ?? at, to: at } }
        }
    );
    if (!result) return;
    forgetStaffLookup(staff.discordId);
    await audit("staff.returned", { targetStaffId: staff._id });
}

/**
 * Account migration. All history follows automatically, because nothing outside
 * this document keys on Discord ID.
 */
export async function relinkStaff(
    oldDiscordId: string,
    newDiscordId: string,
    actorId: string
): Promise<{ ok: boolean; error?: string; staff?: StaffDoc }> {
    const existing = await findStaffByDiscordId(oldDiscordId);
    if (!existing) return { ok: false, error: "No staff record for the old account." };

    const collision = await findStaffByDiscordId(newDiscordId);
    if (collision && !collision._id.equals(existing._id)) {
        return {
            ok: false,
            error: "The new account already has its own staff record. Ask whoever runs the bot to merge them."
        };
    }

    const result = await collections.staff().findOneAndUpdate(
        { _id: existing._id },
        {
            $set: { discordId: newDiscordId, updatedAt: new Date() },
            $addToSet: { previousDiscordIds: oldDiscordId }
        },
        { returnDocument: "after" }
    );

    // Both IDs change meaning: the old one stops resolving, the new one starts.
    forgetStaffLookup(oldDiscordId);
    forgetStaffLookup(newDiscordId);

    await audit("staff.relink", {
        actorId,
        targetStaffId: existing._id,
        detail: { oldDiscordId, newDiscordId }
    });

    return { ok: true, staff: result ?? undefined };
}

/** The onboarding gate. Null timezone means every action is refused. */
export function needsTimezone(staff: StaffDoc | null): boolean {
    return !staff || !staff.timezone;
}

/** Display timezone, falling back to the accounting zone for un-onboarded staff. */
export function displayTimezone(staff: StaffDoc | null, fallback: string): string {
    return staff?.timezone ?? fallback;
}

/**
 * Bring a record's departments in line with the roles somebody holds, and say
 * what moved. Writes nothing when nothing changed. The caller decides what
 * leaving the last one means; this only keeps the history.
 */
export async function syncDepartments(
    staff: Pick<StaffDoc, "_id" | "discordId" | "departments" | "joinedTeamAt">,
    held: ReadonlySet<Department>,
    now = new Date()
): Promise<{ opened: Department[]; closed: Department[] }> {
    const result = reconcileDepartmentSpans(staff.departments, held, staff.joinedTeamAt, now);
    if (!result.changed) return { opened: [], closed: [] };
    await collections
        .staff()
        .updateOne({ _id: staff._id }, { $set: { departments: result.spans, updatedAt: now } });
    forgetStaffLookup(staff.discordId);
    if (result.opened.length > 0 || result.closed.length > 0) {
        await audit("staff.departments", {
            targetStaffId: staff._id,
            detail: { opened: result.opened, closed: result.closed }
        });
    }
    return { opened: result.opened, closed: result.closed };
}
