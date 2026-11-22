# DM Quick Actions Toolbar Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Keep a live shift-and-week toolbar card as the last message in every staff member's DM with the bot.

**Architecture:** Pure rules (`domain/toolbar.ts`, `domain/toolbarQueue.ts`) decide what the card says, which buttons it carries and when it moves; a pure renderer (`render/toolbar.ts`) draws it with a one-ring thumbnail; `services/toolbarService.ts` owns the Discord side (send, edit, move, remove) and the stored message id. Moves are driven by one signal: a `MessageCreate` in the member's DM channel, which the `DirectMessages` intent delivers for the bot's own DMs, non-ephemeral command replies and the member's messages alike, so no `tryDm` call site needs touching. State changes that post nothing in the DM call `refreshToolbar`, an edit in place.

**Tech Stack:** TypeScript 5.9.3 ESM (`.js` relative imports), discord.js 14.27.0 Components V2, mongodb 6.21.0, @resvg/resvg-js 2.6.2, vitest 3.2.7, pnpm.

**Spec:** `docs/superpowers/specs/2026-11-22-dm-quick-actions-toolbar-design.md`

## Global Constraints

- Components V2 only (`V2_FLAGS`); no `content`/`embeds` on any toolbar message.
- Every toolbar send carries `MessageFlags.SuppressNotifications`. The toolbar mentions nobody and never sets its own `allowedMentions` (`test/allowedMentions.test.ts`).
- No shift length anywhere on the toolbar. Activity minutes only.
- No emoji in the toolbar heading; the card does not use `noticeCard`'s title emoji.
- Leave copy: roles are "removed"/"given back", weeks are "exempt"; never "set aside", never "streak".
- No file, repository or environment variable named on any card.
- ⚠️ appears only in `render/tiers.ts`; 🏆 only in `render/emoji.ts`.
- Every `new Resvg` passes `font: FONT_OPTIONS`; no `feGaussianBlur`.
- A button never checks less than its command: tier, onboarding, leave, offline status, open shift.
- Tests cover pure functions only; dates frozen, `Pacific/Auckland` where a zone matters.
- Run `pnpm typecheck` and `pnpm test` before each commit. Commit to `main` and push.

## Review Focus

1. **The member deletes the toolbar themselves.** Expect the next refresh or move to send a fresh one rather than fail silently. → `editFailureAction` test, Task 3.
2. **The toolbar's own send arrives as a `MessageCreate`.** Expect it to be ignored, never to trigger another move (a loop). → `shouldMoveFor` test, Task 3.
3. **Three bot DMs land within a second** (week close: recap, ring DM, Staff of the Week). Expect exactly one move, after the last. → `MoveQueue` burst test, Task 3.
4. **DMs closed** (Discord error 50007). Expect no stored id, no retry until the next trigger. → `editFailureAction`/`sendFailureAction` test, Task 3.
5. **119 of 120 minutes, and week B at 130 of 160.** Expect "99%", never "100%", while short, and amber in week B although the plain target is met. → ring tests, Task 2; view test, Task 1.

---

### Task 1: The toolbar's state, copy and buttons (pure)

**Files:**
- Create: `src/domain/toolbar.ts`
- Test: `test/toolbar.test.ts`

**Interfaces:**
- Produces:
  ```ts
  export type ToolbarShift =
      | { kind: "off" }
      | { kind: "on"; since: Date }
      | { kind: "away"; since: Date; endsAt: Date };
  export type ToolbarLeave =
      | { kind: "none" }
      | { kind: "requested"; from: Date }
      | { kind: "approved"; from: Date }
      | { kind: "active"; until: Date; weekExempt: boolean; extensionTo: Date | null };
  export interface ToolbarInput {
      shift: ToolbarShift;
      leave: ToolbarLeave;
      minutes: number;          // activity minutes this week
      target: number;           // weeklyTargetMinutes + carried
      carried: number;
      weeklyTarget: number;     // config.weeklyTargetMinutes
      state: RingState;         // from weekTargetFor, on the carried target
  }
  export type ToolbarButtonId =
      | "start" | "end" | "stats" | "leaderboard" | "leaveRequest" | "leaveCancel" | "leaveEnd";
  export interface ToolbarView {
      accent: number;           // a COLOUR value
      heading: string;          // no emoji
      lines: string[];          // drawn as -# subtext, in order
      ring: { minutes: number; target: number; state: RingState; exempt: boolean };
      buttons: ToolbarButtonId[];
  }
  export function toolbarView(input: ToolbarInput): ToolbarView;
  /** Stable key of everything the card draws; equal keys need no edit. */
  export function toolbarKey(view: ToolbarView): string;
  ```

Rules the tests pin (from the spec):
- Active leave wins: accent `COLOUR.inProgress`, heading `On leave until <t:UNTIL:D>`, buttons `["leaveEnd","stats","leaderboard"]`. Exempt week: lines `This week is exempt, so nothing is asked of you`, `Your staff roles are given back when your leave ends`; ring exempt. Counting week: first line `This week still counts: M of T activity minutes`. Extension pending adds `Extension to <t:X:D>, waiting on an Executive` after the roles line.
- Otherwise the shift decides heading and accent: on → `COLOUR.onShift`, `On shift since <t:S:t>`; away → `COLOUR.away`, `Away since <t:S:t>`; off → `COLOUR.settled`, `Off shift`.
- Minutes line `M of T activity minutes this week`; when `carried > 0`, next line `W for this week, plus C left over from last week`. Away adds `Your shift ends itself at <t:E:t> unless you're active again` after those.
- Leave requested/approved adds, last, `Leave from <t:F:D>, waiting on an Executive` / `Leave from <t:F:D>, approved`.
- Buttons: first `start` when off, `end` when on or away; then `stats`, `leaderboard`; then `leaveCancel` when requested or approved, else `leaveRequest`.
- Timestamps are `<t:${Math.floor(ms/1000)}:t|D>`.

- [ ] **Step 1: Write the failing tests** in `test/toolbar.test.ts`, one `it` per rule above, plus:

```ts
it("on shift with leave approved shows both, four buttons", () => {
    const view = toolbarView({ ...base, shift: { kind: "on", since: at("2026-11-23T01:02:00Z") },
        leave: { kind: "approved", from: at("2026-11-30T11:00:00Z") } });
    expect(view.heading).toBe("On shift since <t:1795395720:t>");
    expect(view.lines.at(-1)).toBe("Leave from <t:1796036400:D>, approved");
    expect(view.buttons).toEqual(["end", "stats", "leaderboard", "leaveCancel"]);
});
it("week B carries: 130 of 160 is amber and says where the 40 came from", () => {
    const view = toolbarView({ ...base, minutes: 130, target: 160, carried: 40, state: "amber" });
    expect(view.lines.slice(0, 2)).toEqual([
        "130 of 160 activity minutes this week",
        "120 for this week, plus 40 left over from last week"
    ]);
    expect(view.ring).toEqual({ minutes: 130, target: 160, state: "amber", exempt: false });
});
it("never mentions shift length", () => {
    for (const shift of shifts) expect(toolbarView({ ...base, shift }).lines.join(" ")).not.toMatch(/\bh\b|hour|min so far/);
});
it("keys change with the figure and not otherwise", () => {
    expect(toolbarKey(toolbarView(base))).toBe(toolbarKey(toolbarView({ ...base })));
    expect(toolbarKey(toolbarView(base))).not.toBe(toolbarKey(toolbarView({ ...base, minutes: 71 })));
});
```
(`base` is off shift, no leave, 70 of 120, carried 0, weeklyTarget 120, amber.)

- [ ] **Step 2: Run** `pnpm vitest run test/toolbar.test.ts` — expect FAIL, module not found.
- [ ] **Step 3: Implement** `toolbarView` and `toolbarKey` in `src/domain/toolbar.ts`. No discord.js imports (`COLOUR` is from `render/theme.ts`, a leaf, which domain may read; if that import is refused by layering, take `accent` as a `"onShift"|"away"|"settled"|"inProgress"` key and map it in the renderer).
- [ ] **Step 4: Run** the test file — expect PASS. `pnpm typecheck` clean.
- [ ] **Step 5: Commit** `git add src/domain/toolbar.ts test/toolbar.test.ts && git commit -m "Decide what the DM toolbar says and offers"`

---

### Task 2: Draw the toolbar and its ring

**Files:**
- Create: `src/render/toolbar.ts`
- Modify: `src/render/emoji.ts` (add `endShift: "⏹️"` to `EMOJI`)
- Test: `test/toolbarRender.test.ts`

**Interfaces:**
- Consumes: `ToolbarView`, `ToolbarButtonId` (Task 1).
- Produces:
  ```ts
  export const TOOLBAR_NAMESPACE = "toolbar";
  export const TOOLBAR_RING_FILE = "toolbar-ring.png";
  export function toolbarButtonId(id: ToolbarButtonId): string;   // "toolbar:<id>"
  export function isToolbarCustomId(customId: string): boolean;
  export function toolbarRingSvg(ring: ToolbarView["ring"]): string;
  export function renderToolbarRing(ring: ToolbarView["ring"]): Buffer; // LRU-cached by its inputs
  export function toolbarCard(view: ToolbarView): RenderedMessage;      // V2_FLAGS | SuppressNotifications
  ```

Pinned values:
- Card: one container, accent `view.accent`; a section whose text is `### ${heading}` then each line as `-# ${line}`, with `attachment://toolbar-ring.png` as its thumbnail accessory; one action row.
- Buttons, in `view.buttons` order:

  | id | label | emoji | style |
  |---|---|---|---|
  | start | Start shift | ▶️ | Success |
  | end | End shift | ⏹️ | Danger |
  | stats | My stats | 📊 | Secondary |
  | leaderboard | Leaderboard | 📈 | Secondary |
  | leaveRequest | Request leave | 📆 | Secondary |
  | leaveCancel | Cancel leave | 📆 | Secondary |
  | leaveEnd | End leave early | 👋 | Secondary |

- Ring: square canvas on the panel (`panelDefs`/`panelGround`/`panelRim`), one track (`class="ring-track"`, `SURFACE.trackAlpha`) and one arc (`class="ring-progress"`, `cappedArcPath`) in `OUTER_COLOURS[state]`; past 100% a second lap in `.overlay` (`class="ring-overlay"`). Centre percent bold in `SURFACE.text`, `Math.min(minutes < target ? 99 : ∞, Math.round(share*100))`. Percent font steps down at three digits and again at four, as `ringsSvg` does. Exempt: track only, no arc, centre text `exempt`. Margins from one `PAD` constant.

- [ ] **Step 1: Write the failing tests:**

```ts
it("never reads 100% while a minute short", () => expect(toolbarRingSvg(r(119, 120))).toContain(">99%<"));
it("laps past the target", () => {
    const svg = toolbarRingSvg(r(134, 120, "green"));
    expect(svg).toContain(">112%<"); expect(svg).toContain('class="ring-overlay"');
});
it("draws a bare track at zero", () => {
    const svg = toolbarRingSvg(r(0, 120));
    expect(svg.match(/ring-track/g)).toHaveLength(1); expect(svg).not.toContain("ring-progress"); expect(svg).toContain(">0%<");
});
it("shrinks three digits", () => expect(fontSizeOf(toolbarRingSvg(r(134,120,"green")))).toBeLessThan(fontSizeOf(toolbarRingSvg(r(70,120)))));
it("says exempt on an exempt week", () => {
    const svg = toolbarRingSvg({ minutes: 0, target: 120, state: "leave", exempt: true });
    expect(svg).toContain(">exempt<"); expect(svg).not.toContain("ring-progress");
});
it("sends silently and draws each button with its mark", () => {
    const card = toolbarCard(view(["end", "stats", "leaderboard", "leaveRequest"]));
    expect(card.flags & MessageFlags.SuppressNotifications).toBeTruthy();
    expect(buttonsOf(card)).toEqual([
        { id: "toolbar:end", label: "End shift", emoji: "⏹️", style: ButtonStyle.Danger }, /* … */ ]);
});
it("puts no emoji in the heading", () => expect(headingOf(toolbarCard(view()))).toBe("### Off shift"));
```

- [ ] **Step 2: Run** `pnpm vitest run test/toolbarRender.test.ts` — FAIL.
- [ ] **Step 3: Implement** `src/render/toolbar.ts` and the `EMOJI.endShift` entry.
- [ ] **Step 4: Run** the file, then `pnpm test` (emoji, tierPresentation and staffOfWeekMark tests must stay green). PASS.
- [ ] **Step 5: Commit** `git commit -m "Draw the DM toolbar and its one ring"`

---

### Task 3: When the toolbar moves (pure)

**Files:**
- Create: `src/domain/toolbarQueue.ts`
- Test: `test/toolbarQueue.test.ts`

**Interfaces:**
- Produces:
  ```ts
  export const TOOLBAR_QUIET_MS = 3_000;
  export function shouldMoveFor(event: {
      messageId: string; storedToolbarId: string | null;
      authorIsBot: boolean; carriesToolbarButtons: boolean;
  }): boolean;
  export type FailureAction = "send" | "forget" | "keep";
  /** Editing or deleting the stored toolbar failed with this Discord code. */
  export function editFailureAction(code: number | undefined): FailureAction;
  /** Sending a new toolbar failed with this Discord code. */
  export function sendFailureAction(code: number | undefined): FailureAction;
  export class MoveQueue {
      constructor(run: (key: string) => Promise<void>, quietMs?: number,
                  timers?: { set: typeof setTimeout; clear: typeof clearTimeout });
      /** Restart this key's quiet timer; when it fires, run once, serialised per key. */
      poke(key: string): void;
      /** Run now, behind anything already running for the key. */
      enqueue(key: string, task: () => Promise<void>): Promise<void>;
  }
  ```
- Rules: ignore the stored toolbar's own id, and any bot message carrying toolbar buttons (its id may not be stored yet when the event lands). `editFailureAction`: 10008 Unknown Message → `"send"`; 50007 Cannot send → `"forget"`; anything else → `"keep"`. `sendFailureAction`: 50007 → `"forget"`; else `"keep"`. A poke while a run is in flight schedules one more run after it, never two concurrent.

- [ ] **Step 1: Write the failing tests** with `vi.useFakeTimers()`:

```ts
it("three pokes inside the quiet gap move once, after the last", async () => {
    const runs: number[] = []; const q = new MoveQueue(async () => { runs.push(Date.now()); });
    q.poke("a"); vi.advanceTimersByTime(1000); q.poke("a"); vi.advanceTimersByTime(1000); q.poke("a");
    await vi.advanceTimersByTimeAsync(2999); expect(runs).toHaveLength(0);
    await vi.advanceTimersByTimeAsync(1); expect(runs).toHaveLength(1);
});
it("never runs one key twice at once", async () => { /* run awaits a deferred; poke during it; assert max concurrency 1 and a second run after */ });
it("ignores its own message, stored or not yet stored", () => {
    expect(shouldMoveFor({ messageId: "9", storedToolbarId: "9", authorIsBot: true, carriesToolbarButtons: true })).toBe(false);
    expect(shouldMoveFor({ messageId: "10", storedToolbarId: "9", authorIsBot: true, carriesToolbarButtons: true })).toBe(false);
    expect(shouldMoveFor({ messageId: "10", storedToolbarId: "9", authorIsBot: true, carriesToolbarButtons: false })).toBe(true);
    expect(shouldMoveFor({ messageId: "10", storedToolbarId: "9", authorIsBot: false, carriesToolbarButtons: false })).toBe(true);
});
it("resends a toolbar the member deleted, forgets one it cannot deliver", () => {
    expect(editFailureAction(10008)).toBe("send"); expect(editFailureAction(50007)).toBe("forget");
    expect(editFailureAction(undefined)).toBe("keep"); expect(sendFailureAction(50007)).toBe("forget");
});
```

- [ ] **Step 2: Run** — FAIL. **Step 3: Implement.** **Step 4: Run** — PASS.
- [ ] **Step 5: Commit** `git commit -m "Decide when the DM toolbar moves"`

---

### Task 4: The toolbar service, its storage and the DM signal

**Files:**
- Modify: `src/db/types.ts` (`StaffDoc.toolbar?: { channelId: string; messageId: string } | null`)
- Modify: `src/domain/staff.ts` (`setToolbar(staffId: ObjectId, toolbar: StaffDoc["toolbar"]): Promise<void>`; invalidate the lookup cache by Discord id)
- Create: `src/services/toolbarService.ts`
- Create: `src/events/toolbarDm.ts`
- Modify: `src/discord/client.ts` (add `GatewayIntentBits.DirectMessages`; update the intents comment)
- Modify: `src/index.ts` (register `registerToolbarDmHandler`; after `reconcileOnBoot`, `void toolbarsOnBoot(client, config)` with its errors logged, never blocking job start)

**Interfaces:**
- Consumes: Tasks 1–3. `getOpenShift`/`openPauseOf` (`domain/shifts.ts`), `activeLeaveFor`/`pendingOrApprovedLeaveFor` (`domain/leave.ts`), `currentWeekStats`, `weekRingFor` (`domain/carryOver.ts`), `listActiveStaff`.
- Produces:
  ```ts
  export async function toolbarInputFor(staff: StaffDoc, config: StaffBotConfig, now?: Date): Promise<ToolbarInput>;
  /** Edit in place; send if none is stored or it is gone. Skips when toolbarKey is unchanged unless force. */
  export async function refreshToolbar(client: Client, staffId: ObjectId, options?: { force?: boolean }): Promise<void>;
  /** Delete the stored toolbar and send a fresh one beneath everything. */
  export async function moveToolbar(client: Client, staffId: ObjectId): Promise<void>;
  export async function removeToolbar(client: Client, staffId: ObjectId): Promise<void>;
  /** Debounced move, for the DM signal. */
  export function pokeToolbar(client: Client, staffId: ObjectId): void;
  export async function toolbarsOnBoot(client: Client, config: StaffBotConfig): Promise<void>;
  export async function refreshShiftToolbars(client: Client): Promise<void>; // on-shift members only
  ```

Behaviour:
- All four mutating calls for one member go through one `MoveQueue` keyed by staff id, so a refresh and a move never interleave.
- `toolbarInputFor`: away `endsAt` = open pause `from` + `autoEndAfterAwayMinutes`; leave `active` from `activeLeaveFor`, with `weekExempt` = this week's stats `onLeave` and `extensionTo` = `pendingExtension?.endDate ?? null`; requested/approved from `pendingOrApprovedLeaveFor` (`startDate`).
- Sends use the member's DM channel (`users.fetch` → `createDM`), payload `toolbarCard(view)` plus the ring PNG as `TOOLBAR_RING_FILE`. Edits pass `files` with `attachments: []` so the old image is dropped. Failures go through `editFailureAction`/`sendFailureAction`; `"forget"` stores `null`.
- An in-memory `Map<staffId, string>` of the last `toolbarKey` drawn, so unchanged refreshes cost nothing.
- `toolbarsOnBoot`: for every active staff member in turn, `refreshToolbar(..., { force: true })`. That edits a stored toolbar in place and **never moves it**, sends one where none is stored, and resends one that was deleted.
- Retired members (`active: false`) never get a toolbar from any path.
- `toolbarDm.ts`: on `MessageCreate` where `message.channel.isDMBased()`, resolve the member (`message.author.bot ? channel.recipientId : author.id`), look up staff (`findStaffByDiscordId`, cached), and `pokeToolbar` if active and `shouldMoveFor(...)` says so. Content is never read.

- [ ] **Step 1:** Add the field and `setToolbar`; `pnpm typecheck` clean.
- [ ] **Step 2:** Implement `toolbarService.ts`, `toolbarDm.ts`, the intent and the boot wiring.
- [ ] **Step 3: Verify** `pnpm typecheck && pnpm test` — PASS (no new pure logic here; it was all in Tasks 1–3).
- [ ] **Step 4: Commit** `git commit -m "Keep a toolbar at the bottom of every staff DM"`

---

### Task 5: Keep it current

**Files:**
- Modify: `src/jobs/scheduler.ts` (`export function everyFiveMinutes(from: Date): Date`: the next whole five-minute boundary)
- Modify: `src/jobs/index.ts` (job `toolbar-refresh`, `everyFiveMinutes`, calls `refreshShiftToolbars`)
- Modify: `src/jobs/weeklyRollup.ts` (end of `closeWeek`: refresh every active member's toolbar)
- Modify: `src/services/shiftService.ts` (`beginShift` on success and `finishShift` on success call `refreshToolbar`, fire and forget with a logged catch)
- Modify: `src/events/leaveModals.ts` (`handleLeaveWithdrawModal` after a cancel), `src/events/leaveConfirm.ts` (after a request or extension is stored), `src/services/leaveService.ts` (after `activateLeave`, `endLeave`, `cancelLeave`, and an extension or request decided): `refreshToolbar`
- Modify: `src/services/retirementService.ts` (`removeToolbar` after `retireStaff`; `refreshToolbar` after `returnStaff`)
- Modify: `src/events/interactionCreate.ts` (after `command.execute`, if `staff.active && !staff.toolbar`, `void refreshToolbar(...)`: a new member's first command gives them one)
- Test: `test/toolbarQueue.test.ts` (add `everyFiveMinutes` cases)

**Interfaces:**
- Consumes: `refreshToolbar`, `removeToolbar`, `refreshShiftToolbars` (Task 4).

- [ ] **Step 1: Write the failing test:**

```ts
it("ticks on the five-minute boundary", () => {
    expect(everyFiveMinutes(at("2026-11-23T01:02:10Z")).toISOString()).toBe("2026-11-23T01:05:00.000Z");
    expect(everyFiveMinutes(at("2026-11-23T01:05:00Z")).toISOString()).toBe("2026-11-23T01:10:00.000Z");
});
```
- [ ] **Step 2: Run** — FAIL. **Step 3:** Implement `everyFiveMinutes` and the call sites above. Refreshes are edits and never move the toolbar; when the bot also DMs at the same moment, that DM's `MessageCreate` moves it.
- [ ] **Step 4: Run** `pnpm typecheck && pnpm test` — PASS.
- [ ] **Step 5: Commit** `git commit -m "Refresh the DM toolbar when shifts, leave and the week change"`

---

### Task 6: The toolbar's buttons

**Files:**
- Create: `src/events/toolbarButtons.ts`
- Modify: `src/events/interactionCreate.ts` (route `namespace === "toolbar"`)
- Modify: `src/events/shiftButtons.ts` (extract the tier/staff/onboarding guard as `export async function staffForButton(client, config, interaction): Promise<StaffDoc | null>`, which answers the refusal or onboarding card itself and returns null; `handleShiftButton` uses it)
- Modify: `src/commands/stats.ts` (extract `export async function ownRingCard(client, config, staff, fallbackName): Promise<RenderedMessage>` from `showRings`'s self path)
- Modify: `src/commands/leave.ts` (extract `export async function openLeaveRequest(interaction: ChatInputCommandInteraction | ButtonInteraction, staff: StaffDoc): Promise<void>` and `openLeaveCancel(...)` with identical signatures, from the `request` and `cancel` branches; the command calls them)

**Interfaces:**
- Consumes: `staffForButton`, `ownRingCard`, `openLeaveRequest`, `openLeaveCancel`, `beginShift`, `finishShift`, `renderLeaderboard(client, config, staff, tier, "week", 0)`, `startLeaveEnd` (Task 7).
- Produces: `export async function handleToolbarButton(client, config, interaction: ButtonInteraction, action: string): Promise<void>`

Per action:
- `start`: `deferUpdate`, `beginShift`; on success send `result.card` without the ephemeral flag into the DM channel (the toolbar then moves beneath it); on refusal, ephemeral `followUp` with the card.
- `end`: `deferUpdate`, `finishShift(..., "manual")`; card sent into the DM the same way; `null` → ephemeral "You are not on shift right now."
- `stats`: ephemeral defer, `ownRingCard`.
- `leaderboard`: ephemeral defer, `renderLeaderboard` with the viewer's real tier and `"week"`.
- `leaveRequest` / `leaveCancel`: call the extracted openers before anything else touches the interaction (a modal cannot follow a defer).
- `leaveEnd`: `startLeaveEnd` (Task 7), ephemeral.
- Every action passes `staffForButton` first.

- [ ] **Step 1:** Do the three extractions; existing commands behave the same. `pnpm typecheck && pnpm test` PASS.
- [ ] **Step 2:** Implement `toolbarButtons.ts` and the route. `pnpm typecheck` clean.
- [ ] **Step 3: Commit** `git commit -m "Wire the DM toolbar's buttons to the commands they stand for"`

---

### Task 7: `/leave end` asks first

**Files:**
- Modify: `src/commands/leave.ts` (`end` branch shows the confirmation instead of ending)
- Modify: `src/events/leaveButtons.ts` (handle namespace `leaveReturn`: `go` and `keep`, each carrying the leave id)
- Modify: `src/events/interactionCreate.ts` (route `leaveReturn`)
- Modify: `src/render/cards.ts` (`export function leaveReturnConfirmCard(leaveId: string): RenderedMessage`)
- Test: `test/leaveCard.test.ts` (add)

**Interfaces:**
- Produces: `export async function startLeaveEnd(interaction: ChatInputCommandInteraction | ButtonInteraction, staff: StaffDoc): Promise<void>` in `commands/leave.ts`, used by the command and by Task 6.

Pinned copy, ephemeral, green (`COLOUR.approved`, 👋 as its title emoji per `noticeCard`):
```
End your leave now?
-# Your staff roles are given back straight away, and this week counts again if it was exempt.
[👋 End leave] (Success, leaveReturn:go:<id>)   [📆 Keep my leave] (Secondary, leaveReturn:keep:<id>)
```
- `go`: `deferUpdate`, re-read the leave (`activeLeaveFor`; must still be this member's and active, else update to "Your leave has already ended."), then `endLeave(client, config, active, { kind: "member" }, interaction.guildId)`. In a DM (`interaction.guildId === null`) update the confirmation to a short "Leave ended" notice, because the welcome back already arrived as a DM; elsewhere update it to the returned welcome card, as today.
- `keep`: update to "Your leave carries on." and no buttons.

- [ ] **Step 1: Write the failing test:**

```ts
it("asks before ending leave, with both choices carrying the leave", () => {
    const card = leaveReturnConfirmCard("abc");
    expect(textOf(card)).toContain("End your leave now?");
    expect(textOf(card)).toContain("given back straight away");
    expect(buttonIds(card)).toEqual(["leaveReturn:go:abc", "leaveReturn:keep:abc"]);
    expect(card.flags & MessageFlags.Ephemeral).toBeTruthy();
});
```
- [ ] **Step 2: Run** — FAIL. **Step 3:** Implement. **Step 4: Run** `pnpm typecheck && pnpm test` — PASS.
- [ ] **Step 5: Commit** `git commit -m "Ask before ending your own leave"`

---

### Task 8: The shift reminder points at the toolbar

**Files:**
- Modify: `src/render/shiftReminder.ts` (remove the action row; keep `SHIFT_START_BUTTON` exported, because reminders already in an inbox carry it and `fortnightReminder.ts` imports it)
- Test: `test/shiftReminder.test.ts` (add)

Pinned copy: the second paragraph becomes `If you are moderating, start a shift from the bar below and your messages count from now on.`

- [ ] **Step 1: Write the failing test:**

```ts
it("offers no button of its own and points at the toolbar", () => {
    const card = shiftReminderCard({ messages: 20, windowMinutes: 30, cooldownHours: 6, guildName: "Rainbow Isle", showingOffline: false });
    expect(buttonIds(card)).toEqual([]);
    expect(textOf(card)).toContain("start a shift from the bar below");
});
```
- [ ] **Step 2: Run** — FAIL. **Step 3:** Implement. **Step 4: Run** — PASS.
- [ ] **Step 5: Commit** `git commit -m "Point the shift reminder at the toolbar instead of its own button"`

---

### Task 9: Document and verify

**Files:**
- Modify: `CLAUDE.md` (new section **The DM toolbar**, in the file's voice: one per member, moved on any DM `MessageCreate` through the `DirectMessages` intent, never on a restart; edits refresh it; one ring because the three-ring image's middle ring is shift time; buttons run their commands' own paths; add `toolbar` and `leaveReturn` to the namespace list; add the intent to the client paragraph; the shift reminder no longer carries a button; `/leave end` confirms)

- [ ] **Step 1:** Write the section.
- [ ] **Step 2: Verify** `pnpm typecheck && pnpm test && pnpm build` — all PASS, output pasted into the hand-off.
- [ ] **Step 3: Commit and push** `git commit -m "Document the DM toolbar" && git push`
- [ ] **Step 4: Manual check on a real account, reported back:** first toolbar arrives silently; Start shift flips it red under the shift card; My stats is ephemeral; three quick DMs move it once; deleting it by hand brings it back on the next refresh; a restart moves nothing.
