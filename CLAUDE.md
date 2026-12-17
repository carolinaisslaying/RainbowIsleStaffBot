# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## Stack

- Node >= 26, TypeScript 5.9.3, ESM (`"type": "module"`, `module`/`moduleResolution: NodeNext`).
  Relative imports **must** carry the `.js` extension, including in `test/`.
- discord.js 14.27.0. Components V2 only (`MessageFlags.IsComponentsV2`). With that flag set,
  `content`, `embeds`, `poll` and `stickers` are unavailable on a message.
- mongodb 6.21.0 (driver, no ODM). MongoDB 8 in Docker.
- @resvg/resvg-js 2.6.2. SVG rasterised to PNG for rings and heatmaps.
- vitest 3.2.7. No linter or formatter is configured; `tsc` is the only static check.

## Commands

```bash
pnpm install                   # pnpm, not npm. There is no package-lock.json.
pnpm typecheck                 # tsc --noEmit
pnpm build                     # tsc -> dist/
pnpm test                      # vitest run (all tests)
pnpm test:watch
pnpm start                     # node dist/index.js (requires build + .env + reachable Mongo)
pnpm dev                       # tsc --watch

pnpm vitest run test/rings.test.ts        # a single file
pnpm vitest run -t "ring state thresholds" # a single test or describe block
```

Docker:

```bash
docker-compose up -d --build   # NOTE: the `docker compose` subcommand is not
                               # available on this machine; use the hyphenated binary
docker-compose logs -f bot
docker exec -it rainbowisle-staffbot-mongo-1 mongosh staffbot
```

`tsconfig.json` sets `rootDir: src` and excludes `test/`, so tests are type-checked by vitest only,
never by `pnpm typecheck`.

## Layout and layering

```
src/
  index.ts        boot sequence (order matters, see below)
  commands/       slash command definitions + execute; index.ts registers them
  events/         interactionCreate (the router), plus button/modal handlers
  services/       orchestration that touches Discord AND the database
  domain/         pure-ish business rules over collections; no discord.js types
  render/         cards, modals, SVG -> PNG. Pure functions of their input
  time/           calendar maths, parsing, formatting, timezone search
  db/             client.ts (collections + index creation), types.ts (all doc shapes)
  config/         env.ts (process env), guildConfig.ts (the runtime config document)
  jobs/           scheduler and the four recurring jobs
  api/            internal HTTP server, never published outside the compose network
```

Dependencies flow `commands`/`events` → `services` → `domain` → `db`. `render/` and `time/` are
leaves and must not import from `services/` or `domain/`.

## Architecture

**Config is a database document, not constants.** `.env` supplies secrets and bootstraps
`guildConfig` on first run; from then on the `guildConfig` document is the source of truth and is
edited with `/config set`. Everything the spec calls configurable is a key on `StaffBotConfig`
(`src/config/guildConfig.ts`). Handlers call `loadConfig()` rather than closing over a config.

**`/config view` reads by department.** `KeyGroup` puts each key under whose it is: servers,
then `team` (every department reads it), then Moderation's own roles and channels, its targets and its
shifts, then Community, Appeals, Staff of the Week and the calendar. Order inside a group is the order
of `CONFIG_KEYS`. A key only Moderation reads carries the department in its name. Four were renamed
for that (`RENAMED_KEYS`): `ensureConfigDocument` moves a stored value to the new name at boot, and
only where the new name is unset; `adoptRenamedKeys` reads an old name the move has not reached; and
`readImport` accepts an old export. An old name is never a key in its own right, and a test fails if
one comes back.

**Configuration says what a setting will do, and never refuses it.** `config/configGuards.ts` holds
that as pure functions, so `/config set` and `/config view` reach the same answer and a document
already in a bad state is flagged without anybody setting the key again. Two of them.
`anchorStatus` catches the case a fresh install is actually in: the default `fortnightAnchor` ships
in the future, `fortnightIndexFor` floors an unbounded division, and `isAssessableFortnight`
correctly rejects every negative index — so the deployment assesses nobody, warns nobody, and says so
only in a debug log. The guard was right; its silence was the bug. `autoEndIsGenerous` catches an
auto-end shorter than the away threshold. Both report with the arithmetic rather than as a refusal:
policy belongs to the Executive, and a bot that argues with its owner gets worked around. There used
to be a third, for a `fortnightRequiredMinutes` nobody could reach by closing both weekly rings; the
key is gone, because the fortnight now asks for one `weeklyTargetMinutes` per week that counts and
the rings and the assessment cannot disagree by construction.

**`weekStartDay` and `accountingTimezone` take a second click.** They are the only two keys that
reach backwards — they move where every week and fortnight begins for every record ever written, so
stored rollups and assessments stop matching the calendar and past verdicts move. The confirmation
counts what is already stored and points at `/admin recompute`. Everything else applies immediately;
this is two keys, not a habit.

**Boot order in `src/index.ts` is deliberate.** Commands register *before* the role-hierarchy
check, because that check fails for reasons only fixable via `/config set`; a failure must not
leave the bot with no commands. `reconcileOnBoot` runs before any scheduler starts, and **seeds `lastSeen` for every open shift it
keeps**. That map lives in this process alone, so a restart emptied it and the sweep fell back to
`shift.startedAt`: every surviving shift older than `awayAfterMinutes` was marked Away on the first
tick after a deploy and auto-ended soon after. The trade is deliberate — somebody who went quiet just
before the restart gets one extra grace period, which is the right direction to be wrong in.

**pnpm, and two settings that are load-bearing.** `pnpm-workspace.yaml` carries them, because pnpm 11
no longer reads the `pnpm` field in package.json and warns on every command if one is there.
`allowBuilds` names **esbuild**, vitest's transform step, whose install script links the prebuilt
binary — and pnpm checks that allowlist before running *any* script, so without the entry every
`pnpm run` fails before it starts rather than the install failing. `engineStrict` makes the
`engines.node` floor a refusal rather than advice, which is right for a floor that exists because the
runtime image pins node:26.

**Docker.** One `pnpm install --frozen-lockfile` for the whole build: the deps stage installs, the
build stage compiles and then `pnpm prune --prod`, and the runtime stage copies that tree rather than
resolving production dependencies a second time. pnpm's `node_modules` is a symlink farm into
`node_modules/.pnpm`, and every link is relative and inside the directory being copied, so the tree
moves between stages intact exactly as npm's flat one did. pnpm is installed with `npm i -g` at a
pinned version rather than through corepack: corepack's place in the Node distribution has been
contested, and a build depending on it would fail on the deploy rather than on the laptop if a base
image dropped it. Every stage is the same base image on the same platform, which is what
makes copying `node_modules` (resvg's prebuilt native binary included) safe. The runtime installs
`fonts-inter`, `fonts-dejavu-core` and `curl` and **asserts the font paths with `test -d`**. That
assertion has already earned itself: it caught `fonts.ts` looking for Inter under `truetype/` when
Debian ships it under `opentype/`. No `fontconfig`: `FONT_OPTIONS` names its directories, so nothing ever
consults it. The healthcheck is curl, not `node -e`; the old one started a Node runtime every 30
seconds. Mongo's healthcheck runs `mongosh`, which is itself a Node program, so it polls every two
minutes with a `start_interval` keeping boot detection fast.

**`seededOnly` sits above the tier check.** `resolveTier` promotes a seeded admin (from
`BOOTSTRAP_ADMIN_IDS`) to Executive, so the tier lattice cannot say "Executive is not enough" and
`Command.seededOnly` does. It gates `/config` — configuration decides who counts as an Executive, so
an Executive who could change it could promote themselves — and all of `/dev`. **A deployment that
names no administrators falls back to the command's tier** (`seededGatePermits`), because locking
configuration to an empty list leaves the bot unconfigurable by anybody, including whoever is trying
to name the first administrator. Refusals never name the environment variable.

**`/dev purge` cannot touch real records unless the deployment says so.** `DEV_DANGEROUS_COMMANDS`
must be exactly `true` in the environment, or `permittedScrub` (`domain/scrub.ts`) narrows a purge
to records flagged `rehearsal: true`. Those were never real, so clearing up after a dry run stays a
one-click job either way — if it did not, nobody would rehearse. Everything else is somebody's
assessment history, and removing it should cost a deliberate change outside Discord plus a restart,
because a mistyped fortnight number is one keystroke. An absent `rehearsal` flag reads as **real**,
which is what protects everything written before the flag existed. The check is re-derived on the
confirmation's second click, not carried from the first: a guard only enforced where the button is
drawn is not a guard. Boot logs a warning while it is on.

This is the one place a card names an environment variable, against the rule below. `/dev` is
`seededOnly` and unreachable by a Moderator, and the only person who can see the refusal is the
person who would have to act on it; telling them the switch exists without naming it would make the
refusal useless.

**`/dev status` is the operator's card.** Uptime, gateway latency, a real Mongo `ping` rather than
the driver's opinion of its own connection, each job's last run and next run from `jobStatus()`
(`jobs/scheduler.ts`), unset required keys, the config warnings below, and whether
`DEV_DANGEROUS_COMMANDS` is on. Accent is the summary: red when something is broken, amber when
something is merely unset, green when there is nothing to say. It is the second card allowed to name
an environment variable, for the same reason `/dev purge` is: `seededOnly` means the only reader is
the person who would go and change it.

**`/dev` is rehearsals and cleanup; `/admin` is the real thing.** `/dev rehearse` is *always* a
rehearsal, so there is no flag to leave in the wrong position — a `rehearse:` option on the real
command is how a dry run once wrote real warnings. `/dev recap` previews either recap without
claiming a receipt. `/dev purge` deletes a fortnight's assessments, the warnings they issued **and
their cards in the review channel**, optionally rehearsing it again straight afterwards: a re-run
posted beside the last run's leftovers is read against them. It says on the confirmation how many of
the records came from a rehearsal and how many are real.

**Two bulk paths, one runner.** The header offers `Decide all N remaining` and, from two rows up,
`Decide some…`. "All" confirms on a card naming everybody it would touch, then takes a reason.
"Some" skips the confirmation because its modal *is* the confirmation: a checkbox group of the
undecided rows (each labelled with its figures, so a subset is chosen on the evidence), a radio group
for the outcome, and the reason. Nothing starts ticked — a mistimed submit decides nobody, and the
button beside it already exists for the everyone case.

Both hand their rows to `runDecisions`, which is the only place the loop lives. A subset warning has
to be the same warning, written the same way, as a bulk one; two copies of that loop is the drift
`applyDecision` and `reviewRowFor` already exist to prevent.

**Discord caps a checkbox group at ten options** (`SUBSET_MAX`), so a longer queue is offered its
first ten and told so on the modal. Decided rows leave the undecided set, so pressing the button
again offers the next ten: it converges without anybody holding a page number. The ticked ids are
read back from the database and re-filtered to undecided rather than trusted from the modal, which
can sit open while somebody else works the queue — a row decided in the meantime is reported as
moved on, never decided twice.

**A bulk decision reports as it runs, on the card that asked for it.** The confirmation card becomes
the progress card becomes the result: the modal submit is its own interaction, so deferring a *reply*
opened a second ephemeral message and left the confirmation above it with live buttons — pressable
again, to start a second run over rows the first had just decided. It defers an *update* instead,
which edits the message the button was on. Guarded on `isFromMessage()` **and** on that message being
ephemeral (`deferOntoOwnCard`), because the same handler must never overwrite a public card with one
Executive's progress — and the subset modal is opened from the public header, so that branch is
load-bearing rather than defensive.
"Leave them" and "nothing left to decide" replace the confirmation for the same reason.

Twelve rows is twelve records, twelve DMs and twelve card
edits, so that card is edited as it goes (throttled to 1.5s; the first tick always
goes, and the finished card is a separate send after the header is redrawn, not a tick)
and each row's own card is redrawn the moment it is decided. `refreshQueueHeader` is split from
`postReviewQueue` for this: the header carries the count and changes on every decision, while the
rows do not, and redrawing all of them per click costs a Discord edit per member in the queue. The
modal's customId carries the count the confirmation showed, so a run that finds fewer rows says how
many somebody else decided while it sat open rather than quietly absorbing the difference.

**Two guilds, and a third for appeals.** Roles live in the public guild; commands answer in the staff
guild or in DMs, `/callmod` aside. The appeals server, when `appealsGuildId` is set, is read for
appeal participation and written to only by leave; its keys show as ids on `/config view` because
the bot cannot mention another server's roles.
`resolveTierAllowingLeave` in `interactionCreate.ts` re-grants Staff tier to members whose
department role was removed by active leave, or they could not run `/leave end`.

Consequently **permissions read the public guild and display names read the staff guild**, and the
two must not be confused. `fetchPublicMember` is for roles and tiers only. Every name the bot prints
goes through `staffDisplayName` (`src/discord/displayName.ts`), which prefers the staff guild's
nickname, falls back to the public guild's, then to a caller-supplied last resort. Never print
`member.displayName` from a member fetched for a permission check: that member came from the public
guild, and its name is the community nickname rather than the one the staff room uses. That was
the bug: one person appeared under two different names depending on which card they were on.

**Three departments, one team.** Moderation, Community and Appeals (`domain/departments.ts`). A
member is staff if they hold a department role or an Executive role in the public guild.
`membershipOf` (`domain/permissions.ts`) returns `{tier, departments, leads}` in one call, and
`tierOf` is its tier. Each department has its own Lead roles: `moderationLeadRoles` for Moderation, then
`communityLeadRoles` and `appealsLeadRoles`. A Lead counts as in the department they lead, with or
without its base role, because Moderation Leads have always been assessed. `scopeTier` reads a Lead
as plain staff outside their own department. `leadReaches` lets a Lead read the record of anybody
who shares a department with them, so a Community Leader sees a member in Moderation and Community
and not one in Moderation alone. `/leave list` and `/warnings view` both use it. For somebody off
the team, `scopeDepartments` uses the departments they last left, so their old Leads can still read
their warnings. An Executive with no department role records as Moderation
(`recordedDepartments`).

Commands and subcommands carry `departments`, and `requirementsFor` keeps the intersection of the
two. Executives pass every rule. `/shift`, `/stats` and the ring settings are Moderation's; leave,
warnings and Staff of the Week are open to everybody. Only moderators are asked to pick a ring
face, and the toolbar draws no ring for anybody else.

`StaffDoc.departments` keeps one span per department (`since`, `until`), so a member who moves
between departments stays continuous on the team. `reconcileDepartmentSpans` closes the spans for
departments they lost and opens new ones, and `syncDepartments` writes and audits the result. **A
record with no `departments` field reads as Moderation.** Every record written before departments
existed looks like that, so nothing needed a migration, and `openDepartmentFilter` applies the same
rule in Mongo. The first sweep after an upgrade fills the field in through the retirement plan's
`moving` list, and never counts a legacy record as an exit.

**Minutes, rings, reviews and the leaderboard are Moderation's alone.** `listModerationStaff` is the
roster for all of them: the fortnight assessment and its reminder, the leaderboard and its log, empty
rollups, the team recap's head count, notifications and `/dev`. `listActiveStaff` returns everybody,
for leave, warnings, retirement and Staff of the Week. `test/departmentRosters.test.ts` lists the
files allowed to call it, because one wrong call puts a Community member on the leaderboard at zero
minutes. A member who leaves Moderation mid-fortnight drops out of that fortnight's assessment, as a
retired member does, and `/coverage member` skips their hours after the Moderation span closed
(`departmentClosedSpans`).

**Retirement is per department.** Losing one of two departments closes that span and nothing else,
plus any open shift if the lost one was Moderation. Losing the last one retires the member as before.
The sweep applies its quarter threshold to each department too (`departmentExitsOverThreshold`), so
a deleted Community role stops the sweep instead of closing every Community span.

**Leave takes every department's role and gives back the ones the member had.** Activation stores
`departmentsAtStart` and strips `allDepartmentRoles`. The restore gives back the roles for that
set, or Moderation's for leave that started before the field existed. Appeals staff also hold roles
in the appeals server (`appealsGuildId`). Leave strips the ranks they hold there
(`appealsServerRankRoles`), keeps them in `removedAppealsRoles`, and gives them back with
`appealsServerStaffRole` at the end. While they are away it gives them `appealsServerOnLeaveRole`, a
role with no permissions placed above the appeals bot's, because that bot kicks anybody with no
appeal open and a staffer stripped of their roles looks like one. It goes on before the strip and
comes off after the restore, so nobody is left with neither for a moment. If the bot cannot find the
member there, the leave still goes ahead and the card says what to do by hand (`appealsServerNote`). At boot, `reconcileLeaveRoles`
strips again any role somebody was handed back by hand during leave. Retiring from Appeals never
touches the appeals server's roles; the owner decided that.

**The bot counts tickets and appeals by channel, and reads no message.** `departmentParticipation`
holds one row per member, week and channel. A Community ticket is a channel under
`ticketCategoryId` whose name starts with one of `communityTicketPrefixes`. An appeal is any channel
under one of `appealsCategoryIds` in the appeals server. `participationDepartment`
(`domain/participation.ts`) decides which, once, from the channel's name when the message arrives.
A ticket renamed on close credits nobody after the rename, and the bot never takes credit back.
`creditable` only credits members of that department, so a moderator answering a Community ticket
gets nothing. A message in the appeals server feeds this count and nothing else: no minutes, no
demand, no shift reminder. The bot needs no message content for any of it. The count is for
Executives choosing Staff of the Week, and no rule reads it: not the draw, not eligibility, not a
warning. With any of its keys empty, a count is **off**, and every card says "Not counted." instead
of drawing everybody at zero. The weekly close deletes rows older than twelve weeks.

**Anybody can be Staff of the Week; only moderators are drawn.** `drawPool` takes the set of
moderators as an argument instead of trusting that only they can reach `weeklyTargetMinutes`, so
Community and Appeals members win only when an Executive picks them. The reminder lists the top
three of each department under its emoji (`DEPARTMENT_EMOJI`, `render/emoji.ts`), by minutes for
Moderation and by tickets or appeals for the others. It lists only people who can be picked, so a department whose
only counted members are barred says "Nobody is eligible." rather than "Nobody has anything counted
yet.", which once sent an Executive hunting for a ticket the bot had counted. `/sotw view` lists everybody who can be picked
under each department, nothing-counted last, tagged with their other departments. The `/sotw set`
confirmation shows what a pick took part in instead of minutes (`lastWeekSummary`). A department
whose role is unset gets no heading. The holder's DM, the handoff notice and the team recap name no
department.

**The leaderboard is public unless somebody's copy is not.** `leaderboardVisibility`
(`domain/leaderboard.ts`) decides: a Lead or Executive sees hidden members flagged, and a hidden
member sees their own row, so either copy goes ephemeral. That only holds while somebody is
actually hidden; otherwise standings belong in the channel. The decision happens *before* the defer, because
ephemerality is fixed at defer time, which is why `countHiddenStaff` exists as a count rather than a
fetch. The card always states which way it went and why. Paging a card that is sitting in a channel
renders the everyone-view whoever presses it (`publicView`, and `leaderboardRowVisible` is the whole
rule): the buttons edit that public message, so a Lead pressing Next would otherwise publish every
hidden row to the channel. Forcing the reader's tier down to Staff covers the Lead and **not** the
hidden member themselves, whose row is admitted by identity rather than by rank and pinned at the
bottom whatever it ranks — so pressing Next published their own row, and their rings, into the room
they had hidden from. On a public card there is no viewer to make an exception for, so the own-row
exception, the pinned row and the "only you can see this" footnote all drop out together.

**A command mention carries the command, never its arguments.** `cmd()`
(`discord/commandMentions.ts`) builds `</name group subcommand:id>`, and the colon before the id is
the syntax — so a path carrying its own colon makes two and Discord parses neither, rendering the
literal text `</dev purge fortnight:1:1544…>` on a card somebody was meant to click. `cmd()` now
checks the shape (`isMentionablePath`: one to three segments, each a legal command name) and falls
back to bold with a logged warning, because this fails exactly the way a wrong-guild id does: silently,
as raw text. Arguments go in the sentence beside the chip.

**Nothing user-facing names a file, a repository or an environment variable.** The cards are read by
Moderators. Operator detail belongs in `log.*`, which is where it now lives.

**Severity is the one thing colour is allowed to mean instead of state.** `render/tiers.ts` holds
`TIER_STYLE`, and every surface reads its accent, mark, heading size and consequence sentence from
there — the DM, the log card, the record list and the review row's breakdown. Nothing at a call site
picks any of them, because the four had already drifted into looking identical: a colleague reading
the log said they could not see any difference between the rungs at all until they really looked,
which for a disciplinary record is a defect and not a matter of taste.

Four signals at once, deliberately. Colour climbs gold → red, but colour alone would not be enough
even if it were consistent: roughly one man in twelve cannot separate gold from red reliably, and a
notification preview shows the mark and the text before any accent. So the heading also climbs
`###` → `##` and the mark climbs ⚠️ → 🚨. The consequence sentence is the odd one out now that neither
rung expires: it reads identically at both rungs ("this never stops counting"), which is correct —
it states a fact true of every conduct warning, not the thing that separates Caution from Misconduct.
It is still stated in bold on every surface rather than left as a footnote, because a reader should
not have to infer permanence from the absence of a day count.

**Two exceptions, both load-bearing.** A **withdrawn** warning goes grey whatever its rung: grey
means finished everywhere else in this bot, it counts against nobody, and one left blood red would
misrepresent the record to anybody scrolling. It also drops the consequence line entirely, because
"this never stops counting" sitting above "it counts against them nowhere" is a card arguing with
itself. And an **activity** warning stays out of the ladder's colours: it is issued off a figure the
bot computed, and dressing it in a rung would say something about it that nobody decided. It has
its own style instead, `ACTIVITY_STYLE` beside `TIER_STYLE`: slate (`COLOUR.activityWarning`) and
📉, on the DM, the log card, the record list, the review row and the "Warned" result. It used to be
red with ⚠️ — Misconduct's colour and Caution's mark — so on the log an activity warning looked like
one rung or the other. `test/tierPresentation.test.ts` fails if 📉 is used for anything else. A
member's record takes the colour and mark of the worst warning still counting (`recordStyle`).

In a list the top rung steps down to `###` and the other to no heading at all — five entries at `#`
is a wall, not an escalation.

**No blank line above a heading.** Discord already spaces a heading from what is above it, so
`"\n\n### Dates"` doubles the gap and a card opens into holes between its sections. `text()`
(`render/cards.ts`) drops blank lines before any `#`/`##`/`###` line through `tightenHeadings`, so
every card gets it whatever its strings end in. Subtext (`-#`) and plain paragraphs keep theirs.

**Somebody's own words are quoted on every line.** Discord ends a blockquote at the first line
without `> `, so a reason typed in paragraphs had its first line quoted and the rest read as the
card's own words. Every reason and note goes through `quote()` (`render/cards.ts`), never a bare
`> ${reason}`. A one-line `**Why:** ${reason}` had the same fault in another form, a second
paragraph running on into the next sentence, so the label sits on its own line with the reason
quoted beneath it.

**Emoji come from the colour, not from the call site.** `render/emoji.ts` maps each `COLOUR` value
to one mark and `noticeCard` prefixes the title with it, so the forty-odd cards that already declare
their state by accent get the matching emoji for free and the two cannot drift. Two pairs of roles
share a value (green is `approved` and `onShift`, amber `pending` and `away`); the commoner meaning
wins the default and the shift cards pass `emoji:` themselves. One mark, leading the title, never in
body copy: these cards are read by Moderators deciding something.

**Amber means a fortnight review is waiting on somebody, and nothing else.** It used to mean
waiting, "are you sure?", "something went wrong" and "for your information" all at once, so every
card read alike. A card now takes the colour of what it is about, and its title says what the click
does: a leave confirmation is green 👋 for bringing somebody back and pink 📆 for cancelling;
configuration notices and the `/config` confirmation for a key that reaches backwards are blurple
(`admin`) led by ❗; a warning result is the rung's colour, or slate for activity. Red stays for
the irreversible (purge, scrub) and the broken. Status lights (`/dev status`, setup status) keep
amber as "partly there", which is a different kind of card. The member's own "below the
requirement" DM stays amber because it is part of the review.

**⚠️ is the Caution rung's mark and nothing else.** Every inline alert — an undelivered DM, leave
that changed a warned fortnight, a setting worth a second look, a leave that exempts nothing — uses
❗ (`EMOJI.warning`), because those lines sit on Caution cards and read there as a second warning.
A test in `test/tierPresentation.test.ts` fails if ⚠️ appears in any source file but `render/tiers.ts`,
comments included.

**A card's claim and its own caveat live in one function.** `leaderboardVisibility` returns the whole
footnote. It used to return "Nobody is hidden from the leaderboard" without checking, while
`commands/leaderboard.ts` appended a count of the members it had just left out, so the card denied
and reported the same fact in consecutive sentences. Callers use `.note` as it comes.

**`/config view` goes out in as many messages as it needs.** Discord refuses a whole Components V2
message past 4000 displayed characters (`MAX_DISPLAYED_TEXT`), and every key with its description
passed that at the defaults once Staff of the Week and `reviewExecutives` landed together, so the
command failed outright. `packContainers` (`render/cards.ts`) fills each message in reading order
without splitting a container; the rest go out as ephemeral follow-ups, because a follow-up is not
ephemeral just because the deferred reply was. `test/configView.test.ts` measures the card at the
defaults and fully set.

**Config transfer.** `/config view` carries **Export as JSON** and **Import JSON**.
`config/configTransfer.ts` holds both, as pure functions over a config object. Import applies only
the keys the paste names, which makes a partial paste a feature (copy policy between deployments
without the ids) and works around the modal's 4000 character ceiling. Every value goes through
`parseConfigValue`, the same validator `/config set` uses, so no rule is written twice. An import is
all or nothing: one bad key fails the batch and the report names every problem at once. A paste is
staged in memory with a 10 minute TTL, shown as a before and after list, and applied only by the
person who pasted it. The `config` button namespace and the import modal are the one exception to
the staff-server-only surface rule, because they follow their command into the community server
recovery hatch. They also carry **both** of the command's gates — Executive *and* `seededOnly`, via
`seededGatePermits` — rather than the tier alone: `resolveTier` promotes a seeded admin to Executive,
so an Executive who could change the configuration could name themselves in it, and a rule that holds
on the command while the buttons check less is the same defect this codebase keeps re-finding.

**One command per subject.** `/shift`, `/leave`, `/stats`, `/warnings`, `/settings`, `/coverage`,
`/admin`, `/config`, `/dev`, `/sotw`. A feature lives under the thing it is about, never under the
tier that may use it: `/warnings view` and `/warnings issue` sit together although one is for everybody and the
other is Executive only. That is what `Command.subcommands` is for — a per-subcommand `tier` and
`bypassOnboarding`, folded with the command's own by `requirementsFor` (`commands/requirements.ts`),
where the stricter tier wins. A rule can raise the bar and never lower it, because `Command.tier` is
also the staff-server permission gate and the DM filter, and Discord cannot hide one subcommand. So
`/warnings issue` is in every Moderator's picker and refused by the dispatcher.
`test/commandRequirements.test.ts` fails if a rule is keyed by a subcommand that does not exist: a
misspelt `issue` would open the warning modal to everyone. "Yours, or somebody else's if you are a
Lead" is a check inside the handler, because it turns on an option value, not on the subcommand.
Names say what a view answers, not what it draws: `/coverage server` and `/coverage staff`, not
`heatmap` and `activity`, which were both heatmaps.

**The bot pings nobody unless a send names who.** The client is built with
`allowedMentions: { parse: [], repliedUser: false }` (`NO_MENTIONS`, `discord/client.ts`), which covers
every send, reply, follow-up, edit and DM. Cards mention people everywhere — the member on a leave card,
the issuer on a warning, a name that could not be fetched — and before this each first send pinged them,
the Executive who had just issued a warning included. A send's own `allowedMentions` **replaces** the
default rather than merging with it, so exactly two may set one, each naming a single role with
`parse: []`: Executive pings (`services/pings.ts`, `staffExecutivePingRole`) and `/callmod`
(`moderationAvailabilityRole`). `test/allowedMentions.test.ts` fails if any other file sets its own, or if the
default loosens. A new kind of ping is a decision to add to that list, not a line at the call site.

**`/callmod` is the one command for the community.** Anybody in the public guild may run it, and
only there. It is a `PublicCommand` (`commands/callmod.ts`, listed in `publicCommands`), not a
`Command`, and `interactionCreate` dispatches it before any tier is resolved, so no staff rule —
tier, onboarding, `ensureStaff` — can reach it, and no staff command can leak into the community
through it. It is registered in the community guild beside the configuration hatch, ungated. It
posts a public card in the channel (wording as the community team gave it) and pings
`moderationAvailabilityRole` in subtext under the footnotes, with `allowedMentions` naming that role alone.
Two in-memory cooldowns (`CallModLimiter`, `domain/callMod.ts`): the member's own
(`callModUserCooldownMinutes`) is checked before the server's (`callModServerCooldownMinutes`),
because telling somebody who called ten minutes ago to wait five sends them back to be refused
again. A refused call starts no clock; a send that fails gives its claim back; 0 turns a clock off.
A restart forgets both, which at worst lets one extra call through. 🚨 is its mark as well as
Misconduct's: one is only drawn in the community server, the other only on staff-side warnings.

**Interaction routing.** All buttons go through `routeButton` in `src/events/interactionCreate.ts`,
which splits `customId` on `:` into `namespace:first:second`. Namespaces in use: `config`
(`export`/`import`/`apply`/`discard`/`setConfirm`/`setCancel`), `review`, `warning`
(`ack` on the member's DM), `conduct` (`withdraw` on the log card), `leave`
(`approve`/`decline`/`extApprove`/`extDecline`/`end`/`endConfirm`/`endCancel`), `leaveConfirm`,
`leaveReturn` (`go`/`keep`, the confirmation `/leave end` and the toolbar's End leave early share),
`leavePurge`, `shift` (`start`, only on reminder DMs already in inboxes), `toolbar`
(`start`/`end`/`stats`/`leaderboard`/`leaveRequest`/`leaveCancel`/`leaveEnd`, on the DM toolbar), `tz`,
`retire` (`ask`/`go`/`cancel`, from `/dev status`), `leaderboard`, `sotw` (`rest`/`next`/`cancel`, each id carrying the staged staffId) and `sotwColour`
(`code`/`clear`/`save`/`cancel`). A pressed button edits its own message in place
(`interaction.update` / `deferUpdate` + `editReply`) rather than replying beneath it.

**Time.** Two clocks. `config.accountingTimezone` defines weeks and fortnights for everyone;
a member's `timezone` is display only. All zone maths goes through `src/time/calendar.ts`, which
uses `Intl.DateTimeFormat` parts and never assumes a 24-hour day (`zonedToUtc` converges in two
passes). `activityDays` is keyed by **UTC** day (`utcDayKey`), independent of both clocks.

**One assessment, one card, in its own message.** The fortnight review posts a header plus one
message per member below the requirement, and each row card is edited in place from awaiting a
decision through to its outcome: the queue and the log are the same object at two points in its
life. Rows are never dropped once decided. `reviewRowFor` in `services/assessmentService.ts` is the
only thing that draws a row, so colour, buttons and record cannot disagree. The old design batched
every row into one message, which meant a decision could only be shown by disabling buttons across
the whole message — deciding one member took everybody else's buttons with them and the queue could
not be finished. `domain/review.ts` holds the rules as pure functions (`rowButtons`,
`decisionPermitted`, `activeWarningCount`, `queueHeadline`, `reminderDue`), and `fortnightReviews`
keyed by index remembers where the header is.

**Executives are assessed but not reviewed.** Their rank outranks the requirement in practice, so
every Executive row was dismissed — a ping, a reminder and a modal per fortnight for a foregone
decision. `assessFortnight` is handed the Discord ids holding an Executive role in the public guild
(`currentExecutives`, roles only, a failed fetch reads as not one) and stores `excludedAsExecutive`.
The first real run fixes it (`executiveFlagToWrite`): a rehearsal's answer is replaced, because a
mid-fortnight rehearsal checks roles before the close, and a real row is never rewritten, so a
promotion, demotion or config change never moves a past fortnight's queue.
`belowThresholdFor` drops those rows, which takes them out of the header, rows, bulk paths, pings,
reminder and repost at once; `inReviewQueue` (`domain/review.ts`) is the same rule, used by leave
reassessment. The header's spread chart leaves them off too, or it would show more people below
the line than the header counts, and the header says how many were left out
(`executivesNotReviewedLine`), as a count and never a name. Their own DM, when below, says they are
not reviewed instead of sending them to the Executives. That is the whole reach: their figures,
rings and stats are untouched. `/admin assess` and `/dev rehearse` name them inside their "below"
count (`assessmentSummaryLine`), or the reply reads 4 where the header reads 2. `reviewExecutives` (default off) puts them back for fortnights assessed afterwards.

**A review can be moved without being re-run.** `/admin assess repost: true` (`repostReviewQueue`)
deletes the header and every row card and posts them again from the records, so a queue can sit
below something posted after it. Nothing is recomputed and nobody is DMed or pinged: pings replying
to the old cards are deleted with them (`resolvePingsReplyingTo`, matched on what each reply points
at, because a row can carry a `warning:` ping as well as its `row:` one) and not reposted. Without
`repost`, an announced fortnight refreshes its figures and leaves the channel alone.

**A warning says whether it arrived.** `tryDm` returns a boolean and every caller now reads it: `WarningDoc.deliveredAt`/`deliveryFailedAt` record what happened and
`deliveryState` (`domain/review.ts`) turns them into the log card's line. Only the log card says this: the review row is finished once decided, so it carries no delivery or acknowledgement status. "Not yet acknowledged" used to
be drawn both for somebody who read it and never pressed the button and for somebody whose DMs are
closed — the same silence, opposite facts to an Executive deciding whether a warning has been
ignored. A warning written before these existed has neither timestamp and reads as **unknown**,
never as delivered: asserting a delivery the bot did not observe is the bug this replaced.

**There is no appeal mechanic, deliberately.** A member who disagrees with a warning takes it up
with the Executive team directly, off the bot; both warning DMs say so in place of a button. This was
built once and removed before it ever ran in production — an appeal filed through the bot created a
second decision queue with no owner, no reminder and no deadline of its own, sitting on the review
row of an assessment that was otherwise finished. Handling it as a conversation costs the audit trail
of the appeal itself and keeps the one the bot is actually good at: what was decided, by whom, why,
and — if it is taken back — the withdrawal and its reason. Nothing user-facing mentions appealing, and
`WarningDoc` carries no field for one. If it ever comes back, it wants its own queue and its own
clock rather than a flag on a review row.

**A warning DM asks for its button to be pressed.** Members were leaving it unpressed, so both kinds share
`ACKNOWLEDGE_ASK` and `acknowledgeRow` (`render/cards.ts`): a bold line asking, subtext saying it does not mean they
agree, and a blurple button with ✅. It says nothing about Executives seeing who pressed it, which read as watching
over somebody's shoulder. Warnings already in an inbox keep their old wording.

**Warnings come in two kinds, and every one of them is logged.** `WarningDoc.kind` is `activity` or
`conduct` and reads as `activity` when absent, which is what every warning written before this was.
`assessmentId` is **nullable** — a conduct warning belongs to no fortnight — and making it so turned
six sites that silently assumed otherwise into type errors, including the purge path, which would
have thrown the first time a conduct warning existed. That was the point of changing the shape rather
than inventing a placeholder assessment.

**Both kinds are written the same way.** `issueWarning` (`domain/assessments.ts`) writes the same
complete document `issueConductWarning` does — every field present and explicit, `kind: "activity"`
included — so an activity warning is a record in its own right rather than one the readers
reconstruct from absences. It lands in `warningChannelId` through the same `upsertWarningCard`,
carries the same **Withdraw** button, and counts the same one against the member. Absent `kind` still
reads as `activity`, which is what protects everything written before the field existed, but nothing
new relies on that fallback. The two differ only where they genuinely differ: an activity warning
carries the `assessmentId` of the fortnight that issued it, and carries **no `tier`**, because the
rungs grade conduct somebody judged and this is a figure the bot computed — which is the same reason
an activity warning stays out of the ladder's colours on every card.

Two rungs (`ConductTier`), differing by the gravity of the conduct and never by how formal they are:
everything issued through this bot is a formal written warning, and informal correction happens in a
DM and never reaches the record. **Caution** and **Misconduct**, both New Zealand employment terms.
There used to be a third, Serious Misconduct, and a rung decided how long a warning counted for —
90/180/never days. Making the ladder permanent left Serious Misconduct implying a termination-level
judgement no Executive actually made, so the rung is retired rather than carried forward permanent:
gravity above Misconduct is a decision an Executive makes off the bot, not a category it offers.
**No conduct warning expires, whatever its rung** — `lifetimeDaysFor` (`domain/review.ts`) always
answers zero for `kind: "conduct"`, which every other rule already reads as permanent. Activity
warnings are unaffected and still expire on `warningExpiryDays`. **Severity is not weight**: every
warning counts as one whatever its rung, and nothing sums them into an action — the rung is now purely
what it tells an Executive reading the record, never a clock.
`lifetimeDaysFor`/`warningIsSpent`/`countsNow`/`warningTally` (`domain/review.ts`) are the whole rule.

**Nothing in this bot deletes a person's warning.** (A bot's record goes whole, below.) Reopening a review row and the **Withdraw** button on a
log card both mark `withdrawnAt`/`withdrawnBy`/`withdrawalReason` and leave the record in place
carrying both reasons. A withdrawn warning counts nowhere, whatever its clock says.
Reopen used to delete, leaving the audit log as the only trace; `DELETION.md` is corrected. A row
warned, reopened and warned again therefore carries two documents, and only the
one that still stands counts.

**`/warnings issue user:`** opens a modal carrying the rung and the reason. Executives issue; staff and
Leads receive. **An Executive cannot be warned through this bot at all** — a warning here is one
person's decision with no second signature, and it would land on a peer's permanent record.
`conductWarningPermitted` (`domain/conduct.ts`) is pure and orders its refusals so the caller is told
the fact they can act on first, and every rule is re-derived on submission rather than carried from
the command.

**One card per warning**, in `warningChannelId`, drawn only by `warningLogCard` so colour, buttons
and record cannot disagree — `leaveCardFor`'s rule. Edited in place through issued, delivered,
acknowledged and withdrawn; **Withdraw** is its one button, and a withdrawn card has none.
Both kinds go in it: the review row is a decision queue, organised by fortnight and purgeable, and
the log is the durable record. Unset means warnings still issue and only the card is missing, as
`recapChannelId` behaves. The acknowledgement button takes **either** id — a warning id from a
conduct DM, an assessment id from every activity DM already in an inbox — both scoped to the caller.

**Every review outcome asks why.** Warn, excuse, dismiss, reopen and each bulk action open a modal
and require a reason; `showModal` cannot follow a defer, so the button only checks and opens, and
every write happens in `events/reviewModals.ts`. Dismiss tells the member nothing, and neither does reopening a
dismissal: announcing that one would raise the very issue the silence exists to avoid. **Reopen is
one of the two paths that withdraw a warning**, the **Withdraw** button on its log card being the
other, so a withdrawal is always a reviewed decision with a reason and an audit row behind it. Warnings count and expire (`warningExpiryDays`) but the bot never escalates on its own,
the same way it never issues one. An Executive may excuse or dismiss their own row but never warn
themselves, and a departed member can be cleared but not warned.

**A rehearsal writes, and only Executives hear about it.** `assessmentDryRun` flags the records it
creates with `rehearsal: true`. **A real run promotes; a rehearsal never demotes** (`rehearsalUpdate`
in `domain/assessments.ts`): the flag was in `$setOnInsert` alone, which handed realness to whichever
run created the document — and `/dev rehearse` is always a rehearsal, so reading a fortnight's card
before it closed branded every row of it for ever. The real run afterwards refreshed the figures,
claimed the announcement and DMed the roster over documents that still said they were not real, so
every warning it issued counted against nobody, reached nobody but Executives, and the fortnight was
filtered out of the member's own history. Nothing said so. `rehearsalUpdate` hands back both
halves of that upsert, because MongoDB refuses an update naming one path in `$set` and `$setOnInsert`
at once: the real run carried the flag in both, so every real assessment threw on its first row and
the first fortnight went unannounced, while rehearsals named it once and worked. **Every read that feeds a real decision
filters rehearsals out** —
`assessmentHistory` and `warningsFor` do it in the query, which is where it belongs: one missed
filter puts a rehearsal warning on somebody's real record. A rehearsal exercises the real write
path, because one that skips the writes tests nothing; notifications go only to members holding the
Executive role, and the card says when somebody was skipped.

**Leave exempts weeks, and a fortnight asks for one weekly target per week that counts.**
`domain/leaveDays.ts` is the whole rule, as pure functions. Leave is measured per accounting week, on
its own: the hours of leave inside the week, divided by 24 and rounded to the nearest whole number.
A week holding at least `minimumLeaveDays` (default 3) of those is **exempt**: its rings go grey and
it drops out of its fortnight. The fortnight then requires `weeklyTargetMinutes` for each week that
still counts: two, pooled, so a slow week can be made up in the next; one when a week is exempt,
with minutes from both weeks counting towards it; none when both are exempt, which is the only
waiver. There is no separate "seven days" rule and no proportional scaling. `fortnightRequiredMinutes`
is gone. `minimumLeaveDays` is also the shortest leave anybody may book, refused on the modal with
the figures before anything is staged, so a leave that meets the minimum can always exempt a week if
it sits inside one. Split across a week boundary it may exempt neither, and the confirmation card
says so before the member commits (`describeLeaveEffect`). It prints one bold heading per fortnight
with what it now asks for, and both of its weeks beneath as bullets — 📅 exempt, 💼 still
counts, the state repeated in words — then the minimum as a footnote. It used to list every week and
then every fortnight, which left the reader to pair them and read as a wall on a long leave. The
lines carry their own markdown, so the cards print them at full size rather than as `-#` subtext.

**Two words, never swapped.** Staff roles are **removed** when leave starts and **given back** when it
ends, by the dates alone. A week is **exempt** when enough leave falls in it, which changes only
what the fortnight asks for. Every leave message used to say "set aside" for both, which read as if
a week with too little leave kept somebody's roles from them. `render/leaveTerms.ts` holds the
paragraph the approval and start DMs share. There is no "streak" in user-facing copy: it is
"weeks in a row meeting the target", as the stats card already said. `test/leaveDays.test.ts` holds the ten
confirmation-card scenarios the rules were agreed against.

An assessment snapshots `weeklyTargetMinutes` and `minimumLeaveDays` on first write
(`$setOnInsert`) and is always recomputed against those, so changing a target never rewrites a past
verdict. What leave decides (each week's leave days, exemption, `requiredMinutes`, `status`,
`heldForLeave`) is `$set` on every run, because leave is meant to move it.

**Every leave record has an end date, and ending early moves it.** `LeaveDoc.endDate` is required;
the open-ended paths are gone. `markLeaveEnded` sets `endDate` to the moment the leave actually
ended (`actualEnd`, clamped to never precede the start, so a cancelled leave covers nothing) and
keeps the booked date in `plannedEndDate`. Exemption follows the leave somebody took. Booking two
weeks and coming back on day two used to exempt the whole fortnight.

**A leave change reassesses the closed fortnights it touches** (`services/leaveReassess.ts`):
approving, declining, deciding an extension, ending early and purging all call
`reassessAfterLeaveChange`, which rebuilds the touched weeks' rollups and recomputes every closed,
real assessment in the span against its own snapshot. Nobody is DMed; the fortnight was announced
once. The review channel is kept truthful instead: a row that newly falls below is posted and
pinged; an undecided row leave takes off the queue is redrawn with no buttons; a decided one keeps
Reopen and says leave has since moved it. A live warning on a fortnight leave took off the queue gets
`coveredByLeaveAt`, a line on its log card and a ping. **It is never withdrawn automatically**:
that is an Executive's judgement, and the flag clears itself if a later change puts the row back below.

**Pending leave holds a row; it never changes a verdict.** `assessmentVerdict`
(`domain/assessments.ts`) judges with counting leave only, then again with pending requests and
pending extensions added. A row that is below, and would not be if the pending leave were approved,
is `heldForLeave`: no Warn button (`rowButtons`, `decisionPermitted`), left out of both bulk paths,
counted apart in the header (`queueCounts().held`), and pinged. Deciding the leave reassesses and
releases it.

**Pings are replies, and they tidy themselves.** Discord never pings on an edit, and every card here
is edited in place, so `services/pings.ts` replies to the card with the `staffExecutivePingRole`
(a required key, a role in the staff server) and deletes the reply once the card no longer needs
anyone. One outstanding ping per subject, keyed in the `pings` collection (`leave:`, `extension:`,
`row:`, `warning:`, `review:`, `restore:`), and a newer ping replaces the older. That is how the
review reminder replaces the "ready for review" ping on the header rather than stacking under it.
They fire for: a new leave request, an extension request, a held row, a row that newly needs a
decision, a new review, the review reminder, a warning DM that failed, a warning leave has since
covered, and roles not restored after leave. Without the role set a ping still posts, unmentioned,
because a reminder nobody is pinged for beats no reminder.

**One leave record, one card.** A request's card in the leave channel is edited in place through
its whole life, from pending through approved or declined, active, back and purged. It is never
replaced, and never followed by a second message. `logChannelId`/`logMessageId` on the record are what make that possible, and
`leaveCardFor` in `services/leaveService.ts` is the only thing that draws it, so colour, buttons and
status cannot disagree. **Every state draws the same sections in the same order**: a `##` title that
says the state in words ("Leave requested", "On leave", "Leave ended early", "Request withdrawn"),
then `### Dates` (booked and taken on separate lines once it ended early), `### Reason`, and
`### History`, one line per event with who and when and its reason quoted beneath. `leaveCardFor`
builds the history from the record; `leaveRequestCard` only draws it. It used to put the state in
subtext, the decision and the outcome in two unconnected lines, print an early end as 09:00 to
09:00, and count down to the end of a declined request. Colour is the state: pink (`COLOUR.leave`, 📆) waiting on a human, green
approved, red declined, blue running, grey finished. Leave has its own waiting colour because amber
and ⏳ belong to the fortnight review; the member's request and confirmation cards use it too. Buttons are the actions that state actually has, which is why a
declined record offers no way to end anything. An Executive can end active leave (or cancel approved
leave) from that card; it confirms first, because ending leave restores ranks, restarts assessment
and tells somebody who is not in the room that they are back. **Cancelling approved leave that has
not started is not ending it**: `cancelLeave` moves it to `cancelled` (its own status, never counting,
booked dates kept), touches no roles and DMs a "Leave cancelled" card rather than a welcome back,
carrying the reason the Executive gave (`cancellationReason`, also on the card and the audit row).
**Both Executive actions ask why**, through one `leaveEnd` modal whose id carries `cancel` or
`return`: cancelling withdraws something the member was told they had, and bringing somebody back
early can move their requirement after the fact. The early-end reason is `endedEarlyReason`, on the
welcome back, the card and the audit row. The mode in the id is what lets a cancellation whose leave
started while the form was open end it instead and say so. **A member can cancel their own leave**
with `/leave cancel`, while it waits on a decision or after approval but before it starts: the
`leaveWithdraw` modal is the confirmation, the reason is optional and goes on the card, and nobody is
DMed. Withdrawing a waiting request also clears its "new request" ping, and reassesses, because
pending leave can be holding a review row. The welcome back it replaces used to quote an away period running backwards and restore a role never taken. It is
conditional on `status: "approved"`, and `markLeaveActive` on the same, so the sweep and the button
cannot both win: activation that loses puts the roles back, and a cancel that loses ends the leave. `endLeave` takes a `LeaveEndReason`
and returns the card it sent, so `/leave end` shows the member exactly what it DMed them. **Ending your own leave confirms first**: `startLeaveEnd` (`commands/leave.ts`) answers with `leaveReturnConfirmCard` (`leaveReturn:go`/`keep`), because it restores roles and restarts assessment, and the slash command and the toolbar's button share that one opener so the two cannot differ.
**An extension is a pending amendment on the same card**, never an instant write: `/leave extend`
stores `pendingExtension`, the leave keeps running on its current end, and the card gains the
request, what it would change, and **Approve extension** / **Decline extension** — drawn as a second
container in `COLOUR.leave` beneath the card, because a container has one accent and inside the card
the request wore the green or blue of the leave it amends. The member is
DMed either way. One extension waits at a time. **Every extension is kept** in `LeaveDoc.extensions`
once something becomes of it — approved, declined, or `lapsed` when the leave closed while it still
waited — with its request, reason, both dates, decider and time; the member's own leave reason is
never rewritten (approval used to append "Extended to 2026-11-29: …" to it, and a decline left no
trace). `render/leaveHistory.ts` turns the record into the card's History, pure and tested: every
action on a leave has a line there, and an action without one is an action nobody in the channel
can see. A pending request's card shows what approving it
would change, from the same `describeLeaveChange` the member's confirmation card uses.

**Leave input is parsed, not read.** `src/time/naturalDate.ts` turns a phrase into constraints
(`{weekday?, day?, month?, year?, hour, minute}`); `src/time/input.ts` resolves them by walking
forward from the member's own today. ISO forms bypass the search and are taken literally.
Because the parser interprets, a modal submission is **staged in memory** (`events/leaveConfirm.ts`,
15-minute TTL) and shown back for confirmation; nothing is written until the member agrees.

**Rollups are derived, never authoritative.** `weeklyStats` and `fortnightAssessments` are
recomputed from `activityDays`/`shifts`/`leave` by `/admin recompute`. Consequence: deleting raw
data changes historical verdicts. A purged leave record removes the exemption it provided, so the
purge confirmation names every verdict it would move (`verdictsChangedByPurging`,
`domain/leavePurge.ts`) and the purge reassesses those fortnights straight after the delete.

**Deletion.** `purgeLeaveRecord` is the only delete in the codebase, reachable only from the
**Purge this record** button on a decided leave card. It writes the audit row *before* deleting and
aborts if that write fails. `DELETION.md` is the procedure for everything else and must stay true.
Note `audit()` in `domain/audit.ts` deliberately swallows its own failures; the purge path
therefore writes to `collections.auditLog()` directly so a failure can abort.

**The one other delete: a bot's staff record.** A bot is never staff — `tierOf` answers `none` for
one whatever roles it holds — but a bot given the Moderation role for a while once picked up a
record, and since nothing retired records then it stayed on every leaderboard at 0 minutes long after
the role went. `removeBotStaffRecords` (`services/botRecordCleanup.ts`) runs at boot, before
`reconcileOnBoot`, and removes any record whose account Discord says is a bot, with everything
stored against it in `DELETION.md`'s full purge order. The audit log is kept; the audit row goes
first, with the record embedded, and a failure leaves that record alone. An account that cannot be
looked up is **kept** (`botRecordAction`, `domain/botRecords.ts`): not knowing is not knowing it is
a bot. `/warnings issue` and its form decide every rule before `ensureStaff`, on Discord ids, so a
refused subject — a bot, or anybody not on the team — no longer comes away with a staff record.

**Being on the team is holding a tier, and `active` follows it.** `domain/retirement.ts` holds the rules
as pure functions; `services/retirementService.ts` applies them from member events
(`events/retirementMembers.ts`) and from a sweep at boot and at week close. Somebody who leaves the public
guild or drops to tier `none` is retired at once: `active: false`, `retiredAt`, `retiredCause`, an open shift
ended with its minutes, pending and unstarted leave closed, no DM, an audit row and nothing else. Every
`listActiveStaff` reader then follows without knowing. Cards say "no longer on the team". Getting a tier back
returns them automatically, with `joinedTeamAt` untouched and the gap in `retiredPeriods`, which `/coverage
member` skips as it skips leave. Seeded admins are never retired.

Three things must not read as somebody quitting. **A failed lookup**: only Discord's own Unknown Member
counts, so `readMember` separates it from every other error, which `fetchMember` cannot. **Leave**: activation
takes the roles before it marks the record, so the update arrives while the record says `approved`, which is
why `isOnLeaveNow` counts approved leave whose start has arrived. Leaving the server while on leave does retire
them, and ends the leave. **A bad configuration**: `tierOf` answers `none` for everybody when a role is unset or
deleted, so `staffRolesProblem` stops the sweep and the live path, and a sweep that would retire more than a
quarter of the roster stops too, deciding before it writes anything. Either shows red on `/dev status`. Over
the threshold it lists the names with **Retire them**, because a first cleanup can honestly cross it; that
button re-reads the roster on every press and never overrides bad roles.

**Leave closes five minutes after retirement, not at it** (`closeLeaveOfRetired`, on the `leave-transitions`
tick, going by `retiredAt`). Cancelled leave cannot be brought back, and moving somebody between roles in two
steps retires them for a moment. Their shift ends and they leave every view at once; the leave waits. Meanwhile
`activateLeave` refuses a retired record, and `resolveTierAllowingLeave` does not let waiting leave re-grant them Staff tier.

Rollups cover every record (`rebuildWeekFor`), because a closed week keeps somebody who worked it:
`appearsInClosedWeek` lists a retired person only with minutes, and current staff always. A retired member
writes no empty rollups. The team recap adds their minutes and leaves them out of the head count, the ring
figure and the top streak. A later re-run of an assessment takes whoever is on the team at that moment, which is
how an Executive repairs an accidental removal across a close.

**A short first week is carried onto the second week's ring, and only onto the ring.** The fortnight
pools both weeks, but a ring showed one week's target, so somebody short in week one had nothing in
week two saying what they still needed. `domain/carryOver.ts` holds the rule (`carriedShortfall`,
`weekTargetFor`, pure and tested): in the second week of an assessable fortnight, the ring measures
`weeklyTargetMinutes` plus what the first week was short. A surplus never carries, deliberately,
though the review would count it; leave exempting either week carries nothing; somebody who joined
after last week began carries nothing. It reaches every ring a member reads about themselves —
`/stats`, the shift cards, the ring-closed DM (which now fires at the carried target) and the
weekly recap DM — and the leaderboard's **week** view, row by row, where it moves a percentage and
never a rank. The card says where the extra came from ("120 for this week, plus **40** left over from
last week"). It is a picture, not a rule: the stored `ringState`, weeks in a row, the review, the
team recap and the leaderboard log all stay on the plain target, and a week under it is still a
missed week. `ringsCacheKey` includes the carry, or the image would lag the target.

**Ring faces.** A member picks one of four curated faces (`render/faces.ts`), stored as
`StaffDoc.ringFace`. A face sets **only the two soft rings**, shift time and active days, because
`rings.ts` says those carry no compliance meaning. The outer ring is red/amber/green/grey and is
never customisable: a member who could recolour it could hide the answer from themselves. Leave
overrides the face entirely, since grey is what "away" means. Two rules the tests enforce: **no face
may use a hue in the reserved bands** (0–60 red/amber, 90–165 green), or "on target" and "that is
just their shift ring" become the same glance; and a face's two hues must sit at least 35° apart.
Faces are curated, never free hex. The track renders at 0.19 alpha on near-black, and most
arbitrary colours read there as a fault. `light` and `overlay` are derived from one core hex by `lighten`,
which reproduces the original hand-picked values to within a couple of values per channel.
**`ringsCacheKey` includes the face**; without it, changing your face changes nothing you can see
until your minute count happens to move.

**Onboarding is two gates,** both in `interactionCreate.ts`: timezone (functional) then ring face
(not). `/settings timezone` bypasses both, through `bypassOnboarding` on its subcommand rule. The timezone confirm button leads straight into the face
picker rather than saying "saved", so it reads as two choices instead of two refusals. Adding
`ringFace` means every existing member is asked once on their next command.

**The recap is two things.** Each member gets their own ring card by DM, held until **their own
local 09:00** on the week's first day, which is why the job ticks hourly rather than weekly;
`deliverDueRecaps` claims a receipt per member per week. Separately, `services/teamRecapService.ts`
posts **the team's week** to `recapChannelId` when the week closes: who closed their ring, the
total against last week's, and **the team's own rings**, drawn by `renderRingCard` with each
member's targets multiplied by the head count expected to work. Deliberately not a mark per member:
a chart with one bar per person is a ranking whether or not it carries names, and in a room of
fifteen the short bar on the right is somebody everyone can identify. The recap channel is read by
the whole team; the fortnight review keeps its per-member chart because that card is a decision
queue that already names the people on it. For the same reason the card quotes the team's combined
target rather than a median or an average, which invite the reader to work out who sits under them. `recapChannelId` was configurable from the
beginning and nothing read it, so `/config view` offered a channel picker for a posting that did not
exist. Members on leave for the whole week are counted separately and excluded from every average,
or a week nobody was expected to work drags the team's figures down. The team recap claims its own
receipt (`claimTeamRecap`) for the same reason the fortnight announcement does, and a **cold start
spends the receipt without posting**, so a fresh deployment does not fill the channel with weeks
that closed before it existed. **A receipt is claimed only once there is something to send**: both
recap paths used to claim first and discover afterwards that the closed week had no rollup, which
spent the week's one recap on a posting that never happened, so the recompute that filled the rollup
in an hour later found the receipt already gone. The team card is built before its receipt, and a
member's rollup is checked before theirs. A send that then fails is logged loudly rather than
retried, because retrying is how a week gets posted twice. `/admin recap` rehearses either: `team: true` for the channel
posting, otherwise one member's DM. Neither claims a receipt, so the real ones still go out.

**The leaderboard log is the closed week, frozen.** `services/leaderboardLogService.ts` posts
each closed week's standings to `leaderboardLogChannelId` once, beside the team recap and on the
same rules: read from that week's rollups rather than counted live, built before its receipt
(`claimLeaderboardLog`), spent without posting on a cold start, a failed send logged rather than
retried. **It is an Executive record, so it lists everybody.** The channel is Executive-only, and
the log used to be the public view, which left hidden members out and ranked everyone beneath them
wrongly, for readers who see hidden rows everywhere else anyway. `logStandings`
(`domain/leaderboard.ts`) ranks everyone and flags the hidden in their real place with 🔒, and the
footnote comes from `leaderboardVisibility` (`executiveRecord: true`) like every other copy.
`/admin leaderboard-log weeks_ago:` posts a closed week again through the same builder and claims
no receipt, because the Executive asking is the deliberate act the receipt stands in for; it posts
beside the old copy, which the bot has no record of. Every row is on one card with no buttons: `leaderboardCard` splits rows into text displays of
25 to stay under the 4000 character limit, and a single page draws no paging row. A name that
cannot be fetched falls back to a mention, which the client default keeps from pinging.

**The log carries Community and Appeals beside the minutes, as one record in three cards.** Once either
is counted, `leaderboardLogMessage` (`render/leaderboardLog.ts`) draws the title and week once, as text
above the cards rather than inside Moderation's, then a card per department in one shape: emoji and
name, a summary line ("12 tracked, 2833 minutes between them", "4 tracked, 5 tickets between them"), a
divider, the rows, one footnote. Each card wears its department's colour from its shield emoji
(`DEPARTMENT_COLOUR`, kept out of `COLOUR` because it is no state and carries no mark), Moderation red
included. An earlier cut put a Moderation heading inside the gold minutes card with yellow and green
cards under it, and read as three unrelated posts. With neither counted the log is still the single
`leaderboardCard`. Minutes rows come from `leaderboardRowLine`, the public card's own. Counts are never
a column beside the minutes: a ticket and a minute measure different things and one table would rank
them against each other. Each department lists
everybody in it now plus anybody who took part that week and has since left it, ranked by
`rankByCount` (`domain/participation.ts`), ties sharing a rank, zeros last; a week of zeros says so in
one line. The footnote states what is counted, channels somebody sent at least one message in, and
never "handled": the bot cannot tell who resolved anything. Unset role, no section; count off, "Not counted." The public leaderboard
stays Moderation's.

**A hidden row carries 🔒 (`EMOJI.hidden`) wherever it is drawn**: a Lead's copy, and the member's
own row on theirs, `(you)` included, and every hidden row of the leaderboard log's minutes. Never on
its Community and Appeals sections: hiding yourself hides your minutes, and those counts have no
public version, so a padlock there would mark a secret that does not exist. It replaced the word "(hidden)". A padlock rather than an eye,
because an eye beside a name reads as "visible". A public copy never admits a hidden row, so it
never shows one.

**Staff of the Week is one role, owned by the bot.** `staffOfWeekRole` empty turns the whole
feature off (`sotwEnabled`), which every command, job and handler checks before doing anything. The
handoff runs inside `closeWeek`, after the week's rollup and before the team recap so the recap can
name the new holder, and claims `sotw-handoff:<weekStartMs>` before it moves anything — the same
receipt pattern as the fortnight announcement and the recaps, for the same reason. The draw
(`drawPool`, `domain/staffOfWeek.ts`) is the closed week's top three who met `weeklyTargetMinutes`
and may hold it, plus everybody tied with the third, so a tie at the cut never decides who is in;
pending leave skips the draw entirely, because handing the role to somebody probably away is worse
than a week with nobody drawn. The grant finds who wears the role from the bot's own record (`possibleWearers`,
`services/sotwRole.ts`): everybody on the role in the last six weeks (`recentRoleHolderIds`), each
fetched by id, plus whoever discord.js already has cached with it. **Never a fetch of the whole
public guild.** That is a gateway request Discord rate-limits per guild, and `reconcileOnBoot` spends
it seconds earlier, so the handoff after a restart was refused and gave the role to nobody. A
cached-only scan is not enough either: the guild holds around 110,000 members and is never fully
cached, and a previous holder who had dropped out of the cache kept the role, so two members wore it
at once. A failure taking the role off somebody else never stops the holder being given it. At boot, `handoffOnBoot` asks `bootHandoff` (`domain/staffOfWeek.ts`,
pure and tested), and **nothing it answers ever draws once the week has begun**: that is what
`handoffSettled`/`HANDOFF_GRACE_MS` exist to stop. It used to key on "no `staffOfWeek` document exists
at all", which let a pick already staged for next week get drawn over by a mid-week restart. A cold
start spends the receipt and records the week empty only when no document exists. Past the grace hour
it used to do the same, which stranded an Executive's pick for a week whose handoff never ran — the
bot down across the boundary, or `closeWeek` failing partway: the document stayed `pending` for
ever, nobody held the role, `/sotw view` said "Picked: X", and `grantRestOfWeek` refused because the
week carried a `staffId`. Now a pending pick is **honoured** against the hard refusals alone, through
the same `completeHandoff` the boundary uses (grant, role, congratulation, notice); a pick refused
there leaves the week empty with the pick-failed line on the notice. A pending week without a pick
is recorded empty. A skipped week is only marked: recording it empty overwrote the Executive's skip,
and `/sotw view` then said nobody qualified. A week somebody was already given for the rest of it is
only marked. **A receipt claimed with `handedOffAt` still null** is a handoff that stopped partway, and is
finished without claiming again: still `pending`, as above; already `picked` or `random`, only marked
and the role re-asserted, so nobody is congratulated twice. `grantRestOfWeek` refuses only while
somebody is actually holding (`isHolding`), never merely because a `staffId` is recorded. A throw out
of `handRoleTo` after the receipt is claimed is caught rather than left to abort the run: the handoff
still congratulates the holder, posts the notice and marks the week handed off, recording
`granted: false`, because the receipt is already spent and nothing will retry this week if the run
stops there.

**Staff on trial cannot hold it, by default.** `trialStaffRole` names the role, one role for every
department, and `staffOfWeekAllowTrialStaff` (default off) lets them. `barredAsTrial` (`domain/staffOfWeek.ts`) is the rule
and `onTrial` a hard refusal, so `/sotw set`, the rest-of-week grant, the draw, the leaders list and a pick at the handoff
all refuse alike. A pick refused at the handoff leaves the week empty, as any hard refusal does. Roles the leave
took count as worn, or a trial member could qualify by going on leave. Unset bars nobody, and `configWarnings`
says so. A holder given the role mid-week keeps it: nothing watches for that.

**Credited versus removed holders.** A week's document keeps `holders` (everybody ever granted it
that week) and `removedHolders` (anybody taken off early) rather than overwriting one with the
other, so the history says what happened rather than just what stands now. `creditedHolders`
(`domain/staffOfWeek.ts`) is the only reader of the two lists — every other rule, from the two-week
bar on holding it again to `/sotw view`'s tally, asks it rather than `holders` directly. A removed
holder is neither barred by having held it (they were taken off, not credited) nor counted as having
held it (they were on the record, briefly) — `/sotw remove` is a correction, not a week that counts
against anybody.

**A stale card cannot act on a newer pick.** The `/sotw set` week-choice buttons carry the staged
member's staffId in their own customId (`sotw:rest:<id>`, `sotw:next:<id>`), checked against what is
actually staged with the non-consuming `peekSet` rather than `takeSet`: a second `/sotw set` while an
earlier card is still open replaces the staging, and the id on the button is what tells the older
card to refuse rather than silently act on — or consume — the pick a fresher card is waiting on.
Every `/sotw` button and the remove modal re-checks `sotwEnabled` at the moment it is pressed or
submitted, not only when the command that opened it ran, because a card can sit open across a
`/config set` that turns the feature off in between — the same "buttons check less than the command"
defect this codebase keeps re-finding elsewhere. `takeRoleFrom` (`services/sotwRole.ts`) returns
whether the role actually came off, and `/sotw remove` says when it did not, rather than assuming
Discord agreed.

**The colour is a preference, not a role setting.** `StaffDoc.sotwColour` is what a member chose on
their own colour picker, saved whether or not they currently hold the role. `roleColoursFor`
(`domain/sotwColour.ts`) is the one function every role write goes through — the handoff, a
rest-of-week grant, a Save while holding, and the boot re-assert — so a server without enhanced role
colours always gets the nearest thing it can show and `downgraded` always comes from the same place.
Editing the role's colour by hand in Discord's own settings does not stick: `reassertRole` runs on
every boot and puts the holder's saved preference straight back, because the preference is the
source of truth and a colour that could be edited around it would stop meaning anything. A colour
event is appended to the week's history only once the role write it describes actually succeeds, and
it carries the colours that were actually applied (`ColourWrite.colours`, which can be a downgrade)
rather than what was asked for — the history must never claim a colour Discord never wore. With the
feature off, `/settings sotw-colour`'s Save stores the preference alone: no cooldown, no role write,
no event, because telling a holder their colour "goes on the role" would promise something nothing
is left running to apply.

**The nickname exception.** The colour preview and the picker page's link show the public-guild
nickname rather than going through `staffDisplayName`, because a colour is a thing seen in the
community server, on a role only the public guild renders — showing the staff-server name there
would preview a name nobody in that server has ever seen wearing that colour.

**The picker page and the parser.** `site/sotw-colour/index.html` is a static page, hosted wherever
its owner puts it — `staffOfWeekColourPickerUrl` just points at it — carrying its own colour logic in
an inline `<script id="sotw-core">`. `test/sotwPicker.test.ts` runs that exact script in a VM context
against `domain/sotwColour.ts`'s parser and `domain/sotwFragment.ts`'s fragment builder, so the page
and the bot cannot drift on a code format or a preview fragment without a test catching it, even
though nothing else in this repo ever executes the page. The page draws a role's unicode emoji
natively and loads no Twemoji at all. The bot's previews do load it (`twemojiUrl`,
`domain/sotwColour.ts`), and any Twemoji URL in the bot is always `@latest` from jsDelivr, never a
pinned version, so a newly drawn emoji shows up without a redeploy.

**🏆 means Staff of the Week alone**, and only ever appears in `render/emoji.ts` —
`test/staffOfWeekMark.test.ts` walks every other source file and fails if it finds one. It took the
mark the leaderboard's standings used to carry, which moved to 📈, because 🏆 beside a leaderboard row
read as "this person is winning" when it only ever meant one specific week's holder.

**Late changes are notices, never actions.** `events/sotwMembers.ts` watches the current holder
alone — leaving the public guild, or a role change that drops them out of Staff tier or promotes
them to Executive — through `lateCauseFor` and `checkHolderStanding`
(`services/sotwWatch.ts`), and posts what changed rather than taking the role off itself: an
Executive decided who holds it, so an Executive decides whether a late disqualification changes
anything. It is scoped to the holder because the handler sits on `GuildMemberUpdate` for a guild of
110,000 members, and checking anybody else's roles on every one of those events is work with no
reader.

**A review row's text is a key, not a paragraph.** The name at `###`, the result with its figures in bold, then as subtext 1️⃣ and 2️⃣ each week's minutes and what leave did to it, and 📉 the active activity warnings, conduct left out on purpose: Rosie's Caution is on `/warnings view`, not here. The history belongs to the chart beneath, and the paragraph that repeated it read as a wall. Two conditional lines lead the subtext when they apply, ⌛ **On hold** and 🚪 **Left the server**, because each says why a button is missing.

**Review charts.** `render/trend.ts` draws two, both pure string functions, in the ring card's language: its
panel, its state colours (`ringStateFor`, so a bar and a ring cannot disagree), its track and fill. `trendSvg` is the fortnight under review and up to three before it, newest first, as the ring card's legend rows, because "0 of 240" reads the same whether
somebody has always been at zero or fell off a cliff. `trendFor` builds backwards from the reviewed fortnight, so a repost of an old review never calls a newer one "this fortnight". Every row's sub-line is one pattern (`trendDetail`): minutes against what that fortnight asked for, what was under, "minimum lowered", and how an earlier row ended (`earlierOutcomeWord`). A 1px divider separates the row being decided from the rest. Exempt fortnights read "exempt", never as a zero somebody earned, and draw no rail while keeping its height.
`spreadSvg` is everybody's minutes as ring-thick columns, sorted, because
whether 120 is bad depends on what the rest of the team managed. The scale stops at twice the requirement: it
used to run to the busiest member, and two people on 3000 minutes flattened everyone below the line, the part
a review is about. Past the line a column goes lighter, as a ring does past 100%. Columns are **named**
(`chartName` strips what the image fonts cannot draw, in the image only), hidden members included and unmarked,
because the channel is an Executive record; names and figures drop out when they no longer fit, past 17 members, or 15
once anybody has a lowered minimum.
`onSpreadChart` (`domain/review.ts`) is who it draws: Executives and a fortnight asking nothing left out.

**Somebody whose leave lowered their minimum gets a line of their own.** They used to be left off because the
main line was not theirs, which left a chart titled "Everyone" counting one fewer below the line than the queue under
it, and nothing said why. Now they sit in a group after everyone else, in real minutes against their own line, with
"had leave" under the name. It is "had", not "on": the leave can be long over. Every line is labelled in a gutter at
its own end (`SPREAD_GUTTER`), never above the line, because columns run anywhere from zero to the ceiling and any label
in the plot eventually collides with one. A column's colour reads against its own minimum, so 96 of 120 is amber beside
139 of 240 in red.

**Colour carries met and below here, deliberately.** These were one blue, with below drawn as an absence so
that colour expressed no verdict the Executive had not reached. Executives found it a sea of blue that did not
say who had met what, so the verdict line is now the ring's: green, amber, red. Every figure is printed, which
is what survives greyscale and colour blindness now that height against a line is not the only encoding.

**Images.** `ringsSvg` / `ringCardSvg` / `heatmapSvg` are pure string functions, exported separately
from the `render*` wrappers so tests assert on markup without invoking resvg. Ring elements carry
semantic classes (`ring-track`, `ring-progress`, `ring-overlay`), which is what the tests count.
PNGs are LRU-cached by `ringsCacheKey`. Every `new Resvg` must pass `font: FONT_OPTIONS`
(`render/fonts.ts`), or the default rebuilds a font database per image. Only Inter and DejaVu are
installed in the runtime image (see `Dockerfile`).

Three rules the renderers exist to obey, all learned by getting them wrong. **A ring is a track and
an arc, nothing else**. Decorative strokes multiply by three rings and turn the image into a
bullseye. **No `feGaussianBlur`**: it cost 20ms of a 27ms render; use flat fills and gradients.
**Glass is a property of the panel, never of a ring**: `render/panel.ts` is the only place that
draws it, as three layers (a near-black ground, a specular sheet over the upper 46%, and a rim
brighter along the top edge than the bottom), and both `ringCardSvg` and `heatmapSvg` call it.
Panels are near-black (`SURFACE` in `theme.ts`) so they read as an inset rather than as a box
inside Discord's ~#2b2d31 container. The one exception to the flat-ring rule is the legend marker
beside each row of the ring card: a lit bead inside a halo dimmed by `trackAlpha`, which is the
legend's echo of that row's track and arc.

Every margin on an image comes from one constant per file (`PANEL_PAD`, `PAD`), and derived
positions are computed from it rather than typed in: three legend rows are spaced so the block is
exactly as tall as the rings are wide, so both are inset by the same amount on all four sides.
`test/rings.test.ts` and `test/heatmap.test.ts` assert those margins, because the failure mode here
is a card that looks a few pixels off-centre and no one can say why. Preview against *sparse* data
(0%, 8%, an all-zero heatmap), not busy data. Every failure in this area has been an empty or
near-empty state.

**Heatmaps average over what was heard.** `/coverage server` and `/coverage staff` run from the
first demand bucket (or the lookback, whichever is later) to the start of the current hour, and every
cell is divided by how many times *that cell* was observed (`observe` in `domain/observation.ts`),
never by the weeks asked for. Dividing by the lookback read eight weeks into a deployment that had
two, so every figure came out at a quarter of its size. A missing demand bucket used to mean both
"quiet" and "the bot was not listening"; `uptimeHours` separates them. The `uptime` job records each
minute the gateway is **Ready** (not merely the process running) with `$addToSet`, so it is
idempotent. An hour heard for 30+ minutes is scaled up to a full one; under 30 is no data, drawn
dashed, and left out of both sides of the ratio. Hours before uptime was first measured are assumed
heard, which is what keeps the counts collected before it usable. The card says how much data it
rests on (`sampleLabel`, `reliabilityNote` in `render/heatmap.ts`) until two weeks. Message
counting itself is still one `$inc` per message: at a few hundred an hour, batching would buy
nothing and lose the unflushed counts on every crash.

`/coverage member` is the same grid over one member's activity minutes, fed through the same
`observe`, with two differences. Hours the member was on leave are passed as `excludedHours` and
drop out of both sides of the average exactly as an unheard hour does. And its steps are fixed
minutes rather than relative to anything, so the same figure is the same colour on everybody's card.

**All three heatmaps share one ramp; the direction says which end is good.** `/coverage staff`
measures a problem, so it runs leaf through gold and amber to brick and burgundy (`GAP_RAMP`): more
load is worse. `/coverage server` and `/coverage member` measure something where more is better, so
they run the four warm colours backwards with two greens on top (`ACTIVITY_RAMP`). One colour
language across the three cards, so green is the good end wherever it appears. Both ramps climb in
OKLCH lightness so the order survives greyscale, and each ink array (`GAP_INK`, `ACTIVITY_INK`)
follows its ramp, so light figures sit on burgundy and brick and dark ones on the light steps.

**On the two activity cards, green means fine and the warm colours mean short, and nothing else.**
An Executive's rule: a typical hour is green, and yellow or orange is only ever for an hour that is
low. Leaf is typical, mint (lighter, so lightness still climbs) is busy, and gold, amber, brick and
burgundy step down from there. The steps are decided by the service, never the renderer, as the
coverage gap's are: `activityBand` reads each hour against the window's typical hour (the median of
the hours anybody spoke in, `typicalHourOf`) at `ACTIVITY_STEPS` — green from 0.8 of it, mint from
1.5 — and `memberBand` reads minutes at `MEMBER_STEPS` — green from 30, mint from 45. The server scale
used to be five even slices up to the 95th percentile, which put the median hour on amber and read
most of an ordinary day as a warning; the median also barely moves for one event hour, which the
percentile top did not. They used to take a one-hue teal ramp that said nothing about good
or bad. It went because an Executive found the blue hard to read, and the hues varying from red to
green are what make the scale readable for them — so do not bring a one-hue or blue ramp back.
A member's quietest hour reading as the bad end is the accepted price of that. Hours nobody was on for most of carry a dark inset ring rather than a white one. Every
heatmap's legend gives zero its own grey swatch, because empty cells carry no figure.
On `/coverage member`, its window starts at the first whole hour after `joinedTeamAt` when that is later than the
lookback (`memberWindowStart`): the hour somebody joined partway through is dropped, as a leave's
part hours are, rather than counted as a quiet sample.

**`/coverage staff` plots messages per moderator on shift, with two repairs.** It never divides
by fewer than one moderator (`loadOf`, `domain/observation.ts`): ninety seconds of shift used to read
as a fortieth of a moderator, so one cell scored 20.2k, took the top of a percentile scale alone and
pushed every empty evening into the blue. And time with nobody on shift is not a number
but a lift: it used to divide by one, so an empty evening scored exactly what a staffed one would.
Now the share of the hour nobody covered (`uncoveredShare`) lifts the cell up to three steps in
proportion (`gapBand`), so the quietest wholly empty hour is on the fourth step and a busier one on
the top: never drawn as fine, still in proportion to activity. It was briefly all or nothing at half
an hour, which put a cliff in the scale: thirty minutes of cover read plain, twenty-nine read red.
The ring (`RING_ABOVE`) is a label on top, for hours nobody was on for most of; the colour never
depends on it. Steps are multiples of the window's median hour (`LOAD_STEPS`), so one moderator through
a typical hour reads gold, amber starts at 1.1 typical hours, and nothing can hijack the scale. A
typical hour used to be the middle step, amber, so ordinary staffed hours read as early warnings. Each hour is judged before averaging,
because averaging coverage first reads two moderators one week and none the next as staffed. The
service decides each cell's step (`severity`) and the renderer only draws it, so the chart and the
worst-hours list cannot disagree. This replaced a "moderators short" chart for a day: its numbers were
defensible and nobody could read them, and every empty hour below the median read the same.

**`trackedChannels` takes categories too.** A message counts when its channel, or the category that
channel sits in, is on the list; a thread is judged as its parent (`isTracked`,
`domain/trackedChannels.ts`). Demand is still stored per channel, never per category, so the coverage
cards open a tracked category into its current channels (`resolveTrackedChannelIds`) before reading.
Moving a channel out of a tracked category takes its history out of the default view with it.

**Jobs** (`src/jobs/index.ts`): `shift-sweep`, `uptime` and `leave-transitions` every minute, `toolbar-refresh` every five minutes, `recaps` and `fortnight-reminders` hourly,
`week-close` at 00:05 in the accounting timezone, which last of all refreshes every active member's toolbar
(`refreshAllToolbars`, `jobs/weeklyRollup.ts`), because a new week changes every ring. All are date-driven and idempotent, so a missed
run self-heals.

**A cached bitmap is committed after the write, never before.** `creditMinute` sets the bit on a
copy and only assigns it into `hotDays` once `updateOne` has returned. Mutating the cached buffer
first meant a failed write left the minute set in memory and absent from the document: every later
call answered "already credited" and the minute was gone for good — beyond the reach of the nightly
recompute too, which rebuilds `count` from the stored bitmap and so never knew about it.

**`findStaffByDiscordId` is cached both ways.** `messageCreate` asks it of every message in a
110,000 member guild before it knows the author is staff, so the miss is the common case and is
cached as such. `ensureStaff`, `relinkStaff` and `setStaffActive` invalidate by Discord ID; hits and
misses also expire after a minute, because `setTimezone` and its neighbours key on `staffId` and have
no Discord ID to invalidate by, so a minute is the longest any gap can last.

**Idempotent means the notifications too.** `fortnightAnchor` is the origin of the cycle, and
`fortnightIndexFor` floors an unbounded division, so weeks before the anchor come back as *negative*
indices. `isAssessableFortnight` (`domain/assessments.ts`) rejects them everywhere: at the close, at
`/admin assess`, and on the review buttons, because a live card for fortnight -6 can still issue a
real warning. A restart with a future anchor and an empty database once assessed fortnights -3 to -6
and DMed every member about each. Two other guards came from the same incident: a database with no
rollups at all is a **cold start**, not downtime (`hasNoWeeklyRollups` is asked *before* anything is
rebuilt, and `backfillPlan` seeds those fortnights' receipts without announcing them), and every
fortnight now claims a `deliveries` receipt (`claimFortnightAnnouncement`) before it DMs anyone, so
re-running an assessment refreshes the figures without re-notifying the roster. `assessmentDryRun`,
and `/admin assess rehearse: true`, post the card marked as a rehearsal, DM nobody and claim no
receipt, so a rehearsal is repeatable and never spends the one real announcement.

**A failed job DMs the seeded admins** (`onJobFailure`, `services/adminAlerts.ts`), at most once per job per six
hours (`jobAlertDue`), because `shift-sweep` runs every minute. Failures a job catches itself, a recap send or a
handoff, stay in the log. `currentExecutives` retries a failed role lookup (`retrying`, `domain/retry.ts`), since its answer is
written once and never corrected, and DMs the same people about anybody Discord still cannot answer for.

**One open shift per member is a unique index, not a check.** `beginShift` read for an open shift and
then inserted one; two clicks either side of that read both saw none and both inserted, and
`getOpenShift` then answered with whichever the driver returned while the other stayed open and
invisible until a sweep closed it hours later. A partial unique index on `{staffId}` where
`endedAt: null` refuses the second, and `beginShift` answers the loser with the same "you are already
on shift" card the read produces. Index creation for it goes through `tryIndex`, so a deployment that
already accumulated a duplicate logs the failure rather than refusing to boot — taking the bot down
to protect against a race it has already lost helps nobody, and `/dev status` is where somebody would
go to find out why.

**A heads up three days before a fortnight closes.** Members were closing fortnights about thirty minutes
short, which read as an oversight. `services/fortnightReminderService.ts` DMs anybody still short at their own
09:00 inside the last three days but never the last 24 hours (`fortnight-reminders`, hourly; `domain/fortnightReminder.ts` is the rule), once
per fortnight through a `deliveries` receipt. It is compulsory, friendly, and names no review or consequence.
It skips Executives, anybody on leave, and anybody leave excuses or pending leave might, and Executives
never see who got one. A rehearsal deployment sends none. The card (`render/fortnightReminder.ts`) is deliberately
**one** ring rather than the three-ring card: that one is read as a week, shift time and active days do not count
towards the minimum, and its accent is the ring's. The arc is `cappedArcPath`, so a near-full ring keeps its gap.

**Nobody is on shift while offline, and invisible counts as offline.** Discord reports an invisible
member to the bot as offline, and the community sees them the same way it sees somebody who has left.
`domain/presence.ts` holds the rule as pure functions, and `presenceStatusOf` (`discord/presence.ts`)
reads the status off the gateway cache. **A member missing from that cache is unknown, never
offline** (`readStatus`). Discord does not send a guild this size every online presence on connect,
only changes from then on, so after a restart nearly everybody is missing until they next change
status. The cache used to read that absence as offline, and the first restart after this shipped
ended the shift of everybody who posted in the next few minutes, for invisibility, and paused the
rest. `null` covers both that and an unavailable guild, and nothing acts against anybody on it.
`confirmPresence` asks Discord directly instead (a single-member Request Guild Members with
presences; no presence back means offline, and is remembered), with a one-minute backoff after a
failure such as a rate limit. Three paths enforce the rule. `/shift start` asks it, refuses while
offline (`mayStartShift`), and refuses when even that cannot read the status, so the check never
waves anybody through. A message from an offline
sender ends the shift, paused or not (`messageEffect`, end reason `invisible`), and the summary DM
tells them in bold that they cannot be invisible and on shift. A member who has closed Discord cannot
post, so an offline sender is invisible. Such a message used to resume a paused shift and earn its
minute; a pause in its place would let them post on into a shift that later ended without a word.
`endShiftIfStillInvisible` waits `INVISIBLE_RECHECK_MS` (5s) and checks again through
`confirmPresence` first, because a message can reach the bot ahead of the presence update from
somebody who opened Discord and posted at once. A message from a sender whose status is unknown
counts as normal and schedules the same recheck, so only Discord's own answer ends the shift. The end carries the message's timestamp. Last, the minute sweep pauses an available shift whose
holder shows offline (`sweepShouldPause`), catching a presence event lost in a reconnect or a restart.
It pauses and leaves the shift open: a member who is offline and silent may have closed Discord, and
away covers that. It ignores `null`, so a restart or a guild outage leaves every shift alone.
Idle and Do Not Disturb stay on shift by the Executives' choice: staff work shifts in both, and some
sit on idle all day. Only `transitionFor`'s online → idle pauses, as before.

**Active without a shift gets one DM, and Executives never get it.** Minutes count only on shift, so
a member active in the tracked channels who never runs `/shift start` earns nothing and finds out at
the end of the week. `services/shiftReminderService.ts` counts a member's off-shift messages in
tracked channels, in memory. At `shiftReminderMessages` within `shiftReminderWindowMinutes` (20 in 30
by default; `0` turns the feature off) it DMs them a card pointing at the DM toolbar's **Start shift**
button, and carries no button of its own: the toolbar is already the last message in that DM. `shift:start`
(`events/shiftButtons.ts`) stays routed for reminders already in inboxes; it calls `beginShift`, so leave, an
open shift and an offline status refuse it the way they refuse the command. An Executive set the bar high to avoid
false positives: members learn to ignore a reminder that fires on a few off-duty replies.
`reminderRefusal` (`domain/shiftReminder.ts`) holds the rule. It skips Executives (tier from roles
alone, as `currentExecutives` reads it) and anybody on leave, on shift, or opted out through
`/settings shift-reminders`. The cooldown (`shiftReminderCooldownHours`, 6) lives in
`lastShiftReminderAt` on the staff record, and `claimShiftReminder` takes it in one conditional
write, so a restart cannot hand everybody a fresh reminder and two messages cannot both win. Reaching
the count resets it whether or not anybody gets a DM, so an Executive costs one role lookup per
twenty messages instead of one per message.

**The DM toolbar is the last message in a staff member's DM, and there is one per member.** It is a
Components V2 card (`render/toolbar.ts`, drawn only by `toolbarCard`) with one ring, a heading, subtext lines and a
row of buttons, and everything it says is decided by the pure `toolbarView` (`domain/toolbar.ts`) from a
`ToolbarInput` that `toolbarInputFor` (`services/toolbarService.ts`) gathers the way `ringCardFor` does. Its accent
is the shift (green on, amber away, grey off, blue on leave), its ring is the week's ring on the carried target,
and exempt reads grey whatever the stored state says. Buttons are the actions the state has: Start or End shift,
My stats, Leaderboard, and Request or Cancel leave; active leave swaps in End leave early. It is **one ring, not
three**, because the three-ring image's middle ring is shift time, and no length of shift appears anywhere on the
toolbar: shift time does not count towards the minimum, and a figure beside the ring would invite members to read it
as if it did.

**Discord has no sticky messages, so staying last means deleting the card and sending it again.** Any
`MessageCreate` in a staff member's DM with the bot, from either side, pokes `pokeToolbar` (`events/toolbarDm.ts`)
through the `DirectMessages` intent. Only the fact that a message arrived is used: content is never read, which the
intent would not carry without `MessageContent` anyway. The bot's own toolbar is recognised by its stored message id
and, because that id may not be written when the event lands, by its button ids (`isToolbarCustomId`), so sending a
toolbar never buries itself (`shouldMoveFor`, `domain/toolbarQueue.ts`). A poke restarts a 3 second quiet gap
(`TOOLBAR_QUIET_MS`), so three DMs in a row move it once, and `MoveQueue` serialises every mutating call for one
member (move, refresh, remove) through one key; a poke during a run yields exactly one more run. The queue swallows
errors to keep each chain alive, so every task catches and logs its own. Sends are silent
(`SuppressNotifications`), because a toolbar that buzzed on every move would be the noisiest thing in the inbox.

**A change of state edits in place, unless it came with a DM, and a restart never moves anything.** Away and Back
are not edits: `goAway` and `comeBack` DM the member, and that DM moves the toolbar beneath it, redrawn in the new
state. `refreshToolbar` edits the stored message
and skips when `toolbarKey` equals the last drawn key, so an unchanged refresh costs nothing; `toolbar-refresh`
(every five minutes) refreshes members on shift because the activity figure moves as they work and nothing else
announces it. `toolbarsOnBoot` force-refreshes every active member in place, so a restart adds no unread to anybody's
DM; somebody with none gets one, and one the member deleted by hand (Discord code 10008) is sent afresh.
`doMove` leaves the old card alone when it cannot tell whether it was deleted, because sending another could leave
two. An edit or delete refused because the DMs are closed (50007, `editFailureAction` → `quiet`) **keeps the stored
id** and records the state as drawn, and `doMove` and `removeToolbar` send nothing and clear nothing on it: the card is
still in the DM, and forgetting its id would send a second one beside it the moment the DMs reopen. Only a failed
*send* (`sendFailureAction`) stores none, because then nothing was sent. Recording the state as drawn stops an
unchanged refresh retrying; a member on shift still changes key as the figure moves, so `toolbar-refresh` does retry a
closed DM every five minutes, and fails quietly at debug level. A retired member's toolbar is removed with them
(`removeToolbar`).

**Toolbar buttons run their commands' own paths and never edit the toolbar.** `handleToolbarButton`
(`events/toolbarButtons.ts`) goes through `staffForButton` with the dispatcher's own tier rule, so a button never
checks less than its command. The two modal openers and `startLeaveEnd` are shared with `/leave request`,
`/leave cancel` and `/leave end` (`openLeaveRequest`, `openLeaveCancel`), which is what stops the two copies
drifting. Start and End shift `deferUpdate` and post their usual card into the DM as an ordinary message; the DM
handler then moves the toolbar beneath it, so the shift card sits above a toolbar that has flipped. Stats and
Leaderboard are ephemeral replies, and **the leaderboard from the toolbar is private and says so**, through the
footnote flag on `renderLeaderboard`, because the copy a hidden member sees there is their own.

**Collections** (`src/db/client.ts`): `staff`, `activityDays`, `shifts`, `weeklyStats`,
`fortnightAssessments`, `warnings`, `leave`, `demandBuckets`, `guildConfig`, `auditLog`,
`deliveries`, `uptimeHours`, `fortnightReviews`, `pings`, `staffOfWeek`, `departmentParticipation`.
Indexes are created in the same file. `StaffDoc.toolbar` (`{channelId, messageId}`) is where a member's DM toolbar lives.
`demandBuckets` and `uptimeHours` hold no user id and are never in scope for a deletion request.
`pings` holds message references keyed by record id, never a user id.

## Tests

`test/` covers pure functions only. There is no database or Discord fixture. Domain logic that
needs testing is factored into a pure function first (`coverageOf` beside `leaveCoverageFor`,
`transitionFor` in `presenceUpdate.ts`). Tests that involve dates freeze `now` and pass an explicit
timezone, usually `Pacific/Auckland`, because it has a DST rule that catches 24-hour-day
assumptions.
