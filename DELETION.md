# Deletion procedure

The bot deletes in two places, both Executive-only, both confirmed, and both
writing the audit row before anything goes: **Purge this record** on a leave
card, and `/dev purge`. Everything else is removed by hand, with `mongosh`, by
someone who has decided to do it.

**No path in this bot deletes a warning.** Withdrawing one — by reopening a
review row, or by the button on its card in the warning channel — marks the
record withdrawn and leaves it in place, carrying both reasons: why it was
issued and why it was taken back. A withdrawn warning counts
against nobody, and shows on the record as withdrawn. The only warnings that are
ever removed are the ones `/dev purge` takes with the fortnight that issued them,
and a conduct warning belongs to no fortnight, so a purge never touches one.

That one exception exists because removing a leave record was the only routine
removal, and asking an Executive to open a database shell for it meant either
the shell became routine or the removal never happened. A button that refuses
the unsafe cases and writes an audit row first is more accountable than either.

This document is the procedure for everything else, and the record of what the
buttons will and will not do.

## Reopening a review

**Reopen**, on a decided row in the fortnight review channel.

- Executive only, and it asks for a reason like every other review outcome.
- **Withdraws** the `warnings` documents that row issued — sets `withdrawnAt`,
  `withdrawnBy` and `withdrawalReason` on them — and clears the outcome, the
  reviewer and the note from the `fortnightAssessments` document. The assessment
  itself is not deleted: the figures stand, only the decision goes.
- Nothing is removed. This used to delete the warning outright, which left the
  audit log as the only trace that it had existed; the record now says what
  happened instead. A withdrawn warning counts against nobody and is shown on
  the member's own record marked as withdrawn.
- A row that is warned, reopened and warned again carries two warning documents:
  one withdrawn and one standing. That is the history, and it is correct. Every
  read that has to pick one takes the standing warning: `reviewRowFor` for the
  acknowledgement line, and `findWarning` for the acknowledgement button, which
  used to be an unordered `findOne` and so could tell a member their live
  warning had been withdrawn.
- Warnings withdrawn this way from **before** this change are simply gone — they
  were deleted at the time, and nothing reconstructs them. The audit rows for
  those reopenings remain the only record of them.
- The member is told the decision was withdrawn, unless it was a dismissal:
  they were never told about that one, and announcing its reversal would raise
  the issue the silence existed to avoid.

## Scrubbing assessments that should not exist

`/dev purge [fortnight] [rerun]`, limited to the deployment's administrators rather
than to Executives, confirmed on a card that counts the records and the people
before anything is removed.

- **Locked to rehearsal records** unless `DEV_DANGEROUS_COMMANDS=true` is set in
  the deployment environment. A rehearsal's records were never real and are
  always clearable; everything else needs that switch and a restart. A record
  with no `rehearsal` flag counts as real, which protects everything written
  before the flag existed. Re-checked on the confirmation's second click.
- With no `fortnight`, it takes **every fortnight before the anchor**. Those were
  written by a boot that treated an empty database as downtime and assessed four
  fortnights that closed before the deployment existed. With a `fortnight`, it
  takes exactly that one, which is how rehearsal decisions written before the
  `rehearsal` flag existed are removed.
- Deletes `fortnightAssessments` documents and the `warnings` issued from them.
  Nothing else refers to either: `weeklyStats` and the rings are rebuilt from
  `activityDays` and `shifts`, which this does not touch, so no member's figures,
  streak or leaderboard position move.
- Deletes the review's **messages** as well: the header and every row card, so a
  re-run is read on its own rather than against what is left of the last one.
  The cards are removed from the records held in memory, **before** those
  records are deleted, because the record is the only thing that knows where
  its card is.
- Writes the audit row **first**, with every record embedded including where
  each card was, and abandons the delete if that write fails. `deleteScrubbed`
  requires the receipt `recordScrubIntent` returns, so the order is a type
  error to get wrong rather than a convention. The preview is taken again on the second click
  rather than trusted from the first, and so is the permission.

## The one command that deletes

**Purge this record**, on a decided leave request in the leave log channel.

- Executive only, re-checked on the confirmation as well as on the first click.
- Removes one `leave` document. Never the `staff` record, never a rollup, never
  another leave record belonging to the same person.
- Refuses while the leave is `active` and holds roles that have not been given
  back, because `removedRoles` is the only list of what the member held. End the
  leave first, then purge.
- Names every verdict the purge would move before you confirm, and reassesses
  those fortnights straight after the delete. A fortnight that falls below its
  requirement goes back on the review queue, and the Executives are pinged.
- Writes the audit row **before** deleting, with the whole record embedded, and
  aborts the purge if that write fails. The audit log is the only way back from
  a mistaken purge.
- Edits the log card in place afterwards. The channel keeps the request and the
  decision, and gains a line saying who purged the record behind it.

One other thing deletes, automatically: at boot, a staff record whose Discord
account is a bot is removed, with everything stored against it, in the order
below. A bot was never a person on the team, so there is nobody's record to
keep. The audit log keeps a `staff.botRecordRemoved` row carrying the whole
record and what was counted against it, written before anything is removed. An
account the bot cannot look up is left alone.

Nothing else in the bot deletes anything.

## Before you start

- Deletion is irreversible. Take a dump first: `mongodump --db staffbot`.
- Work out whether you actually need deletion. `/settings export` answers an
  access request under IPP 6 of the Privacy Act 2020 without removing anything,
  and a member leaving the team is handled by the bot, which sets `active: false`
  and `retiredAt`, `retiredCause` and `retiredPeriods` when the role goes and
  retains the record.
- If the member is coming back, or might, do not delete. Taking the role away is
  all it needs, and giving it back returns them.

## Order matters

Delete in dependency order, children before parents. Rollups are derived from
raw data, so removing `activityDays` before `weeklyStats` would leave a rollup
that a later `/admin recompute` cannot rebuild and will not remove:

1. `warnings`
2. `fortnightAssessments`
3. `leave`
4. `weeklyStats`
5. `shifts`
6. `activityDays`
7. `departmentParticipation`
8. `staff`

## Full purge of one staff member

Open a shell against the database:

```bash
docker compose exec mongo mongosh staffbot
```

Find the record and confirm you have the right person before deleting anything:

```javascript
const staff = db.staff.findOne({ discordId: "PUT_DISCORD_ID_HERE" });
printjson(staff);
```

Check `previousDiscordIds` as well: if they have been relinked, the ID you were
given may be an old one.

```javascript
db.staff.findOne({ previousDiscordIds: "PUT_DISCORD_ID_HERE" });
```

With `staff._id` confirmed, purge in order:

```javascript
const id = staff._id;

db.warnings.deleteMany({ staffId: id });
db.fortnightAssessments.deleteMany({ staffId: id });
db.leave.deleteMany({ staffId: id }); // or purge them one by one from the log

// Staff of the Week records are never deleted: they are each week's history.
// Take the person out of them instead.
db.staffOfWeek.updateMany({}, { $pull: { holders: id, removedHolders: id, events: { staffId: id } } });
db.staffOfWeek.updateMany({ staffId: id }, { $set: { staffId: null } });
// A draw keeps the pool it drew from on its `drawn` event, by hex id.
db.staffOfWeek.updateMany({}, { $pull: { "events.$[].detail.pool": { staffId: id.toHexString() } } });

db.weeklyStats.deleteMany({ staffId: id });
db.shifts.deleteMany({ staffId: id });
db.activityDays.deleteMany({ staffId: id });
db.departmentParticipation.deleteMany({ staffId: id });
db.staff.deleteOne({ _id: id });
```

Which departments somebody has been in, and when, lives on the staff record as
`departments`, so it goes with `db.staff.deleteOne` too.
`departmentParticipation` holds one row per Community ticket or appeal channel
a member posted in, per week. It records the channel, never what they wrote.
The weekly close deletes rows older than twelve weeks, so a request about an
older week may find none.

The saved Staff of the Week colour lives on the staff record, so it goes with
`db.staff.deleteOne` above; the late-change notice receipts carry the staff ID
and are already caught by the `deliveries` regex below.

The audit log is intentionally not in that list. It records who did what, which
is an organisational record rather than the subject's own personal information,
and destroying it would remove the evidence that decisions about them were made
properly. If a specific legal request requires its removal too:

```javascript
db.auditLog.deleteMany({ targetStaffId: id });
```

Deliveries are keyed by a string containing the staff ID, so clear those as
well or the member will silently miss a recap if a record is ever recreated:

```javascript
db.deliveries.deleteMany({ _id: { $regex: id.toHexString() } });
```

## Partial purge

Removing participation history but keeping the person on the team, for example
after an agreed reset:

```javascript
const id = db.staff.findOne({ discordId: "PUT_DISCORD_ID_HERE" })._id;

db.activityDays.deleteMany({ staffId: id });
db.weeklyStats.deleteMany({ staffId: id });
db.shifts.deleteMany({ staffId: id });
db.departmentParticipation.deleteMany({ staffId: id });
```

Leave the `staff` document in place. Assessments and warnings are decisions
made about the member rather than raw participation data, so decide about them
explicitly rather than sweeping them up with the rest.

After a partial purge, rebuild the rollups so nothing stale is left behind:

```
/admin recompute weeks:8
```

## Removing only a date range

```javascript
db.activityDays.deleteMany({
    staffId: id,
    date: { $gte: "2026-09-01", $lte: "2026-09-30" }
});
```

Then `/admin recompute` over at least the affected weeks.

## demandBuckets is never in scope

`demandBuckets` holds a channel ID, a UTC hour and a message count. No user ID,
no message content, no way to attribute a row to a person. It is not personal
information and it is never part of a deletion request. Do not delete from it as
part of a purge: it is the only record of what the server's load looked like,
and removing rows silently corrupts every historical coverage heatmap.

`uptimeHours` is the same: a UTC hour and the minutes the bot was connected in
it, with nothing about anybody. Deleting from it turns heard hours into missing
ones, and the heatmaps then drop them from every average.

`pings` is bookkeeping for the reply messages that ping the Executives: a key
naming a leave, warning or assessment by its record id, and where the reply
sits. No user ID. A ping left pointing at a deleted record is harmless; its
reply stays in the channel until somebody deletes it by hand.

## Posted weekly cards are not in the database

The leaderboard log (`leaderboardLogChannelId`) posts each closed week's
standings, by display name and including members hidden from the leaderboard,
and the team recap (`recapChannelId`) can name the
member with the longest run of weeks. Neither message is recorded anywhere the
bot can find again, so a purge leaves them in place. If a request covers them,
edit or delete those messages in Discord by hand. Clearing the member's
`deliveries` does not re-post a week: those receipts are keyed by week alone.

## Verification

```javascript
const id = ObjectId("PUT_STAFF_ID_HERE");
[
    "warnings",
    "fortnightAssessments",
    "leave",
    "weeklyStats",
    "shifts",
    "activityDays",
    "departmentParticipation"
].forEach((name) => print(name, db[name].countDocuments({ staffId: id })));
print("staff", db.staff.countDocuments({ _id: id }));
[
    "holders",
    "removedHolders",
    "staffId",
    "events.staffId"
].forEach((field) => print(`staffOfWeek.${field}`, db.staffOfWeek.countDocuments({ [field]: id })));
print("staffOfWeek.events.detail.pool", db.staffOfWeek.countDocuments({ "events.detail.pool.staffId": id.toHexString() }));
```

Every count should be zero after a full purge.
