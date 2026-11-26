import type { RingState } from "../db/types.js";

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
    /** Activity minutes this week. */
    minutes: number;
    /** weeklyTargetMinutes plus what was carried. */
    target: number;
    carried: number;
    /** config.weeklyTargetMinutes */
    weeklyTarget: number;
    /** From weekTargetFor, on the carried target. */
    state: RingState;
}

export type ToolbarButtonId =
    | "start"
    | "end"
    | "stats"
    | "leaderboard"
    | "leaveRequest"
    | "leaveCancel"
    | "leaveEnd";

/** The renderer maps each key to a COLOUR value. */
export type ToolbarAccent = "onShift" | "away" | "settled" | "inProgress";

export interface ToolbarView {
    accent: ToolbarAccent;
    /** No emoji. */
    heading: string;
    /** Drawn as subtext, in order. */
    lines: string[];
    ring: { minutes: number; target: number; state: RingState; exempt: boolean };
    buttons: ToolbarButtonId[];
}

const stamp = (date: Date, style: "t" | "D"): string => `<t:${Math.floor(date.getTime() / 1000)}:${style}>`;

export function toolbarView(input: ToolbarInput): ToolbarView {
    const { shift, leave, minutes, target, carried, weeklyTarget, state } = input;

    if (leave.kind === "active") {
        const lines = [
            leave.weekExempt
                ? "This week is exempt from activity requirements"
                : `This week still counts: ${minutes} of ${target} activity minutes`,
            "Your staff roles are given back when your leave ends"
        ];
        if (leave.extensionTo) {
            lines.push(`Extension to ${stamp(leave.extensionTo, "D")}, waiting on an Executive`);
        }
        return {
            accent: "inProgress",
            heading: `On leave until ${stamp(leave.until, "D")}`,
            lines,
            ring: { minutes, target, state, exempt: leave.weekExempt },
            buttons: ["leaveEnd", "stats", "leaderboard"]
        };
    }

    let accent: ToolbarAccent;
    let heading: string;
    if (shift.kind === "on") {
        accent = "onShift";
        heading = `On shift since ${stamp(shift.since, "t")}`;
    } else if (shift.kind === "away") {
        accent = "away";
        heading = `Away since ${stamp(shift.since, "t")}`;
    } else {
        accent = "settled";
        heading = "Off shift";
    }

    const lines = [`${minutes} of ${target} activity minutes this week`];
    if (carried > 0) lines.push(`${weeklyTarget} for this week, plus ${carried} left over from last week`);
    if (shift.kind === "away") {
        lines.push(`Your shift ends itself at ${stamp(shift.endsAt, "t")} unless you become active again`);
    }
    if (leave.kind === "requested") lines.push(`Leave from ${stamp(leave.from, "D")}, waiting on an Executive`);
    if (leave.kind === "approved") lines.push(`Leave from ${stamp(leave.from, "D")}, approved`);

    const buttons: ToolbarButtonId[] = [
        shift.kind === "off" ? "start" : "end",
        "stats",
        "leaderboard",
        leave.kind === "requested" || leave.kind === "approved" ? "leaveCancel" : "leaveRequest"
    ];

    return { accent, heading, lines, ring: { minutes, target, state, exempt: false }, buttons };
}

/** Stable key of everything the card draws; equal keys need no edit. */
export function toolbarKey(view: ToolbarView): string {
    return JSON.stringify([view.accent, view.heading, view.lines, view.ring, view.buttons]);
}
