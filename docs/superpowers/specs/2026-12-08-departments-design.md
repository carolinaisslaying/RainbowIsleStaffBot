# Community and Appeals departments

## Why

Island Staff only knows about one department, Moderation. Holding `moderationDepartmentRole` is
what being staff means (`tierOf`), and leave, retirement, conduct warnings and Staff of the Week all
follow from that. Community and Appeals staff are on the same team, take leave, can be warned and
deserve Staff of the Week, but none of that works for them because the bot doesn't treat them as
staff.

This spec adds two departments. Moderation keeps everything it has: shifts, rings, the leaderboard,
the fortnight review and activity warnings. Community and Appeals get a staff record, leave, conduct
warnings, retirement and Staff of the Week eligibility, and nothing else.

## Goals

- A person has one staff record however many departments they're in.
- Warnings belong to the person, not to a department.
- A department Lead sees the people in their own department.
- Leave strips and restores department roles in the main server, and Appeals roles in Rainbow Isle:
  Appeals.
- Executives see who in Community and Appeals took part in tickets and appeals that week, when
  choosing Staff of the Week.

## Non-goals

- Activity requirements, the fortnight review or activity warnings for Community or Appeals. Only
  Moderation has minutes.
- Putting Community or Appeals staff into the random Staff of the Week draw.
- Changing `/settings export` or the privacy policy. The status quo stands for now.
- Taking somebody's roles in the appeals server when they leave Appeals for good. A person does
  that.

## Anti-goals

- **Turning on Message Content.** Participation counts come from author, channel and timestamp
  only.
- **Moderation behaving any differently** for somebody who is only a moderator.
- **Community or Appeals staff reaching a moderation roster.** They'd be assessed at 0 minutes and
  sit on the leaderboard at 0, the same failure the bot staff record caused, across a whole
  department.
- **Reading tier from the appeals server.** It's somewhere roles are changed, never where tier is
  decided.
- **Fetching a whole guild's members** in either server.

## Configuration

New keys on `StaffBotConfig`. All of these are roles in the public guild, in the `roles` group:

| Key | Type | Meaning |
|---|---|---|
| `communityDepartmentRole` | role | Holding it puts someone in Community. Empty means the department doesn't exist to the bot. |
| `appealsDepartmentRole` | role | Holding it puts someone in Appeals. Empty means the same. |
| `communityLeadRoles` | role list | Community Leader. Lead tier, Community scope. |
| `appealsLeadRoles` | role list | Appeals Chief Justice. Lead tier, Appeals scope. |

Appeals server leave:

| Key | Type | Meaning |
|---|---|---|
| `appealsServerStaffRole` | role (appeals guild) | The base Appeals staff role there. Put back on return whether or not the snapshot names it. |
| `appealsServerRankRoles` | role list (appeals guild) | Justice, Associate and so on. Stripped only if held. |
| `appealsServerOnLeaveRole` | role (appeals guild) | No permissions, above the appeals bot's role. Given for the length of leave so that bot does not kick them. On before the strip, off after the restore. |

Participation counts:

| Key | Type | Meaning |
|---|---|---|
| `ticketCategoryId` | channel (public guild) | Category that holds Moderation and Community tickets. |
| `communityTicketPrefixes` | string list | Channel name prefixes that mark a Community ticket. |
| `appealsGuildId` | guild id | Rainbow Isle: Appeals. Empty turns appeal counts and appeals-server leave off. |
| `appealsCategoryIds` | channel list (appeals guild) | Every category whose channels are appeals. Any channel under one counts. No name prefix. |

`leadRoles` keeps its key so no existing config breaks. Its description becomes "Moderation leads".
`staffRankRoles` stays one flat list covering ranks in every department, because leave already
strips whichever of them the member holds and restores exactly what it took.

Empty keys turn their feature off, and cards say "not counted" rather than showing a zero.

### Guards

These follow the usual house style: they report a problem and never refuse the setting.

- `staffRolesProblem` checks the new role keys for roles that no longer exist. An empty Community or
  Appeals department role is "optional, unset", shown the way `staffOfWeekRole` is, never "missing".
- The retirement sweep's quarter-of-the-roster threshold also counts **department exits**, per
  department, not just full retirements. Otherwise a deleted Community role would close every
  Community membership in one sweep with nothing to stop it.
- `staffOfWeekRoleOrder` considers the new department and rank roles when deciding whether a
  coloured staff role hides the holder's colour.
- The boot role-hierarchy check and `/dev status` cover the appeals server too: Island Staff needs
  Manage Roles there, with its role above `appealsServerStaffRole` and `appealsServerRankRoles`.

## Membership

A new pure function in `domain/permissions.ts`. It isn't called `Standing`, because
`domain/staffOfWeek.ts` already exports a `Standing` and `checkHolderStanding` already uses the word.

```ts
type Department = "moderation" | "community" | "appeals";

interface Membership {
    tier: Tier;                    // unchanged lattice: none < staff < lead < executive
    departments: Set<Department>;  // from department roles held
    leads: Set<Department>;        // from leadRoles, communityLeadRoles, appealsLeadRoles
}

function membershipOf(member: GuildMember | null, config: StaffBotConfig): Membership;
```

`tierOf` becomes `membershipOf(...).tier`, so every existing caller is unchanged. A member is
`staff` if they hold any department role, `lead` if they hold any lead role, and `executive` as now.
Bots stay `none`. Executives pass every department check.

## Commands

`Command` and its subcommand rules gain an optional `departments` requirement. `requirementsFor`
folds it the same way it folds `tier`: the stricter rule wins, and a rule can raise the bar but
never lower it.

| Command | Requirement |
|---|---|
| `/shift`, `/stats`, `/leaderboard`, `/coverage` | moderation |
| `/leave`, `/warnings view`, `/settings` | any department |
| `/sotw`, `/warnings issue`, `/admin` | Executive, unchanged |

Discord can't hide a command from individual members, so a Community member still sees `/shift` in
their picker. The dispatcher refuses it with "Shifts are for the Moderation team."

`commands/index.ts` gives lead-tier commands `ModerateMembers` as their default member permission
in the staff server. A Community Leader without that permission won't see those commands in the
picker. They're still allowed to run them; fix the server's permissions if it matters.

### Lead scope

Each `isLeadOrAbove` call is a gate. Step 1 goes through every one (16 files today) and gives it a
scope. Calls that are Executive-only (`isExecutive`) are untouched. The rules:

- Moderation Lead views (another member's `/stats` and `/shift`, team totals, hidden leaderboard
  rows, `/coverage`) need `leads.has("moderation")`.
- `/warnings view user:` for somebody else is allowed when the target's current departments overlap
  the caller's `leads`. The Lead sees the whole record, including warnings from another capacity.
- `/leave list` shows a Lead the leave of members in departments they lead. An Executive sees
  everyone, as now.

A test lists every `isLeadOrAbove` call site, so a new one can't be added without choosing a scope.

### Onboarding and the toolbar

Only moderators are asked to pick a ring face. Everyone still sets a timezone, because leave dates
are read and shown in it.

Someone with no moderation membership gets a DM toolbar with leave actions only: no ring, no shift
buttons, no stats and no leaderboard. They don't get the shift reminder DM.

## Staff records

`StaffDoc` gains:

```ts
departments?: { department: Department; since: Date; until?: Date | null }[];
```

- An absent field reads as moderation since `joinedTeamAt`, so every existing record stays valid.
  `reconcileOnBoot` backfills it from the roles members hold now.
- Records are still created on the first role change or interaction, but any department role
  triggers it, not only the moderation role.
- `DELETION.md` gains the field.

### Moderation rosters

`listModerationStaff` is a new reader: active records with an open moderation entry. Every
moderation caller of `listActiveStaff` moves to it, including the fortnight assessment, the
fortnight reminder, the leaderboard, the weekly rollup, the toolbar refresh, notifications, `/dev`
and the Staff of the Week standings. `listActiveStaff` is left for leave, warnings and Staff of the
Week eligibility, which cover everybody.

A test fails if `listActiveStaff` is called from anywhere outside an allowlist of those paths.

## Leave

- `planLeaveRoleRemoval` takes the member's set of department roles instead of
  `moderationDepartmentRole` alone. Rank roles are unchanged.
- The leave doc stores `departmentsAtStart`. On return, every department role in it is put back
  whether or not the snapshot names it, as the moderation role is today. A role change during leave
  can't widen what gets put back.
- `resolveTierAllowingLeave` re-grants Staff tier on the same basis, so a Community member on leave
  can still run `/leave end`. `wearsOnLeaveRole` already works for any department.
- `domain/reconcile.ts` strips every department role while leave is active.

### Appeals server

For someone in Appeals, leave also strips their staff roles in Rainbow Isle: Appeals and restores
them when it ends, as a second pass.

- The leave doc gains `removedAppealsRoles: string[]` beside `removedRoles`, so each server's
  restore puts back exactly what was taken there, plus `appealsServerStaffRole`.
- If the member isn't in the appeals server, or the strip fails, the main-server leave still goes
  ahead. The leave card says in one line what couldn't be done there, so a person can fix it.
- Reconcile covers the appeals server too, so roles handed back by hand during active leave come off
  again at boot. It fetches each member on leave by id, never the guild's member list.

## Retirement per department

`events/retirementMembers.ts` changes:

- Losing a department role, other than to leave, closes that department's entry with `until`.
- Losing the last one runs the existing retirement flow unchanged, including the sweep threshold and
  leave closure.
- Gaining a department role opens an entry. If the person was retired, the existing return path
  runs.

Moving from Moderation to Community or Appeals is continuous, not a retirement and a rejoin. Their
Staff of the Week history and warnings stay attached, and their leave isn't closed by
`closeLeaveOfRetired`.

### Assessment

Someone who leaves Moderation mid-fortnight but stays in another department is assessed as though
they retired from Moderation on that date. The existing `retiredSpans` skip is reused, with the
closed moderation entry added as a span, so they aren't warned for minutes they no longer owed.

### Leaving Appeals

Retiring from Appeals doesn't touch the person's roles in the appeals server. A notice goes to the
staff server, in the same way Staff of the Week's late changes do, so somebody can take the roles
off by hand.

## Conduct warnings

- Any active staff record can be warned, whatever its department. `conductWarningPermitted` checks
  for a current department instead of the moderation role.
- The DM, the log card and the record list lose moderation-specific wording.
- Activity warnings stay moderation-only.

## Staff of the Week

- One award, one holder a week, open to every department.
- `eligibilityFor`'s `notStaff` refusal means "isn't in any department". `refusalText("notStaff")`
  stops saying "Moderation staff". The other refusals are unchanged.
- The random draw stays moderation-only. `drawPool` requires a moderation membership explicitly
  rather than relying on only moderators being able to reach `weeklyTargetMinutes`.
- Community and Appeals staff win only when an Executive runs `/sotw set`.
- Someone in two departments is one candidate. Their moderation minutes count for the draw, and a
  win in either capacity bars them for the next two weeks.

### Executive cards

On the Saturday reminder, `/sotw view` and the `/sotw set` confirmation:

- Moderators show closed-week minutes, as now.
- Community and Appeals staff show their participation count, never "0 minutes", which would read
  as inactivity.
- The barred list covers everyone.

The holder's DM, the handoff notice and the team recap are unchanged and don't name a department.

### The Saturday reminder

Recipients are unchanged. "Most active this week so far" splits into one list per department,
capped at three each:

```
### 🏆 Staff of the Week: next week
14 Dec to 20 Dec
Not decided yet. If nobody is picked, the bot draws a name at random from Moderation.
### Cannot be picked next week
- Mere
- Jules
### Most active this week so far
<:Moderation:1201920411332509727> **Moderation**
1. **Tama** 214 min
2. **Ivy** 187 min
3. **Sam** 160 min (❗ has a leave request for that week waiting for a decision)
<:Community:1201920403564400820> **Community**
1. **Ruby** 11 tickets
2. **Ivy** 7 tickets
3. **Kai** 5 tickets
<:Appeals:1201920406739488850> **Appeals**
1. **Hana** 6 appeals
2. **Theo** 4 appeals
3. **Wren** 1 appeal
-# The weekly minimum is 120 minutes. You can pick somebody who has not met it.
Pick somebody with </sotw set>, or skip the week.
```

- Each department heading leads with its custom emoji, kept in `render/emoji.ts` as
  `DEPARTMENT_EMOJI`, so no call site writes an emoji id. Island Staff must share a server with those
  emoji. If it doesn't, upload them as application emoji and use those ids.
- Someone in two departments appears in both lists, untagged.
- A department with nothing counted yet reads "_Nobody has anything counted yet._". One whose count
  is off reads "_Not counted._". One whose role is unset has no heading.

`/sotw view` keeps one uncapped section per department: the barred list, then Moderation by
minutes, Community by tickets, Appeals by appeals. Each line carries its `pendingLeave` flag.
Someone in two departments appears in both, tagged "also Community" (or the other department).
Members with nothing counted are listed last in their section.

## Participation counts

### Source

`messageCreate`, as for moderation minutes. Without Message Content the bot still gets author,
channel and timestamp, and the channel's name and parent category come from the channel cache. It
reads no message text, embeds or transcripts.

Rejected:

- Message Content: ruled out.
- Island Court's log and transcript embeds: unreadable without that intent.
- Isle Guide's token: a new purpose for another bot's data, and holding its secret.
- Island Court's command metadata: its replies are ephemeral.

### Rules

- **Community.** A message from someone with an open Community membership, in a main-server channel
  under `ticketCategoryId` whose name starts with one of `communityTicketPrefixes`, credits them with
  that channel for the week. Moderation tickets share the category but not the prefixes, so they're
  ignored.
- **Appeals.** A message from someone with an open Appeals membership, in an appeals-server channel
  under any of `appealsCategoryIds`, credits them with that channel for the week. Threads are judged
  by their parent, as `isTracked` does.
- **The count** is distinct channels per person per accounting week. Repeat messages add nothing.
  A channel deleted on close still counts, because the credit was written when the message arrived.
- **What it measures** is taking part, not deciding. A judge who only runs Island Court's ephemeral
  commands isn't credited. That's acceptable because counts are for information only and never feed
  the draw, eligibility or a warning.

Membership is read from the stored record via the cached `findStaffByDiscordId`, never by fetching
the member's roles, so a message costs no Discord request.

### Renames

Credit is decided once, when the message arrives, against the channel's cached name at that moment.
Nothing is re-checked later and nothing is removed. `channelUpdate` keeps the cache current.

- **Close.** The ticket bot renames on close. Earlier messages were already credited. Later ones
  match the closed name, which has no Community prefix, so they credit nobody.
- **Transfer.** A ticket moved into Community counts from the rename onwards. One moved out keeps
  credit already given. Credit is keyed on channel id, so a rename can't count a channel twice.
- **Rename lag.** A message between a transfer and Discord applying the rename matches the old name.
  Rare, and harmless for an information-only count.

Appeal channels are matched by category, so renames don't affect them.

### Storage

A new `departmentParticipation` collection: one document per person, week and channel, unique on
`{ staffId, weekStart, channelId }`, so repeats are a no-op upsert. Each holds the department and the
time of first credit, and nothing from the message. The weekly count is a group-by. The weekly job
deletes rows older than 12 weeks. `DELETION.md` gains the collection.

### Where it shows

Only on the Executive cards above, as "took part in 6 Community tickets" or "took part in 4
appeals". Members don't see their own count.

### The appeals guild in `messageCreate`

`messageCreate` drops everything outside `publicGuildId` today. It gains one exception: messages
from `appealsGuildId` under `appealsCategoryIds` go to the participation counter and nothing else.
They never credit minutes, demand or the shift reminder. Island Staff needs View Channel and Read
Message History in those categories.

## Build order

1. Config keys, `membershipOf`, the `departments` requirement, the Lead scope audit, onboarding and
   toolbar trimming. Nothing changes for moderators. This is the riskiest step, because it touches
   every permission check.
2. `departments` on `StaffDoc`, the boot backfill, `listModerationStaff` and moving every moderation
   roster onto it, per-department retirement with the threshold change, and the assessment skip.
3. Leave across departments and the appeals server, plus reconcile. Invite Island Staff to Rainbow
   Isle: Appeals before this step.
4. Department-neutral warnings and Lead visibility.
5. Staff of the Week eligibility and the Executive cards.
6. Participation counts: config, the `messageCreate` branch, the collection and pruning, the card
   lines.
7. `CLAUDE.md` and `DELETION.md`.

## Tests

- `commandRequirements`: a misspelt department rule fails; a Community-only member is refused
  `/shift`.
- `membershipOf` for every combination: dual department, lead of one department, bot, Executive.
- Every `isLeadOrAbove` call site has a recorded scope.
- Only allowlisted paths call `listActiveStaff`.
- Lead visibility: a Community Leader sees a dual Moderation and Community member's full record and
  doesn't see a moderation-only member; `/leave list` follows the same rule.
- `planLeaveRoleRemoval` with two departments; the restore uses `departmentsAtStart`.
- Appeals-server leave: strips only held ranks; restores `removedAppealsRoles` plus the base role; a
  member missing from the appeals server still gets main-server leave and the card says so.
- Retirement: losing one of two departments doesn't retire; losing the last does; a sweep that
  would close more than a quarter of a department stops.
- Assessment skip after leaving Moderation mid-fortnight.
- Staff of the Week: a Community-only member is eligible for `/sotw set`, never in `drawPool`, and
  barred after a win.
- Participation: the prefix credits Community and ignores Moderation prefixes; a moderator not in
  Community isn't credited; repeats count once; a message after a close rename credits nothing; a
  rename into a Community prefix credits only from then; a rename out keeps earlier credit; any
  channel under an appeals category credits; an appeals-server message credits nothing but
  participation; an empty key shows "not counted", not zero.

## Documentation

`CLAUDE.md` gains a section on departments: membership, Lead scope, `listModerationStaff` and why
the rosters split, and the participation counter's privacy boundary (who posted where, never what).
`DELETION.md` gains `StaffDoc.departments` and `departmentParticipation`.

## Calls made while writing this up

- Moving between departments is continuous. A retire and rejoin would close their leave five
  minutes later and gains nothing.
- `/settings export` and the privacy policy stay as they are. The requester chose to leave this
  for now and deal with it if it becomes an issue.
- Retiring from Appeals posts a notice rather than taking appeals-server roles.
- Appeal channels are anything under a list of categories, with no name prefix. The exact
  categories are for the requester to set.
- `/leave list` is scoped for Leads like `/warnings view`. Not something the requester chose; it
  follows the overlap rule rather than inventing a second one.
- The type is `Membership`, not `Standing`, to avoid a name clash in `domain/staffOfWeek.ts`.

## Left to the builder

File placement, the exact scope of each `isLeadOrAbove` call beyond the rules above, card wording
beyond the examples, and whether `listModerationStaff` filters in the query or after it.
