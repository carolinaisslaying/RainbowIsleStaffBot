import { ButtonStyle, MessageFlags } from "discord.js";
import { describe, expect, it } from "vitest";
import type { RingState } from "../src/db/types.js";
import type { ToolbarButtonId, ToolbarView } from "../src/domain/toolbar.js";
import {
    isToolbarCustomId,
    renderToolbarRing,
    toolbarButtonId,
    toolbarCard,
    toolbarRingSvg
} from "../src/render/toolbar.js";

const r = (minutes: number, target: number, state: RingState = "amber") => ({
    minutes,
    target,
    state,
    exempt: false
});

const fontSizeOf = (svg: string): number => Number(/font-size="([\d.]+)"[^>]*>\d+%</.exec(svg)?.[1]);

const view = (buttons: ToolbarButtonId[] = ["start"]): ToolbarView => ({
    accent: "settled",
    heading: "Off shift",
    lines: ["First line", "Second line"],
    ring: r(10, 120),
    buttons
});

// eslint-disable-next-line @typescript-eslint/no-explicit-any
const json = (card: ReturnType<typeof toolbarCard>): any => card.components.map((c) => (c as any).toJSON());

function buttonsOf(card: ReturnType<typeof toolbarCard>) {
    const container = json(card)[0];
    const row = container.components.find((c: { type: number }) => c.type === 1);
    return row.components.map((b: { custom_id: string; label: string; emoji: { name: string }; style: number }) => ({
        id: b.custom_id,
        label: b.label,
        emoji: b.emoji.name,
        style: b.style
    }));
}

function headingOf(card: ReturnType<typeof toolbarCard>): string {
    const section = json(card)[0].components.find((c: { type: number }) => c.type === 9);
    return section.components[0].content.split("\n")[0];
}

describe("toolbar ring", () => {
    it("never reads 100% while a minute short", () => expect(toolbarRingSvg(r(119, 120))).toContain(">99%<"));
    it("laps past the target", () => {
        const svg = toolbarRingSvg(r(134, 120, "green"));
        expect(svg).toContain(">112%<");
        expect(svg).toContain('class="ring-overlay"');
    });
    it("draws a bare track at zero", () => {
        const svg = toolbarRingSvg(r(0, 120));
        expect(svg.match(/ring-track/g)).toHaveLength(1);
        expect(svg).not.toContain("ring-progress");
        expect(svg).toContain(">0%<");
    });
    it("shrinks three digits", () =>
        expect(fontSizeOf(toolbarRingSvg(r(134, 120, "green")))).toBeLessThan(
            fontSizeOf(toolbarRingSvg(r(70, 120)))
        ));
    it("says exempt on an exempt week", () => {
        const svg = toolbarRingSvg({ minutes: 0, target: 120, state: "leave", exempt: true });
        expect(svg).toContain(">exempt<");
        expect(svg).not.toContain("ring-progress");
    });
    it("draws exempt grey whatever the state says", () => {
        const svg = toolbarRingSvg({ minutes: 0, target: 120, state: "red", exempt: true });
        expect(svg).not.toContain("#ff453a");
    });
    it("rasterises and caches", () => {
        const a = renderToolbarRing(r(70, 120));
        expect(a.subarray(1, 4).toString()).toBe("PNG");
        expect(renderToolbarRing(r(70, 120))).toBe(a);
    });
});

describe("toolbar card", () => {
    it("sends silently and draws each button with its mark", () => {
        const card = toolbarCard(view(["end", "stats", "leaderboard", "leaveRequest"]));
        expect(card.flags & MessageFlags.SuppressNotifications).toBeTruthy();
        expect(card.flags & MessageFlags.IsComponentsV2).toBeTruthy();
        expect(buttonsOf(card)).toEqual([
            { id: "toolbar:end", label: "End shift", emoji: "⏹️", style: ButtonStyle.Danger },
            { id: "toolbar:stats", label: "My stats", emoji: "📊", style: ButtonStyle.Secondary },
            { id: "toolbar:leaderboard", label: "Leaderboard", emoji: "📈", style: ButtonStyle.Secondary },
            { id: "toolbar:leaveRequest", label: "Request leave", emoji: "📆", style: ButtonStyle.Secondary }
        ]);
    });
    it("draws the remaining buttons", () => {
        expect(buttonsOf(toolbarCard(view(["start", "leaveCancel", "leaveEnd"])))).toEqual([
            { id: "toolbar:start", label: "Start shift", emoji: "▶️", style: ButtonStyle.Success },
            { id: "toolbar:leaveCancel", label: "Cancel leave", emoji: "📆", style: ButtonStyle.Secondary },
            { id: "toolbar:leaveEnd", label: "End leave early", emoji: "👋", style: ButtonStyle.Secondary }
        ]);
    });
    it("puts no emoji in the heading", () => expect(headingOf(toolbarCard(view()))).toBe("### Off shift"));
    it("carries the ring as the thumbnail and the lines as subtext", () => {
        const card = toolbarCard(view());
        const section = json(card)[0].components.find((c: { type: number }) => c.type === 9);
        expect(section.accessory.media.url).toBe("attachment://toolbar-ring.png");
        expect(section.components[0].content).toBe("### Off shift\n-# First line\n-# Second line");
        expect(card.files[0]?.name).toBe("toolbar-ring.png");
    });
    it("owns its custom ids", () => {
        expect(toolbarButtonId("stats")).toBe("toolbar:stats");
        expect(isToolbarCustomId("toolbar:stats")).toBe(true);
        expect(isToolbarCustomId("shift:start")).toBe(false);
    });
});
