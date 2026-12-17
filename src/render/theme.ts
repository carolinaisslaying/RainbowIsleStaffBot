/**
 * Shared colour language.
 *
 * Every card takes its accent from this list rather than picking a colour at
 * the call site, so the stripe down the left edge is readable on its own:
 * violet for a member's own data, gold for standings, amber for anything
 * awaiting a decision, red for a decision that went against them.
 *
 * Colour never carries meaning alone. Each of these pairs with wording or a
 * figure that says the same thing.
 */
/**
 * Each department's own colour, taken from its shield emoji: Moderation red,
 * Community yellow, Appeals green. Kept out of COLOUR on purpose. Those are
 * states and each carries a mark; these say whose figures a section holds,
 * and appear only on the leaderboard log's Community and Appeals sections,
 * where green means Appeals and not approved. Moderation's minutes keep the
 * standings gold, because red on a ranking reads as everybody below target.
 */
export const DEPARTMENT_COLOUR = {
    moderation: 0xf23f3f,
    community: 0xf5f949,
    appeals: 0x66f948
} as const;

export const COLOUR = {
    /** Personal data: rings, exports, timezone. */
    personal: 0x9d7cff,
    /** Standings and comparisons. */
    standings: 0xf0b232,
    /** Shift running, member available. */
    onShift: 0x32d74b,
    /** Shift paused. */
    away: 0xff9f0a,
    /** Waiting on a human decision. */
    pending: 0xff9f0a,
    /** Approved, restored, resolved. */
    approved: 0x32d74b,
    /** Declined, warned, below threshold. */
    adverse: 0xff453a,
    /** Finished and filed, no action left. */
    settled: 0x8e8e93,
    /**
     * Running right now, and will end by itself. Active leave, which is neither
     * a decision awaiting a human nor an outcome: it is a state the member is
     * in. Blue rather than another amber so it cannot be mistaken for pending.
     */
    inProgress: 0x0a84ff,
    /**
     * Leave being asked for: a request waiting on an Executive, and the
     * member's own request and confirmation cards. Its own colour rather than
     * amber, because amber is the fortnight review's and a leave request is a
     * different kind of waiting. Pink so it sits apart from declined red,
     * active-leave blue and the violet on personal cards.
     */
    leave: 0xfa89e2,
    /** Reports and analysis. */
    report: 0x40c8e0,
    /** Configuration and administration. */
    admin: 0x5865f2,
    /** Something to celebrate. */
    milestone: 0xffd60a,

    /**
     * The conduct ladder, and the one place colour means severity rather than
     * state.
     *
     * Everywhere else in this bot the accent says what a card is waiting on.
     * A warning card is the deliberate exception: the rung is the thing a
     * reader must not miss while scrolling, and state is something they can
     * read. It earned the exception — two rungs drawn identically were
     * indistinguishable until somebody looked closely, which is the opposite
     * of what a disciplinary record should do.
     *
     * The values are the palette's existing gold and red rather than new ones:
     * they are already tuned against Discord's dark background, and this red
     * is the same one used for `adverse`. Named separately so the intent is
     * explicit even though the value is shared.
     */
    caution: 0xf0b232,
    misconduct: 0xff453a,
    /**
     * An activity warning. Outside the ladder on purpose: the bot computed the
     * figure behind it and nobody judged its severity, so it takes neither
     * rung's colour. Slate rather than red, which it used to share with
     * Misconduct on the log card, and bluer than the grey that means finished.
     */
    activityWarning: 0x6f86a8,
    /**
     * Staff of the Week. Mint: not amber, which is the fortnight review's; not
     * red; and not the gold that standings and the Caution rung already share.
     */
    staffOfWeek: 0x66d4cf,
    /**
     * `/callmod`, posted in the community server when somebody calls
     * moderators. A hotter red than `adverse`, because it is an alarm to a
     * channel rather than a refusal to one person.
     */
    callMod: 0xff2d30
} as const;

/**
 * The fonts the runtime image installs, in preference order.
 *
 * Inter first: the rings are drawn in Apple's idiom, and Apple's numerals are
 * half of why that idiom reads the way it does. DejaVu stays behind it so a
 * build without Inter renders text rather than nothing.
 */
export const FONT_STACK = "Inter, DejaVu Sans, sans-serif";

/**
 * The surface vocabulary.
 *
 * Apple's material is a property of the *container*, not of the contents. The
 * rings on a Watch face are flat, vivid and sit on black; what is made of glass
 * is the panel they sit in. An earlier pass had this backwards and built each
 * ring out of nine concentric strokes: track, two rims, filament, inner edge,
 * sheen, three halo layers. At three rings that is twenty-seven concentric
 * circles, and it reads as a camera lens rather than as a Watch.
 *
 * The panel is near black, and deliberately much darker than the Discord
 * container behind it, which is about #2b2d31 in dark mode. That is the fix for
 * the card reading as a box inside a box: the old panel sat a few percent off
 * its surround with a faint border, which looks like a mistake. A panel this
 * much darker reads as a screen inset into the card on purpose, and it is what
 * lets the ring colours be as saturated as they are on a Watch.
 */
export const SURFACE = {
    /** Panel ground. Near black, with a barely there lift towards the top. */
    panelTop: "#191a1f",
    panelBottom: "#0d0e11",
    /** The specular sheet over the upper part of the panel. Glass, in one value. */
    sheen: 0.055,
    /** The rim, brighter where the pane turns towards the light. */
    rimTop: 0.13,
    rimBottom: 0.04,
    /** How much of its own colour a ring lends the panel behind it. */
    washMax: 0.16,
    /** An unlit track: the ring's own colour, dimmed, never grey and never white. */
    trackAlpha: 0.19,
    text: "#f2f3f5",
    textMuted: "#9b9ea6",
    /** Rails under the legend rows. */
    rail: "rgba(255,255,255,0.08)"
} as const;
