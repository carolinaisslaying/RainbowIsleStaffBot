import { ObjectId } from "mongodb";
import { collections } from "../db/client.js";
import type {
    AssessmentStatus,
    FortnightAssessmentDoc,
    ReviewOutcome,
    WarningDoc
} from "../db/types.js";
import type { StaffBotConfig } from "../config/guildConfig.js";
import { fortnightAnchorDate } from "../config/guildConfig.js";
import { completesFortnight, fortnightIndexFor, fortnightWindow } from "../time/calendar.js";
import { countMinutesBetween } from "./activity.js";
import { leaveOverlapping, pendingSpansOverlapping } from "./leave.js";
import {
    fortnightRequirement,
    fortnightStatus,
    weekLeave,
    type LeaveSpan
} from "./leaveDays.js";
import { listModerationStaff } from "./staff.js";
import { excludedAsExecutive, executiveFlagToWrite } from "./review.js";
import { weekWindowFor, type WeekWindow } from "./weekly.js";
import { audit } from "./audit.js";

/**
 * The enforcement unit is a fortnight, never a week. Weekly figures are display
 * only and trigger nothing.
 *
 * A member may record 0 minutes in week one and the full target in week two and
 * pass. That is intended. Leave changes how many weekly targets the fortnight
 * asks for (`domain/leaveDays.ts`), never how the minutes are pooled.
 *
 * The bot never issues a warning by itself. It assesses, posts one review card,
 * and waits for an Executive.
 */

export function fortnightIndexForWeek(weekStart: Date, config: StaffBotConfig): number {
    return fortnightIndexFor(weekStart, fortnightAnchorDate(config));
}

/** True when the week closing at this week's end completes a fortnight. */
export function weekClosesFortnight(weekStart: Date, config: StaffBotConfig): boolean {
    return completesFortnight(weekStart, fortnightAnchorDate(config));
}

export function windowForIndex(index: number, config: StaffBotConfig) {
    return fortnightWindow(
        index,
        fortnightAnchorDate(config),
        config.accountingTimezone,
        config.weekStartDay
    );
}

export interface AssessmentRules {
    weeklyTargetMinutes: number;
    minimumLeaveDays: number;
}

/** The rules a fortnight is first assessed under, from live config. */
export function rulesFrom(config: StaffBotConfig): AssessmentRules {
    return {
        weeklyTargetMinutes: config.weeklyTargetMinutes,
        minimumLeaveDays: config.minimumLeaveDays
    };
}

export interface AssessmentComputation extends AssessmentRules {
    staffId: ObjectId;
    fortnightIndex: number;
    windowStart: Date;
    windowEnd: Date;
    week1Minutes: number;
    week2Minutes: number;
    totalMinutes: number;
    week1LeaveDays: number;
    week2LeaveDays: number;
    week1Exempt: boolean;
    week2Exempt: boolean;
    requiredMinutes: number;
    status: AssessmentStatus;
    heldForLeave: boolean;
}

/**
 * The verdict, from figures already fetched. Pure, so every case the leave
 * rules produce can be stated without a database.
 *
 * `pending` is leave still waiting on an Executive. It never changes the
 * verdict, only whether the row is held: a member below the requirement whose
 * pending leave would, if approved, take them off the queue is not somebody to
 * warn yet.
 */
export function assessmentVerdict(options: {
    week1Minutes: number;
    week2Minutes: number;
    counting: LeaveSpan[];
    pending: LeaveSpan[];
    window: { week1Start: Date; week2Start: Date; end: Date };
    rules: AssessmentRules;
}): Pick<
    AssessmentComputation,
    | "totalMinutes"
    | "week1LeaveDays"
    | "week2LeaveDays"
    | "week1Exempt"
    | "week2Exempt"
    | "requiredMinutes"
    | "status"
    | "heldForLeave"
> {
    const { window, rules } = options;
    const totalMinutes = options.week1Minutes + options.week2Minutes;

    const judge = (spans: LeaveSpan[]) => {
        const week1 = weekLeave(spans, window.week1Start, window.week2Start, rules.minimumLeaveDays);
        const week2 = weekLeave(spans, window.week2Start, window.end, rules.minimumLeaveDays);
        const requirement = fortnightRequirement(
            week1.exempt,
            week2.exempt,
            rules.weeklyTargetMinutes
        );
        return { week1, week2, requirement, status: fortnightStatus(totalMinutes, requirement) };
    };

    const actual = judge(options.counting);
    const ifApproved =
        options.pending.length > 0 ? judge([...options.counting, ...options.pending]) : actual;

    return {
        totalMinutes,
        week1LeaveDays: actual.week1.days,
        week2LeaveDays: actual.week2.days,
        week1Exempt: actual.week1.exempt,
        week2Exempt: actual.week2.exempt,
        requiredMinutes: actual.requirement.requiredMinutes,
        status: actual.status,
        heldForLeave: actual.status === "below" && ifApproved.status !== "below"
    };
}

export async function computeAssessment(
    staffId: ObjectId,
    index: number,
    config: StaffBotConfig,
    rules: AssessmentRules = rulesFrom(config)
): Promise<AssessmentComputation> {
    const window = windowForIndex(index, config);

    const [week1Minutes, week2Minutes, counting, pending] = await Promise.all([
        countMinutesBetween(staffId, window.week1Start, window.week2Start),
        countMinutesBetween(staffId, window.week2Start, window.end),
        leaveOverlapping(staffId, window.week1Start, window.end),
        pendingSpansOverlapping(staffId, window.week1Start, window.end)
    ]);

    return {
        staffId,
        fortnightIndex: index,
        windowStart: window.week1Start,
        windowEnd: window.end,
        week1Minutes,
        week2Minutes,
        ...rules,
        ...assessmentVerdict({ week1Minutes, week2Minutes, counting, pending, window, rules })
    };
}

/**
 * What a run of the assessment does to the `rehearsal` flag on a row it finds.
 *
 * A real run **promotes**; a rehearsal never demotes. The flag used to live in
 * `$setOnInsert` alone, which handed realness to whoever created the document —
 * and `/dev rehearse` is always a rehearsal, so reading a fortnight's card before
 * it went out for real branded every row of it a rehearsal for ever. The real
 * run afterwards refreshed the figures, claimed the announcement and DMed the
 * roster, over documents that still said they were not real: the warnings it
 * issued counted against nobody, went to no one but Executives, and the whole
 * fortnight was filtered out of `assessmentHistory`, `warningsFor` and
 * `/settings export`. Nothing said so.
 *
 * Both halves of the update come from here, because MongoDB refuses one that
 * names a path in `$set` and `$setOnInsert` at once. The real run used to carry
 * `rehearsal: false` in both, so every real assessment threw on its first row
 * and the first fortnight went unannounced; a rehearsal named it once and
 * worked, which is how it went unnoticed. A real run's `$set` also covers the
 * insert, so `$setOnInsert` only ever needs the flag for a rehearsal.
 *
 * Pure, and separate, because the asymmetry is the rule and it is worth being
 * able to state it without a database.
 */
export function rehearsalUpdate(rehearsal: boolean): {
    set: { rehearsal?: false };
    setOnInsert: { rehearsal?: true };
} {
    return rehearsal
        ? { set: {}, setOnInsert: { rehearsal: true } }
        : { set: { rehearsal: false }, setOnInsert: {} };
}

/**
 * Persist an assessment. The rules (`weeklyTargetMinutes`, `minimumLeaveDays`)
 * are snapshotted on first write and never re-read from live config: changing
 * a target must not rewrite past outcomes. Everything leave decides is written
 * on every run, because leave approved or ended later is meant to move it. A
 * re-run refreshes the figures but leaves any review decision alone.
 */
export async function saveAssessment(
    computation: AssessmentComputation,
    rehearsal = false,
    leaveChangedAt: Date | null = null,
    executiveFlag?: boolean
): Promise<FortnightAssessmentDoc> {
    const result = await collections.fortnightAssessments().findOneAndUpdate(
        { staffId: computation.staffId, fortnightIndex: computation.fortnightIndex },
        {
            $set: {
                windowStart: computation.windowStart,
                windowEnd: computation.windowEnd,
                week1Minutes: computation.week1Minutes,
                week2Minutes: computation.week2Minutes,
                totalMinutes: computation.totalMinutes,
                week1LeaveDays: computation.week1LeaveDays,
                week2LeaveDays: computation.week2LeaveDays,
                week1Exempt: computation.week1Exempt,
                week2Exempt: computation.week2Exempt,
                requiredMinutes: computation.requiredMinutes,
                status: computation.status,
                heldForLeave: computation.heldForLeave,
                ...(leaveChangedAt ? { leaveChangedAt } : {}),
                // Undefined leaves the stored flag alone: see executiveFlagToWrite.
                ...(executiveFlag === undefined ? {} : { excludedAsExecutive: executiveFlag }),
                // A real run promotes a rehearsal's row to real. See above.
                ...rehearsalUpdate(rehearsal).set
            },
            $setOnInsert: {
                _id: new ObjectId(),
                staffId: computation.staffId,
                fortnightIndex: computation.fortnightIndex,
                weeklyTargetMinutes: computation.weeklyTargetMinutes,
                minimumLeaveDays: computation.minimumLeaveDays,
                ...(leaveChangedAt ? {} : { leaveChangedAt: null }),
                reviewedBy: null,
                reviewOutcome: null,
                reviewedAt: null,
                reviewNote: null,
                reviewChannelId: null,
                reviewMessageId: null,
                ...rehearsalUpdate(rehearsal).setOnInsert
            }
        },
        { upsert: true, returnDocument: "after" }
    );
    if (!result) throw new Error("Failed to persist fortnight assessment");
    return result;
}

/** The rules an existing assessment was first measured against. */
export function rulesOf(assessment: FortnightAssessmentDoc): AssessmentRules {
    return {
        weeklyTargetMinutes: assessment.weeklyTargetMinutes,
        minimumLeaveDays: assessment.minimumLeaveDays
    };
}

export async function findAssessmentFor(
    staffId: ObjectId,
    index: number
): Promise<FortnightAssessmentDoc | null> {
    return collections.fortnightAssessments().findOne({ staffId, fortnightIndex: index });
}

/**
 * Assess every active staff member for the fortnight that just closed.
 *
 * `executives` is the Discord ids of whoever holds an Executive role now, and
 * only matters to a row no real run has written yet: see `executiveFlagToWrite`.
 */
export async function assessFortnight(
    index: number,
    config: StaffBotConfig,
    rehearsal = false,
    executives: ReadonlySet<string> = new Set()
): Promise<FortnightAssessmentDoc[]> {
    const staff = await listModerationStaff();
    const saved: FortnightAssessmentDoc[] = [];
    for (const member of staff) {
        // A fortnight assessed before keeps the rules it was first assessed
        // under, so re-running it after a target changed moves nothing.
        const existing = await findAssessmentFor(member._id, index);
        const computation = await computeAssessment(
            member._id,
            index,
            config,
            existing ? rulesOf(existing) : rulesFrom(config)
        );
        saved.push(
            await saveAssessment(
                computation,
                rehearsal,
                null,
                executiveFlagToWrite(
                    existing,
                    excludedAsExecutive({
                        isExecutive: executives.has(member.discordId),
                        reviewExecutives: config.reviewExecutives
                    })
                )
            )
        );
    }
    await audit("assessment.run", {
        detail: { fortnightIndex: index, assessed: saved.length }
    });
    return saved;
}

/**
 * Whether an index names a real fortnight of the cycle.
 *
 * `fortnightAnchor` is the origin the cycle counts from, and `fortnightIndexFor`
 * floors an unbounded division, so weeks before the anchor come back as
 * negative indices. Those are arithmetic, not fortnights: they describe windows
 * that closed before the cycle began, and on a deployment whose anchor is still
 * in the future that is every window there is. A restart assessed four of them,
 * found every member at 0 of 240 because no data existed yet, and DMed all of
 * them about it. There is no fortnight -6 to have an opinion about.
 */
export function isAssessableFortnight(index: number): boolean {
    return index >= 0;
}

/** The fortnight a closing week completes, or null when it does not complete one. */
export function closingFortnightIndex(
    closingWeek: WeekWindow,
    config: StaffBotConfig
): number | null {
    if (!weekClosesFortnight(closingWeek.start, config)) return null;
    const index = fortnightIndexForWeek(closingWeek.start, config);
    return isAssessableFortnight(index) ? index : null;
}

/** What a run of the assessment is allowed to send. */
export type AnnouncementPlan =
    /** Post the review card and DM each member their outcome. Once, ever. */
    | "announce"
    /** Post the card marked as a rehearsal. No DMs, no receipt, nothing issued. */
    | "rehearse"
    /** Compute and store, tell nobody. */
    | "silent";

/**
 * Whether this run may speak, given the fortnight, the dry run and whether the
 * fortnight has been announced before.
 *
 * A rehearsal deliberately ignores the receipt: the point of a dry run is to be
 * repeatable. It writes no receipt either, so turning the dry run off later
 * still announces the fortnight properly, exactly once.
 */
export function announcementPlan(options: {
    index: number;
    dryRun: boolean;
    alreadyAnnounced: boolean;
}): AnnouncementPlan {
    if (!isAssessableFortnight(options.index)) return "silent";
    if (options.dryRun) return "rehearse";
    return options.alreadyAnnounced ? "silent" : "announce";
}

/**
 * What the boot backfill may do about a fortnight it just rebuilt.
 *
 * Rebuilding a rollup is free: `weeklyStats` is derived and recomputing it
 * writes the same numbers. Announcing is not, and `catchUpMissedWeeks` used to
 * treat "no rollup exists for this week" as "the process was down when that
 * week closed". On a first boot that is true of every week in the lookback, so
 * a fresh deployment announced its own pre-history.
 *
 * A database with no rollups at all is a cold start, not eight weeks of
 * downtime. Its fortnights are seeded: the receipt is written so they are never
 * announced later either, and nobody is told about a fortnight that ended
 * before the bot could measure it.
 */
export function backfillPlan(options: {
    coldStart: boolean;
    index: number;
    alreadyAnnounced: boolean;
}): "announce" | "seed" | "skip" {
    if (!isAssessableFortnight(options.index)) return "skip";
    if (options.alreadyAnnounced) return "skip";
    return options.coldStart ? "seed" : "announce";
}

export function currentFortnightIndex(config: StaffBotConfig, now = new Date()): number {
    return fortnightIndexForWeek(weekWindowFor(now, config).start, config);
}

export async function assessmentsForFortnight(
    index: number
): Promise<FortnightAssessmentDoc[]> {
    return collections
        .fortnightAssessments()
        .find({ fortnightIndex: index })
        .sort({ totalMinutes: 1 })
        .toArray();
}

/**
 * The fortnight's review queue: everyone below, less the Executives left out
 * of it (`inReviewQueue` is the same rule without a database).
 */
export async function belowThresholdFor(index: number): Promise<FortnightAssessmentDoc[]> {
    return collections
        .fortnightAssessments()
        .find({ fortnightIndex: index, status: "below", excludedAsExecutive: { $ne: true } })
        .sort({ totalMinutes: 1 })
        .toArray();
}

export async function findAssessment(id: ObjectId): Promise<FortnightAssessmentDoc | null> {
    return collections.fortnightAssessments().findOne({ _id: id });
}

/**
 * A member's own history, as anything real is allowed to see it.
 *
 * Rehearsals are excluded because they were never real, and fortnights before
 * the anchor because they were never fortnights: an earlier boot assessed four
 * of them against a database that held no data, and those rows would otherwise
 * read as four shortfalls on somebody's record for ever.
 */
export async function assessmentHistory(
    staffId: ObjectId,
    limit = 10,
    /** Only fortnights before this one, so an old review never shows later ones. */
    beforeIndex?: number
): Promise<FortnightAssessmentDoc[]> {
    return collections
        .fortnightAssessments()
        .find({
            staffId,
            rehearsal: { $ne: true },
            fortnightIndex: { $gte: 0, ...(beforeIndex === undefined ? {} : { $lt: beforeIndex }) }
        })
        .sort({ fortnightIndex: -1 })
        .limit(limit)
        .toArray();
}

/** Set, or move, where this row's card lives. */
export async function setReviewCard(
    assessmentId: ObjectId,
    channelId: string,
    messageId: string
): Promise<void> {
    await collections
        .fortnightAssessments()
        .updateOne({ _id: assessmentId }, { $set: { reviewChannelId: channelId, reviewMessageId: messageId } });
}

/**
 * Undo a decision, returning the row to the queue.
 *
 * The warning it issued goes with it: a withdrawn warning that stays on the
 * record is not withdrawn. This is the only path that deletes a warning, so
 * every removal is a reviewed decision with an audit row behind it.
 */
export async function clearReview(assessmentId: ObjectId): Promise<FortnightAssessmentDoc | null> {
    return collections.fortnightAssessments().findOneAndUpdate(
        { _id: assessmentId },
        {
            $set: {
                reviewedBy: null,
                reviewOutcome: null,
                reviewedAt: null,
                reviewNote: null
            }
        },
        { returnDocument: "after" }
    );
}

/** Remove the warnings an assessment issued. Returns how many went. */
/**
 * Withdraw the warnings an assessment issued. Formerly a delete.
 *
 * Reopening a review row used to remove the warning outright, which left the
 * audit log as the only trace that it had ever existed. It is marked withdrawn
 * instead: the record says what happened — issued for this reason, taken back
 * for that one — and `countsNow` excludes it from every total whatever its clock
 * says.
 *
 * There is now no path in this codebase that deletes a warning outside a
 * fortnight purge. That is a stronger position than "reopen is the only one",
 * and `DELETION.md` says so.
 *
 * Already-withdrawn warnings are left alone, so reopening a row twice does not
 * rewrite the first withdrawal's reason with the second one's.
 */
export async function withdrawWarningsFor(
    assessmentId: ObjectId,
    withdrawnBy: ObjectId,
    reason: string,
    at = new Date()
): Promise<number> {
    const result = await collections.warnings().updateMany(
        { assessmentId, withdrawnAt: { $in: [null, undefined] } },
        { $set: { withdrawnAt: at, withdrawnBy, withdrawalReason: reason } }
    );
    return result.modifiedCount;
}

/** Every warning an assessment issued, withdrawn ones included. */
export async function warningsForAssessment(assessmentId: ObjectId): Promise<WarningDoc[]> {
    return collections.warnings().find({ assessmentId }).toArray();
}

/** Withdraw one warning by its own id. The conduct path, which has no row. */
export async function withdrawWarning(
    warningId: ObjectId,
    withdrawnBy: ObjectId,
    reason: string,
    at = new Date()
): Promise<boolean> {
    const result = await collections.warnings().updateOne(
        { _id: warningId, withdrawnAt: { $in: [null, undefined] } },
        { $set: { withdrawnAt: at, withdrawnBy, withdrawalReason: reason } }
    );
    return result.modifiedCount === 1;
}

export async function recordReview(
    assessmentId: ObjectId,
    reviewerStaffId: ObjectId,
    outcome: ReviewOutcome,
    note: string | null
): Promise<FortnightAssessmentDoc | null> {
    return collections.fortnightAssessments().findOneAndUpdate(
        { _id: assessmentId },
        {
            $set: {
                reviewedBy: reviewerStaffId,
                reviewOutcome: outcome,
                reviewedAt: new Date(),
                reviewNote: note
            }
        },
        { returnDocument: "after" }
    );
}

/**
 * An activity warning: the record a fortnight review writes when it warns.
 *
 * The same document a conduct warning is, written the same way — every field
 * present and explicit, `kind` included, so an activity warning is a complete
 * record rather than one the readers have to reconstruct from absences. It
 * lands in the same log channel, carries the same Withdraw button and counts
 * the same one against the member.
 *
 * What stays different is the two things that genuinely differ: it carries an
 * `assessmentId` because a fortnight issued it, and it carries **no `tier`**,
 * because the rungs grade conduct somebody judged and this is a figure the bot
 * computed. `lifetimeDaysFor` reads `warningExpiryDays` for it on that basis.
 */
export async function issueWarning(
    staffId: ObjectId,
    assessmentId: ObjectId,
    issuedBy: ObjectId,
    note: string,
    rehearsal = false
): Promise<WarningDoc> {
    const warning: WarningDoc = {
        _id: new ObjectId(),
        staffId,
        // Written rather than left absent. Absent still reads as `activity`,
        // which is what protects every warning issued before conduct warnings
        // existed, but nothing new should rely on that fallback.
        kind: "activity",
        assessmentId,
        // No rung. An activity warning is issued off a figure the bot computed,
        // and dressing it in one would say something about it nobody decided.
        tier: null,
        issuedBy,
        issuedAt: new Date(),
        note,
        acknowledgedAt: null,
        rehearsal,
        // Unknown until the DM has been attempted. recordWarningDelivery sets
        // exactly one of these the moment we know.
        deliveredAt: null,
        deliveryFailedAt: null,
        withdrawnAt: null,
        withdrawnBy: null,
        withdrawalReason: null,
        // Filled in by `upsertWarningCard`, the same as a conduct warning's.
        logChannelId: null,
        logMessageId: null
    };
    await collections.warnings().insertOne(warning);
    return warning;
}

/**
 * What happened when we tried to tell them.
 *
 * Written straight after the attempt, because "they have not acknowledged it"
 * and "they never received it" are the same silence on a card and completely
 * different facts to an Executive deciding whether somebody has ignored a
 * warning. The row draws them apart.
 */
export async function recordWarningDelivery(
    warningId: ObjectId,
    delivered: boolean,
    at = new Date()
): Promise<void> {
    await collections.warnings().updateOne(
        { _id: warningId },
        {
            $set: delivered
                ? { deliveredAt: at, deliveryFailedAt: null }
                : { deliveredAt: null, deliveryFailedAt: at }
        }
    );
}

/** One warning by its own id, for the acknowledgement a conduct DM carries. */
export async function findWarningById(warningId: ObjectId): Promise<WarningDoc | null> {
    return collections.warnings().findOne({ _id: warningId });
}

/** Every real warning against a member, newest first. Rehearsals are not real. */
export async function warningsFor(staffId: ObjectId): Promise<WarningDoc[]> {
    return collections
        .warnings()
        .find({ staffId, rehearsal: { $ne: true } })
        .sort({ issuedAt: -1 })
        .toArray();
}

/**
 * The warning an assessment issued against a member: the one that still stands.
 *
 * Reopening no longer deletes, so a row warned, reopened and warned again
 * carries two documents against the same assessment. An unordered `findOne`
 * could return either, which on the acknowledgement button meant a member
 * pressing the one in their inbox was told their live warning had been
 * withdrawn. Withdrawn records are the fallback, never the first answer:
 * `reviewRowFor` picks the live warning the same way.
 */
export async function findWarning(
    assessmentId: ObjectId,
    staffId: ObjectId
): Promise<WarningDoc | null> {
    const live = await collections
        .warnings()
        .findOne(
            { assessmentId, staffId, withdrawnAt: { $in: [null, undefined] } },
            { sort: { issuedAt: -1 } }
        );
    if (live) return live;
    return collections.warnings().findOne({ assessmentId, staffId }, { sort: { issuedAt: -1 } });
}

export async function acknowledgeWarning(warningId: ObjectId): Promise<void> {
    await collections
        .warnings()
        .updateOne({ _id: warningId }, { $set: { acknowledgedAt: new Date() } });
}
