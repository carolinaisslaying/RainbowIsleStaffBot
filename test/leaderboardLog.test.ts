import { describe, expect, it } from "vitest";
import { rankByCount } from "../src/domain/participation.js";
import { departmentLogContainer, type CountRowView } from "../src/render/leaderboardLog.js";

const row = (rank: number, label: string, count: number, extra: Partial<CountRowView> = {}): CountRowView => ({
    rank,
    label,
    count,
    figure: `${count} ticket${count === 1 ? "" : "s"}`,
    hidden: false,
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
    it("lists everybody with their count, zeros included, and marks hidden and the holder", () => {
        const text = body({
            department: "community",
            counted: true,
            rows: [row(1, "Ivy", 5, { staffOfWeek: true }), row(2, "Kai", 2, { hidden: true }), row(3, "Mo", 0)]
        });
        expect(text).toContain("1. **Ivy** 🏆 5 tickets");
        expect(text).toContain("2. **Kai** 🔒 2 tickets");
        expect(text).toContain("3. **Mo** 0 tickets");
        expect(text).toContain("took part in");
    });

    it("says a quiet week once instead of listing everybody at zero", () => {
        const text = body({ department: "appeals", counted: true, rows: [row(1, "Mo", 0)] });
        expect(text).toContain("Nobody in Appeals took part in an appeal this week.");
        expect(text).not.toContain("**Mo**");
    });

    it("says a count that is off is not counted, never a zero", () => {
        const text = body({ department: "appeals", counted: false, rows: [] });
        expect(text).toContain("_Not counted._");
    });

    it("never calls the figure handled or resolved by somebody", () => {
        const text = body({ department: "community", counted: true, rows: [row(1, "Ivy", 1)] });
        expect(text).not.toMatch(/handled/i);
        expect(text).toContain("not who resolved it");
    });
});
