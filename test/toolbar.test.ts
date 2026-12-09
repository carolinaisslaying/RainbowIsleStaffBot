import { describe, expect, it } from "vitest";
import {
    toolbarKey,
    toolbarView,
    type ToolbarInput,
    type ToolbarShift
} from "../src/domain/toolbar.js";

const at = (iso: string): Date => new Date(iso);

const base: ToolbarInput = {
    shift: { kind: "off" },
    leave: { kind: "none" },
    minutes: 70,
    target: 120,
    carried: 0,
    weeklyTarget: 120,
    state: "amber"
};

const shifts: ToolbarShift[] = [
    { kind: "off" },
    { kind: "on", since: at("2026-11-23T01:02:00Z") },
    { kind: "away", since: at("2026-11-23T01:02:00Z"), endsAt: at("2026-11-23T02:02:00Z") }
];

describe("toolbarView shift states", () => {
    it("off shift is settled, offers start", () => {
        const view = toolbarView(base);
        expect(view.accent).toBe("settled");
        expect(view.heading).toBe("Off shift");
        expect(view.lines).toEqual(["70 of 120 activity minutes this week"]);
        expect(view.buttons).toEqual(["start", "stats", "leaderboard", "leaveRequest"]);
        expect(view.ring).toEqual({ minutes: 70, target: 120, state: "amber", exempt: false });
    });

    it("on shift names the time and offers end", () => {
        const view = toolbarView({ ...base, shift: shifts[1]! });
        expect(view.accent).toBe("onShift");
        expect(view.heading).toBe("On shift since <t:1795395720:t>");
        expect(view.buttons).toEqual(["end", "stats", "leaderboard", "leaveRequest"]);
    });

    it("away says when the shift ends itself, after the minutes lines", () => {
        const view = toolbarView({ ...base, shift: shifts[2]!, carried: 40, target: 160 });
        expect(view.accent).toBe("away");
        expect(view.heading).toBe("Away since <t:1795395720:t>");
        expect(view.lines).toEqual([
            "70 of 160 activity minutes this week",
            "120 for this week, plus 40 left over from last week",
            "Your shift ends itself at <t:1795399320:t> unless you become active again"
        ]);
        expect(view.buttons[0]).toBe("end");
    });
});

describe("toolbarView leave", () => {
    it("requested leave is added last, with cancel instead of request", () => {
        const view = toolbarView({ ...base, leave: { kind: "requested", from: at("2026-11-30T11:00:00Z") } });
        expect(view.lines.at(-1)).toBe("Leave from <t:1796036400:D>, waiting on an Executive");
        expect(view.buttons).toEqual(["start", "stats", "leaderboard", "leaveCancel"]);
    });

    it("on shift with leave approved shows both, four buttons", () => {
        const view = toolbarView({
            ...base,
            shift: { kind: "on", since: at("2026-11-23T01:02:00Z") },
            leave: { kind: "approved", from: at("2026-11-30T11:00:00Z") }
        });
        expect(view.heading).toBe("On shift since <t:1795395720:t>");
        expect(view.lines.at(-1)).toBe("Leave from <t:1796036400:D>, approved");
        expect(view.buttons).toEqual(["end", "stats", "leaderboard", "leaveCancel"]);
    });

    it("active leave on an exempt week wins over the shift", () => {
        const view = toolbarView({
            ...base,
            shift: shifts[1]!,
            state: "leave",
            leave: { kind: "active", until: at("2026-11-30T11:00:00Z"), weekExempt: true, extensionTo: null }
        });
        expect(view.accent).toBe("inProgress");
        expect(view.heading).toBe("On leave until <t:1796036400:D>");
        expect(view.lines).toEqual([
            "This week is exempt from activity requirements",
            "Your staff roles are given back when your leave ends"
        ]);
        expect(view.ring.exempt).toBe(true);
        expect(view.buttons).toEqual(["leaveEnd", "stats", "leaderboard"]);
    });

    it("active leave on a counting week shows the figure, and a pending extension last", () => {
        const view = toolbarView({
            ...base,
            leave: {
                kind: "active",
                until: at("2026-11-30T11:00:00Z"),
                weekExempt: false,
                extensionTo: at("2026-12-07T11:00:00Z")
            }
        });
        expect(view.lines[0]).toBe("This week still counts: 70 of 120 activity minutes");
        expect(view.lines[1]).toBe("Your staff roles are given back when your leave ends");
        expect(view.lines[2]).toBe("Extension to <t:1796641200:D>, waiting on an Executive");
        expect(view.ring.exempt).toBe(false);
    });
});

describe("toolbarView carry and copy", () => {
    it("week B carries: 130 of 160 is amber and says where the 40 came from", () => {
        const view = toolbarView({ ...base, minutes: 130, target: 160, carried: 40, state: "amber" });
        expect(view.lines.slice(0, 2)).toEqual([
            "130 of 160 activity minutes this week",
            "120 for this week, plus 40 left over from last week"
        ]);
        expect(view.ring).toEqual({ minutes: 130, target: 160, state: "amber", exempt: false });
    });

    it("never mentions shift length", () => {
        for (const shift of shifts) {
            expect(toolbarView({ ...base, shift }).lines.join(" ")).not.toMatch(/\bh\b|hour|min so far/);
        }
    });
});

describe("toolbarKey", () => {
    it("keys change with the figure and not otherwise", () => {
        expect(toolbarKey(toolbarView(base))).toBe(toolbarKey(toolbarView({ ...base })));
        expect(toolbarKey(toolbarView(base))).not.toBe(toolbarKey(toolbarView({ ...base, minutes: 71 })));
    });
});

describe("toolbarView outside Moderation", () => {
    it("is leave alone: no ring, no shift, no stats", () => {
        const view = toolbarView({ ...base, moderator: false });
        expect(view.ring).toBeNull();
        expect(view.heading).toBe("Your leave");
        expect(view.buttons).toEqual(["leaveRequest"]);
    });

    it("offers ending leave early while it runs", () => {
        const view = toolbarView({
            ...base,
            moderator: false,
            leave: { kind: "active", until: at("2026-12-01T00:00:00Z"), weekExempt: true, extensionTo: null }
        });
        expect(view.buttons).toEqual(["leaveEnd"]);
        expect(view.ring).toBeNull();
        expect(view.lines.join(" ")).not.toContain("activity");
    });

    it("offers cancelling a request", () => {
        const view = toolbarView({ ...base, moderator: false, leave: { kind: "requested", from: at("2026-12-01T00:00:00Z") } });
        expect(view.buttons).toEqual(["leaveCancel"]);
    });
});
