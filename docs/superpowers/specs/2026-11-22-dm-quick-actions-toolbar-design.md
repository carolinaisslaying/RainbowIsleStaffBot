# DM quick actions toolbar

A card kept as the last message in every staff member's DM with the bot, carrying their shift
controls, their week at a glance, and the three things they reach for most. Requested by a
moderator ("at the very bottom of your DMs it keeps a msg that has start shift, end shift and
stats, kinda like the msg in the introduction channel"), designed with Carolina.

## Why

Moderators start and end shifts by typing `/shift start` and `/shift end`, and check their
week with `/stats`. A card that is always at the bottom of their DMs makes those one tap and
puts the week's progress in front of them every time they open the DM. The model is the Isle
Guide post in #introductions: a short heading, a line or two, buttons, always last.

## Goals

- One toolbar per staff member, always the last message in their DM with the bot.
- The shift button follows their state: green **Start shift** off shift, red **End shift** on
  shift or Away, gone on leave.
- A live picture of the week: activity minutes against the target, and a single ring.
- Never pings, never stacks, never shows a stale state for long.

## Non-goals

- No shift length anywhere on the toolbar. Activity minutes are the only figure; shift length is
  a different number, and showing both invites "why don't these match?".
- No opt-out. It is permanent for every staff member.
- No shift history button. History is an occasional check, and `/shift history` still answers
  it; the toolbar is for what people reach for every shift.
- No confirmation on End shift. A wrong press costs one tap on Start shift to undo.

## Anti-goals

- Two toolbars in one DM, or a toolbar with buttons that refuse its reader.
- A toolbar that buzzes somebody's phone.
- A decorative status dot or any mark in the heading. The coloured strip and the words carry
  the state, as on every other card.
- A button that does less checking than the command it stands for.

## Approaches

1. **Remember each toolbar, repost on any new DM activity (chosen).** The toolbar's message id
   is stored on the staff record. After anything lands in the DM, the old one is deleted and a
   new one sent. Cheap, exact, one place to reason about.
2. **Search the DM history for the toolbar each time.** Rejected: a history read per move costs
   time and rate limit, and can pick up the wrong message.
3. **Put the buttons on every DM card.** Rejected by Carolina earlier: old cards would keep stale
   green buttons all the way up the DM.

## Who gets it

Every staff member: Moderators, Leads and Executives (Executives are assessed, run shifts and
have rings). In practice, every active staff record (`listActiveStaff`). *(Builder's call,
settled in review:)* the bot never scans the public guild for role holders, so somebody holding a
tier with no record yet gets their toolbar the moment their record is created (`ensureStaff`) or
reactivated, typically on their first command. Seeded admins with no staff record do not.

- **First appearance:** sent to everybody when this is deployed, silently.
- **Leaving the team** (retirement): the toolbar is deleted. Returning brings it back.
- **Closed DMs:** the send fails quietly and is retried the next time anything would move it. No
  nagging. DMs being open is already a staff server requirement.
- **Onboarding:** a member who has not chosen a timezone or ring face still gets the toolbar.
  Pressing a button answers with the onboarding card, as `shift:start` already does.

## Staying at the bottom

Discord has no sticky messages. The bot deletes the toolbar and sends a fresh one beneath
whatever buried it.

- **Triggers:** any message the bot sends in the DM (every `tryDm`, and any DM send that does not
  go through it must be routed through one helper that triggers this), any non-ephemeral command
  reply in the DM, and any message the member sends there.
- **Seeing the member's messages** needs the `DirectMessages` gateway intent. It is not
  privileged: a code change, nothing to switch on in the developer portal. Message content is
  never read; only the fact that a message arrived.
- **Quiet gap:** wait about 3 seconds after the last trigger before moving, so a burst moves it
  once.
- **Silent:** every send carries `MessageFlags.SuppressNotifications`. A silent message still
  marks the DM unread. That costs nothing on an ordinary move, because the toolbar only moves
  after something else already marked it. The two cases where it would be the only new thing are
  handled below: deploy accepts it once, restarts avoid it.
- **One at a time per member:** moves for one member are serialised, so two triggers can never
  leave two toolbars.
- **Ephemeral replies** (My stats, Leaderboard) cannot be moved. They sit under the toolbar until
  dismissed. Accepted.
- **Restart:** at boot, after `reconcileOnBoot`, existing toolbars are **edited in place** to the
  current state and **never reposted**, so a restart adds no unread to anybody's DM. A toolbar
  that something buried while the bot was down stays where it is until the next thing lands in
  the DM, which moves it as usual. Staff with no toolbar yet get one sent; that is the deploy
  case, and its single unread is accepted, since a new toolbar arriving is worth noticing. A
  stored toolbar whose message is gone (deleted by the member) is sent afresh.

## What it shows

Components V2 container. Accent strip by state; a section with the heading, subtext lines, and
the ring as its thumbnail accessory; one action row.

| State | Strip | Heading | Subtext |
|---|---|---|---|
| On shift | green `onShift` | On shift since 14:02 | 70 of 120 activity minutes this week |
| Away | amber `away` | Away since 15:10 | 80 of 120 activity minutes this week · Your shift ends itself at 16:10 unless you become active again |
| Off shift | grey `settled` | Off shift | 92 of 120 activity minutes this week |
| Leave requested | grey | Off shift | minutes line · Leave from Mon 1 Dec, waiting on an Executive |
| Leave approved, not started | grey | Off shift | minutes line · Leave from Mon 1 Dec, approved |
| On leave, week exempt | blue `inProgress` | On leave until Wed 3 Dec | This week is exempt from activity requirements · Your staff roles are given back when your leave ends |
| On leave, week still counts | blue | On leave until Wed 3 Dec | This week still counts: 40 of 120 activity minutes · Your staff roles are given back when your leave ends |

- **Overlapping states** *(settled in review)*: the heading and strip follow the shift, because
  that is what they are doing now; leave adds its line beneath. On shift with leave approved reads
  "On shift since 14:02" / minutes line / "Leave from Mon 1 Dec, approved", with End shift and
  Cancel leave both on the row (four buttons). On leave with an extension pending adds
  "Extension to Fri 5 Dec, waiting on an Executive".
- **Times** are Discord timestamps (`<t:…:t>`, `<t:…:D>`), so each reader sees their own clock.
- **Carry-over** (`domain/carryOver.ts`): in week B the figure uses the carried target, with a
  second line in the `/stats` wording: "70 of 160 activity minutes this week" / "120 for this
  week, plus 40 left over from last week". Only shown when something carries.
- **No heading emoji.** The toolbar does not take `noticeCard`'s colour emoji.

### The ring

- One ring, activity minutes only, the percentage in the centre. Same art language as the ring
  card (panel, track, arc, state colours from `ringStateFor`), drawn small. Not the three-ring
  image: its middle ring is shift time.
- Colour follows the outer ring's rules: amber short, green met, red when the week is running out
  short, grey on an exempt leave week. Past 100% it laps itself as the outer ring does.
- The percentage shrinks at three digits ("112%") so it never touches the ring, as `ringsSvg`
  does. Near-full arcs keep their gap (`cappedArcPath`).
- On an exempt leave week: grey track, no arc, the word "exempt" in the centre.
- Measured against the carried target in week B.
- Check the empty state (0%, a bare track) before calling it done.
- Cached; the cache key carries everything that changes the picture (minutes, target, carry,
  state colour).

### Refreshing

- **Immediately** on shift start, end, Away and return, leave start and end, leave requested,
  decided or cancelled, and week rollover. These are edits in place where the toolbar is already
  last, never a repost.
- **Every 5 minutes** while on shift, an edit, only if the figure changed. Rides the existing
  minute `shift-sweep`.
- Off shift, Away and on leave the figure does not move, so nothing is edited.

## Buttons

One action row. Only the shift button is coloured; the rest are grey (secondary).

| Button | Emoji | Style | Shown when | Does |
|---|---|---|---|---|
| Start shift | ▶️ | green | off shift, not on leave | `beginShift`, as `shift:start` does today |
| End shift | ⏹️ | red | on shift or Away | the same path as `/shift end` |
| My stats | 📊 | grey | always | `/stats rings` for themselves, ephemeral |
| Leaderboard | 📈 | grey | always | `/stats leaderboard`, this week, ephemeral, the reader's own visibility rules |
| Request leave | 📆 | grey | no pending or approved leave | opens the leave request modal |
| Cancel leave | 📆 | grey | leave pending, or approved and not started | the `/leave cancel` flow |
| End leave early | 👋 | grey | on leave | the `/leave end` flow, including its new confirmation |

Every button runs the command's own path with the command's own checks: tier, onboarding,
leave, offline status, open shift. A button never checks less than its command.

**Results:** Start and End shift post their usual cards (shift started, shift summary) as normal
messages above, then the toolbar moves under them with its state flipped. My stats and
Leaderboard answer ephemerally.

**The toolbar never turns into anything else** *(settled in review)*. Its own buttons stay live
while a flow it started is open. Steps that are questions (the `/leave end` confirmation, the
staged leave request confirmation from `leaveConfirm`, the `/leave cancel` modal) are ephemeral
replies, and edit themselves in place as they already do. Outcomes that are records (the welcome
back card, the leave request card DMed to the member) arrive once, as the DM `endLeave` and its
neighbours already send, and the toolbar moves under them. Run from the DM, a flow does not also
show the returned card as a reply, or the welcome back would appear twice.

**Emoji** come from the existing vocabulary (`render/emoji.ts`): ▶️ on shift, 📊 personal,
📈 standings, 📆 leave, 👋 welcome. ⏹️ is new and collides with nothing. 🏆 stays Staff of the
Week's alone.

## The shift reminder loses its button

The "You are active, but not on shift" DM (`render/shiftReminder.ts`) drops its **Start shift**
button. Its text points at the toolbar instead ("Start a shift from the bar below"), and the
toolbar moves under it as under any DM. One Start shift button on screen, never a stale one left
up the DM. The `shift:start` handler stays, because reminders already in an inbox carry it.

## `/leave end` gets a confirmation

Today `/leave end` ends the member's leave at once. It now confirms first, and the toolbar's
End leave early runs that same flow:

```
End your leave now?                       (green strip, as bringing somebody back is)
-# Your staff roles are given back straight away, and this week counts again if it was exempt.
[👋 End leave]  [📆 Keep my leave]
```

The card edits itself in place. End leave runs today's `endLeave` and shows the welcome back
card; Keep my leave closes the confirmation. Re-check on the second click that the leave is
still active.

## Constraints

- Components V2 only. Buttons route through `routeButton`; the toolbar wants its own namespace.
- `allowedMentions` stays at the client default: the toolbar mentions nobody.
- No file, repository or environment variable named on the card.
- Tests cover pure functions only: the state-to-card mapping, which buttons show when, the
  repost decision, and the ring markup should each be a pure function with tests (empty state,
  three-digit percentage, carry-over, exempt).
- `CLAUDE.md` gains a section describing this, in its existing voice.

## Left to the builder

- Storage shape for the toolbar's message id and channel.
- How the quiet gap and per-member serialisation are implemented.
- The button namespace and customId shapes.
- The exact ring dimensions and percentage sizes, within the art rules above.
- Which existing shift, stats and leave functions to call from the buttons, provided none of them
  is reimplemented.
