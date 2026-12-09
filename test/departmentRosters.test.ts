import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { describe, expect, it } from "vitest";

/**
 * Community and Appeals staff have records and no minutes. A reader of the
 * whole team that feeds anything about minutes would assess them at zero and
 * put them on the leaderboard at zero, the same failure a bot's record once
 * caused. So `listActiveStaff` is only for the paths that are about everybody,
 * and everything else asks `listModerationStaff`.
 */
const ROOT = join(import.meta.dirname, "..", "src");

function sources(dir: string): string[] {
    return readdirSync(dir).flatMap((name) => {
        const path = join(dir, name);
        if (statSync(path).isDirectory()) return sources(path);
        return path.endsWith(".ts") ? [path] : [];
    });
}

const FILES = sources(ROOT).map((path) => ({
    path: relative(ROOT, path).replaceAll("\\", "/"),
    text: readFileSync(path, "utf8")
}));

/** Everybody on the team: the toolbar (leave alone for Community), Staff of the Week, and finding Executives. */
const WHOLE_TEAM = new Set([
    "domain/staff.ts",
    "jobs/weeklyRollup.ts",
    "services/toolbarService.ts",
    "services/sotwContext.ts",
    "services/sotwNotices.ts"
]);

describe("rosters", () => {
    it("reads the whole team only where the whole team is meant", () => {
        const callers = FILES.filter((file) => /\blistActiveStaff\b/.test(file.text)).map((file) => file.path);
        for (const path of callers) expect(WHOLE_TEAM, path).toContain(path);
    });
});

/**
 * A Lead of Community is Lead tier, which is what lets them past the
 * dispatcher. Every place that hands a Lead more than staff see has to say
 * which department's Lead, or a Community Leader reads Moderation's hidden rows.
 */
const SCOPED_ELSEWHERE = new Set([
    // Followed by leadReaches against the member's own departments.
    "commands/warnings.ts",
    "commands/leave.ts"
]);

describe("Lead scope", () => {
    it("gives every Lead check a department", () => {
        for (const file of FILES) {
            if (file.path === "domain/permissions.ts") continue;
            file.text.split("\n").forEach((line, index) => {
                if (!line.includes("isLeadOrAbove(")) return;
                if (SCOPED_ELSEWHERE.has(file.path)) {
                    expect(file.text, file.path).toContain("leadReaches(");
                    return;
                }
                // The caller scopes its tier before use, or scopes it in place.
                const scoped = line.includes("scopeTier(") || /tier = scopeTier\(/.test(file.text);
                expect(scoped, `${file.path}:${index + 1}`).toBe(true);
            });
        }
    });
});
