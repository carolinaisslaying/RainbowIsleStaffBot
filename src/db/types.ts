import type { Department, DepartmentSpan } from "../domain/departments.js";
import type { Binary, ObjectId } from "mongodb";

/**
 * Every collection keys on staffId (ObjectId), never on Discord ID.
 * That is what makes account migration a one-field update.
 */

/** A member's own Staff of the Week colour. `roleColoursFor` turns it into a role write. */
export type SotwColour =
    | { style: "solid"; primary: number }
    | { style: "gradient"; primary: number; secondary: number }
    | { style: "holographic" };

export type RetiredCause = "role_removed" | "left_server";

export interface StaffDoc {
    _id: ObjectId;
    discordId: string;
    previousDiscordIds: string[];
    timezone: string | null;
    timezoneSetAt: Date | null;
    joinedTeamAt: Date;
    active: boolean;
    leaderboardOptOut: boolean;
    /**
     * Chosen ring face, by id. Null until they pick one, which the onboarding
     * gate makes them do; unknown ids fall back rather than failing, so
     * retiring a face cannot break a member's cards.
     */
    ringFace?: string | null;
    /**
     * Their Staff of the Week colour: what they chose, never downgraded to what
     * the server can currently show. Absent or null is "no preference", which
     * leaves the role uncoloured while they hold it. Kept whatever happens to
     * the role — a handoff, a removal, a skip — because it is theirs.
     */
    sotwColour?: SotwColour | null;
    sotwColourUpdatedAt?: Date | null;
    /** Turned off the "you look active, start a shift" DM. Absent reads as on. */
    shiftReminderOptOut?: boolean;
    /** When that DM last went out, for its cooldown. Absent is never. */
    lastShiftReminderAt?: Date | null;
    /** When they came off the team, while they are off it. Absent is never. */
    retiredAt?: Date | null;
    retiredCause?: RetiredCause | null;
    /** Earlier times off the team, which `/coverage member` skips as it skips leave. */
    retiredPeriods?: { from: Date; to: Date }[];
    /**
     * The quick actions toolbar kept at the bottom of the member's DM with the
     * bot. Absent or null means none is known to be there.
     */
    toolbar?: { channelId: string; messageId: string } | null;
    /**
     * Which departments they are in, and were. An open entry (`until` null) is
     * one they are in now. Absent is a record written before departments
     * existed and reads as Moderation since `joinedTeamAt` (`openDepartments`).
     */
    departments?: DepartmentSpan[];
    createdAt: Date;
    updatedAt: Date;
}

/**
 * `pending` exists only before a week is handed off: a pick recorded ahead of
 * time. The handoff turns it into `picked`, and an undecided week into
 * `random` or `empty`. `skipped` is an Executive choosing nobody.
 */
export type StaffOfWeekStatus = "pending" | "picked" | "random" | "skipped" | "empty";

export type StaffOfWeekEventKind =
    | "set"
    | "replaced"
    | "skipped"
    | "removed"
    | "drawn"
    | "pickFailed"
    | "empty"
    | "handoff"
    | "colour"
    | "colourCleared";

export interface StaffOfWeekEvent {
    kind: StaffOfWeekEventKind;
    at: Date;
    /** Discord id of whoever did it; null for the bot. */
    actorId: string | null;
    staffId: ObjectId | null;
    reason: string | null;
    /** The draw pool, the colours applied, why a pick could not be honoured. */
    detail: Record<string, unknown> | null;
}

/**
 * One accounting week of Staff of the Week. Never deleted: a removal is an
 * event. `holders` is everyone who held the role at any point in the week and
 * `removedHolders` the subset taken off with `/sotw remove`, who are neither
 * barred nor credited — `creditedHolders` is the only reader of the two.
 *
 * The arrays and `events` are created by `$addToSet`/`$push` on first write,
 * so an older or partly written document may lack them; readers use `?? []`.
 */
export interface StaffOfWeekDoc {
    _id: ObjectId;
    weekStart: Date;
    status: StaffOfWeekStatus;
    /** The holder now, or the pending pick. Null when nobody. */
    staffId: ObjectId | null;
    /** Discord id of the Executive who decided; null for a draw or nobody. */
    decidedBy: string | null;
    decidedAt: Date | null;
    holders?: ObjectId[];
    removedHolders?: ObjectId[];
    handedOffAt: Date | null;
    events?: StaffOfWeekEvent[];
    createdAt: Date;
    updatedAt: Date;
}

/** One document per staff member per UTC day. The raw store. */
export interface ActivityDayDoc {
    _id: ObjectId;
    staffId: ObjectId;
    /** "2026-09-28", UTC day. */
    date: string;
    /** 180 byte buffer, 1440 bits, bit N = minute N of the UTC day. */
    minutes: Binary;
    /** Popcount cache. Advisory: authoritative value is popcount(minutes). */
    count: number;
}

export type ShiftEndReason =
    | "manual"
    | "max_duration"
    | "auto_ended_away"
    | "leave_started"
    | "reconciled"
    | "terminated"
    | "invisible"
    | "retired";

export type PauseCause = "presence" | "inactivity";

export interface ShiftPause {
    from: Date;
    to: Date | null;
    cause: PauseCause;
}

export interface ShiftDoc {
    _id: ObjectId;
    staffId: ObjectId;
    startedAt: Date;
    endedAt: Date | null;
    endReason: ShiftEndReason | null;
    pauses: ShiftPause[];
    /** Computed on close: total elapsed minus paused. */
    availableMs: number;
    /** Computed on close: activity minutes credited during this shift. */
    activityMinutes: number;
}

export type RingState = "green" | "amber" | "red" | "leave";

/** Materialised rollup. Never the source of truth. */
export interface WeeklyStatsDoc {
    _id: ObjectId;
    staffId: ObjectId;
    weekStart: Date;
    activityMinutes: number;
    shiftMs: number;
    activeDays: number;
    /** Enough leave to exempt the week (`minimumLeaveDays`). Only this greys the rings. */
    onLeave: boolean;
    /** Leave in the week, in whole days (hours / 24, rounded). */
    leaveDays: number;
    ringState: RingState;
}

export type AssessmentStatus = "met" | "below" | "exempt";
export type ReviewOutcome = "warned" | "excused" | "dismissed";

export interface FortnightAssessmentDoc {
    _id: ObjectId;
    staffId: ObjectId;
    fortnightIndex: number;
    windowStart: Date;
    windowEnd: Date;
    week1Minutes: number;
    week2Minutes: number;
    totalMinutes: number;
    /**
     * The policy this fortnight is measured against, snapshotted on first
     * assessment and never re-read from live config, so changing a target does
     * not rewrite past outcomes. Leave can still move the requirement, because
     * leave approved or ended later reassesses the fortnight against these.
     */
    weeklyTargetMinutes: number;
    minimumLeaveDays: number;
    /** Leave in each week, in whole days, and whether it exempted that week. */
    week1LeaveDays: number;
    week2LeaveDays: number;
    week1Exempt: boolean;
    week2Exempt: boolean;
    /** One weekly target per week that still counts: two, one or none. */
    requiredMinutes: number;
    status: AssessmentStatus;
    /**
     * Below, but a leave request still waiting on an Executive would change
     * that if approved. The row offers no Warn until the leave is decided.
     */
    heldForLeave: boolean;
    /**
     * They held an Executive role when the fortnight was assessed and
     * `reviewExecutives` was off, so their row is kept out of the review
     * channel. Fixed by the first real run (a rehearsal's answer is replaced):
     * a later promotion, demotion or config change does not move a past
     * fortnight's queue. Absent reads as reviewed, which is what every earlier
     * row was.
     */
    excludedAsExecutive?: boolean;
    /** When a leave change last reassessed this fortnight after it closed. */
    leaveChangedAt: Date | null;
    reviewedBy: ObjectId | null;
    reviewOutcome: ReviewOutcome | null;
    reviewedAt: Date | null;
    /** Why the Executive decided what they decided. Their words, not generated. */
    reviewNote: string | null;
    /**
     * Where this member's row card lives, so every later state edits that one
     * message instead of posting a second one about the same fortnight. Same
     * role as logChannelId/logMessageId on LeaveDoc.
     */
    reviewChannelId?: string | null;
    reviewMessageId?: string | null;
    /**
     * Written by a rehearsal. Filtered out of every read that feeds a real
     * decision. A rehearsal exercises the real write path because one that
     * skips the writes tests nothing, which only works if nothing real ever
     * reads what it wrote.
     */
    rehearsal?: boolean;
}

/**
 * The header above a fortnight's row cards, and the fortnight's own review
 * state. Keyed by the fortnight index rather than by an ObjectId so posting a
 * queue twice is an upsert and never a duplicate.
 */
export interface FortnightReviewDoc {
    _id: number;
    headerChannelId: string;
    headerMessageId: string;
    postedAt: Date;
    /** When the one reminder was sent. Null until it is, and never reset. */
    remindedAt: Date | null;
}

/**
 * The two rungs a conduct warning can be issued at.
 *
 * They differ by the gravity of the conduct, never by how formal they are:
 * everything issued through this bot is a formal written warning, and informal
 * correction happens in a DM and never reaches this record. Both are New
 * Zealand employment terms, so they mean something outside this bot as well.
 *
 * Neither rung expires. A tier used to also decide how long a warning counted
 * for, which made "Serious Misconduct" read as a termination-level judgement
 * no Executive actually made — that rung is retired rather than made
 * permanent alongside the other two. Every warning weighs one, whatever its
 * tier — the bot has never escalated on its own and does not start by summing
 * these into an action.
 */
export type ConductTier = "caution" | "misconduct";

export const CONDUCT_TIERS: readonly ConductTier[] = ["caution", "misconduct"];

export interface WarningDoc {
    _id: ObjectId;
    staffId: ObjectId;

    /**
     * What kind of warning this is.
     *
     * Absent on every warning written before conduct warnings existed, and read
     * as `activity` when absent — which is what all of them were.
     */
    kind?: "activity" | "conduct";

    /**
     * The assessment that issued it. **Null for a conduct warning**, which
     * belongs to no fortnight.
     *
     * This was required, and several paths still assume they can dereference
     * it. Each of those now guards explicitly rather than trusting the shape.
     */
    assessmentId: ObjectId | null;

    /** The rung. Null for an activity warning, which has no ladder. */
    tier?: ConductTier | null;

    issuedBy: ObjectId;
    issuedAt: Date;
    note: string;
    acknowledgedAt: Date | null;

    /**
     * Withdrawal, which is the only way a warning leaves somebody's total.
     *
     * The record is kept and marked rather than deleted, so it says what
     * happened: issued for this reason, taken back for that one. A withdrawn
     * warning counts nowhere, whatever its clock says.
     */
    withdrawnAt?: Date | null;
    withdrawnBy?: ObjectId | null;
    withdrawalReason?: string | null;

    /**
     * Where its card lives in the warning channel. The same pair `LeaveDoc`
     * carries, and for the same reason: one card, edited in place for the whole
     * life of the record rather than replaced.
     */
    logChannelId?: string | null;
    logMessageId?: string | null;
    /** Written by a rehearsal, and never counted against anyone. */
    rehearsal?: boolean;

    /**
     * Whether the DM carrying this warning actually arrived.
     *
     * Both absent on a warning written before these existed, which reads as
     * "unknown" rather than as a failure — the bot did not record it either way
     * then, and inventing a delivery it never observed would be worse than
     * saying so. Exactly one is set on every warning issued since.
     */
    deliveredAt?: Date | null;
    deliveryFailedAt?: Date | null;

    /**
     * Set when leave approved or changed after the warning took the fortnight
     * it was issued for off the review queue. The warning still stands: an
     * Executive decides whether to withdraw it, and the log card says so.
     */
    coveredByLeaveAt?: Date | null;
}

/**
 * `cancelled` is leave called off before it started: withdrawn by the member
 * while it waited on a decision, or cancelled after approval by them or by an
 * Executive. It
 * is its own state rather than an `ended` leave with no length, because the two
 * read differently to everybody: nobody was away, no roles were removed, and
 * there is nobody to welcome back.
 */
export type LeaveStatus = "pending" | "approved" | "declined" | "active" | "ended" | "cancelled";

export interface LeaveDoc {
    _id: ObjectId;
    staffId: ObjectId;
    requestedAt: Date;
    startDate: Date;
    /**
     * When the leave ends. Required: every leave is booked with a return date.
     * Ending leave early moves this to the moment it ended, so exemption
     * follows the leave actually taken, and keeps the booked date below.
     */
    endDate: Date;
    /** The return date as booked, when the leave ended before it. */
    plannedEndDate: Date | null;
    /**
     * A later return date the member asked for, waiting on an Executive. The
     * leave keeps running on `endDate` until somebody decides.
     */
    pendingExtension: PendingExtension | null;
    /**
     * Every extension that has been decided or dropped, oldest first. The one
     * still waiting is `pendingExtension`. An approval used to be recorded by
     * appending "Extended to 2026-11-29: …" to the member's reason, and a
     * decline or a request dropped by the leave ending left no trace at all.
     */
    extensions?: LeaveExtensionRecord[];
    reason: string;
    status: LeaveStatus;
    decidedBy: ObjectId | null;
    decidedAt: Date | null;
    /** Snapshot of role IDs removed on activation. */
    removedRoles: string[];
    rolesRestoredAt: Date | null;
    /** Role IDs that no longer exist on return. */
    restoreErrors: string[];
    /**
     * The departments the member was in when the leave started. Their base
     * roles go back on return whether or not the snapshot names them, and only
     * theirs, so a role change during leave cannot widen what is put back.
     * Absent on leave that started before departments existed: Moderation.
     */
    departmentsAtStart?: Department[];
    /** Snapshot of role IDs removed in the appeals server, beside `removedRoles`. */
    removedAppealsRoles?: string[];
    /**
     * What could not be done in the appeals server, in one line for the leave
     * card, so a person can do it by hand. Null when nothing went wrong.
     */
    appealsServerNote?: string | null;
    /**
     * The card in the leave channel. Stored so that any later change of state
     * can edit that one card in place, whether a decision, an early end, or the
     * scheduler closing it on time, instead of posting a second message about
     * the same leave.
     */
    logChannelId?: string | null;
    logMessageId?: string | null;
    /**
     * Set when an Executive ended the leave before its own end date. Null for
     * leave that ran its course or that the member ended themselves, so the
     * three cases can be told apart on the record and in the wording.
     */
    endedEarlyBy?: ObjectId | null;
    /** What the Executive who ended it early gave as the reason. The member is told it. */
    endedEarlyReason?: string | null;
    /**
     * Who called approved leave off before it started, and when. The booked
     * dates stay as they were: a cancelled leave covers nothing because its
     * status never counts, not because its dates were moved.
     */
    cancelledBy?: ObjectId | null;
    cancelledAt?: Date | null;
    /**
     * Why. Required from an Executive, who tells the member; optional from the
     * member themselves, whose reason goes on the card for the Executives.
     */
    cancellationReason?: string | null;
}

export interface PendingExtension {
    endDate: Date;
    reason: string;
    requestedAt: Date;
}

/** One extension, once something has become of it. */
export interface LeaveExtensionRecord {
    requestedAt: Date;
    /** The return date it asked to move. */
    fromEndDate: Date;
    /** The return date it asked for. */
    toEndDate: Date;
    reason: string;
    /**
     * `lapsed` when the leave ended or was cancelled while it still waited,
     * so nobody ever decided it.
     */
    outcome: "approved" | "declined" | "lapsed";
    decidedAt: Date;
    /** The Executive who decided it. Null for a lapse. */
    decidedBy: ObjectId | null;
}

/**
 * A reply that pinged the Executives about a card, kept so it can be deleted
 * once the card no longer needs them. Keyed by what it is about
 * (`leave:<id>`, `row:<id>`, `review:<index>` and so on), so there is at most
 * one outstanding ping per thing and a newer one replaces the older.
 */
export interface PingDoc {
    _id: string;
    channelId: string;
    messageId: string;
    at: Date;
}

/** Server load, for the heatmap. No identity attached, ever. */
export interface DemandBucketDoc {
    _id: ObjectId;
    channelId: string;
    hourStart: Date;
    messages: number;
}

/**
 * Which minutes of an hour the bot was connected to the gateway and so able to
 * hear messages. Keyed by the UTC hour start. No identity attached, ever.
 *
 * A set of minute numbers rather than a counter so that recording a minute is
 * idempotent: a timer that fires twice in one minute cannot make an hour look
 * longer than sixty.
 */
export interface UptimeHourDoc {
    _id: Date;
    minutes: number[];
}

export interface AuditLogDoc {
    _id: ObjectId;
    actorId: string | null;
    action: string;
    targetStaffId: ObjectId | null;
    detail: Record<string, unknown>;
    at: Date;
}

/**
 * One-shot delivery receipts: ring closure DMs, recaps, milestones. Keyed by a
 * deterministic string so a duplicate key error is the "already sent" signal.
 * State lives here rather than in memory because the container restarts and a
 * recap must be sent neither twice nor not at all.
 */
export interface DeliveryDoc {
    _id: string;
    at: Date;
}

export interface GuildConfigDoc {
    _id: string;
    [key: string]: unknown;
}

/**
 * One person taking part in one Community ticket or appeal channel in one
 * accounting week. Unique on `{staffId, weekStart, channelId}`, so a second
 * message in the same channel is a no-op. Holds nothing from the message
 * itself: who, where, which week, and when they were first counted. Pruned
 * after `PARTICIPATION_KEEP_WEEKS`.
 */
export interface DepartmentParticipationDoc {
    _id: ObjectId;
    staffId: ObjectId;
    weekStart: Date;
    channelId: string;
    department: "community" | "appeals";
    firstAt: Date;
}
