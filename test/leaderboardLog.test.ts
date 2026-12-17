import { describe, expect, it } from "vitest";
import { rankByCount } from "../src/domain/participation.js";
import { DEPARTMENT_COLOUR } from "../src/render/theme.js";
import { leaderboardLogMessage, departmentLogContainer, type CountRowView } from "../src/render/leaderboardLog.js";

const row = (rank: number, label: string, count: number, extra: Partial<CountRowView> = {}): CountRowView => ({
    rank,
    label,
    count,
    figure: `${count} ticket${count === 1 ? "" : "s"}`,
    staffOfWeek: false,
    ...extra
});

const body = (section: Parameters<typeof departmentLogContainer>[0]) =>
    JSON.stringify(departmentLogContainer(section).toJSON());

describe("ranking a week's count", () => {
    it("puts the highest first and shares a rank on a tie, skipping the next", () => {
        const ranked = rankByCount([
            { name: "Kai", count: 2 },
            { name: "Ivy", count: 5 },
            { name: "Ari", count: 2 },
            { name: "Mo", count: 0 }
        ]);
        expect(ranked.map((entry) => [entry.name, entry.rank])).toEqual([
            ["Ivy", 1],
            ["Ari", 2],
            ["Kai", 2],
            ["Mo", 4]
        ]);
    });
});

describe("a department's section of the log", () => {
    it("lists everybody with their count, zeros included, and marks the holder but never a padlock", () => {
        const text = body({
            department: "community",
            counted: true,
            rows: [row(1, "Ivy", 5, { staffOfWeek: true }), row(2, "Kai", 2), row(3, "Mo", 0)]
        });
        expect(text).toContain("1. **Ivy** 🏆 5 tickets");
        expect(text).toContain("2. **Kai** 2 tickets");
        expect(text).not.toContain("🔒");
        expect(text).toContain("3. **Mo** 0 tickets");
        expect(text).toContain("sent at least one message in.");
        expect(text).toContain("3 tracked, 7 tickets between them");
    });

    it("says a quiet week once instead of listing everybody at zero", () => {
        const text = body({ department: "appeals", counted: true, rows: [row(1, "Mo", 0)] });
        expect(text).toContain("Nobody in Appeals took part in an appeal this week.");
        expect(text).not.toContain("**Mo**");
    });

    it("wears the department's own colour", () => {
        const accent = (department: "community" | "appeals") =>
            departmentLogContainer({ department, counted: true, rows: [] }).toJSON().accent_color;
        expect(accent("community")).toBe(DEPARTMENT_COLOUR.community);
        expect(accent("appeals")).toBe(DEPARTMENT_COLOUR.appeals);
    });

    it("says a count that is off is not counted, never a zero", () => {
        const text = body({ department: "appeals", counted: false, rows: [] });
        expect(text).toContain("_Not counted._");
    });

    it("never calls the figure handled or resolved by somebody", () => {
        const text = body({ department: "community", counted: true, rows: [row(1, "Ivy", 1)] });
        expect(text).not.toMatch(/handled|resolved/i);
    });
});

describe("the whole log with departments counted", () => {
    const mod = (rank: number, label: string, minutes: number, extra = {}) => ({
        rank,
        label,
        activityMinutes: minutes,
        target: 120,
        state: "green" as const,
        isViewer: false,
        onLeave: false,
        hidden: false,
        staffOfWeek: false,
        ...extra
    });
    const message = leaderboardLogMessage({
        title: "Weekly leaderboard",
        windowLabel: "Week of 7 Dec to 13 Dec",
        moderation: {
            rows: [mod(1, "Ashley", 1245), mod(2, "Jackson", 710, { hidden: true })],
            totalMinutes: 1955,
            footnote: "An Executive record."
        },
        departments: [
            { department: "community", counted: true, rows: [row(1, "Kai", 3)] },
            { department: "appeals", counted: false, rows: [] }
        ]
    });
    const json = message.components.map((component) => component.toJSON()) as Array<Record<string, unknown>>;

    it("says the title and week once, above the cards rather than inside Moderation's", () => {
        expect(json[0]).toMatchObject({ content: "## Weekly leaderboard\nWeek of 7 Dec to 13 Dec" });
        expect(JSON.stringify(json.slice(1))).not.toContain("Weekly leaderboard");
    });

    it("draws a card per department, each in its own colour", () => {
        expect(json.slice(1).map((card) => card.accent_color)).toEqual([
            DEPARTMENT_COLOUR.moderation,
            DEPARTMENT_COLOUR.community,
            DEPARTMENT_COLOUR.appeals
        ]);
    });

    it("gives every card the same shape: name, summary, divider, rows, footnote", () => {
        const shape = (card: Record<string, unknown>) =>
            (card.components as Array<{ type: number }>).map((part) => part.type);
        const [moderation, community] = json.slice(1);
        expect(shape(moderation)).toEqual(shape(community));
        expect(JSON.stringify(moderation)).toContain("2 tracked, ");
        expect(JSON.stringify(moderation)).toContain("2. **Jackson** 🔒 710 min");
        expect(JSON.stringify(community)).toContain("1 tracked, 3 tickets between them");
    });
});
