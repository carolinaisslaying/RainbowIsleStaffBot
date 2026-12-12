import { describe, expect, it } from "vitest";
import {
    countLabel,
    countingEnabled,
    creditable,
    creditableByRoles,
    lastWeekSummary,
    participationCutoff,
    participationDepartment,
    PARTICIPATION_KEEP_WEEKS,
    tookPartLine
} from "../src/domain/participation.js";

const config = {
    publicGuildId: "public",
    appealsGuildId: "appeals",
    ticketCategoryId: "tickets",
    communityTicketPrefixes: ["event-", "partner-"],
    appealsCategoryIds: ["open-appeals", "late-appeals"],
    communityDepartmentRole: "community-role",
    appealsDepartmentRole: "appeals-role"
};

const inPublic = (channelName: string, categoryId: string | null = "tickets") =>
    participationDepartment(config, { guildId: "public", categoryId, channelName });

const since = new Date("2026-11-01T00:00:00Z");
const member = (...departments: ("moderation" | "community" | "appeals")[]) => ({
    active: true,
    departments: departments.map((department) => ({ department, since }))
});

describe("which channels count", () => {
    it("credits Community for a ticket whose name starts with a Community prefix", () => {
        expect(inPublic("event-ruby-0042")).toBe("community");
        expect(inPublic("Partner-kai")).toBe("community");
    });

    it("ignores a ticket in the same category under a Moderation prefix", () => {
        expect(inPublic("report-0042")).toBeNull();
        expect(inPublic("ban-appeal-0042")).toBeNull();
    });

    it("ignores a Community prefix outside the ticket category", () => {
        expect(inPublic("event-chat", "general")).toBeNull();
        expect(inPublic("event-chat", null)).toBeNull();
    });

    it("decides on the name as it stands when the message arrives", () => {
        // Renamed on close: nothing after the rename counts.
        expect(inPublic("closed-0042")).toBeNull();
        // Renamed into a Community prefix: counts from the rename on. Earlier
        // rows are never taken back, because nothing re-checks them.
        expect(inPublic("ticket-0042")).toBeNull();
        expect(inPublic("event-0042")).toBe("community");
    });

    it("credits Appeals for any channel under an appeals category, whatever its name", () => {
        const at = (categoryId: string, channelName: string) =>
            participationDepartment(config, { guildId: "appeals", categoryId, channelName });
        expect(at("open-appeals", "anything-at-all")).toBe("appeals");
        expect(at("late-appeals", "x")).toBe("appeals");
        expect(at("lobby", "appeal-0042")).toBeNull();
    });

    it("never credits the staff server or an unknown guild", () => {
        expect(participationDepartment(config, { guildId: "staff", categoryId: "tickets", channelName: "event-1" })).toBeNull();
        expect(participationDepartment(config, { guildId: null, categoryId: "tickets", channelName: "event-1" })).toBeNull();
    });
});

describe("a count that is off", () => {
    it("is off while any key it needs is empty", () => {
        expect(countingEnabled(config, "community")).toBe(true);
        expect(countingEnabled({ ...config, communityTicketPrefixes: [] }, "community")).toBe(false);
        expect(countingEnabled({ ...config, ticketCategoryId: "" }, "community")).toBe(false);
        expect(countingEnabled({ ...config, communityDepartmentRole: "" }, "community")).toBe(false);
        expect(countingEnabled({ ...config, appealsCategoryIds: [] }, "appeals")).toBe(false);
        expect(countingEnabled({ ...config, appealsGuildId: "" }, "appeals")).toBe(false);
    });

    it("credits nothing while off", () => {
        const off = { ...config, communityTicketPrefixes: [] };
        expect(participationDepartment(off, { guildId: "public", categoryId: "tickets", channelName: "event-1" })).toBeNull();
    });

    it("reads as not counted on the confirmation, never as a zero", () => {
        const line = lastWeekSummary({
            moderationMinutes: null,
            target: 120,
            counts: [{ department: "community", count: null }]
        });
        expect(line).toContain("Community tickets not counted");
        expect(line).not.toContain("0 ");
        expect(line).not.toContain("minimum");
    });
});

describe("who is credited", () => {
    it("credits somebody in the department", () => {
        expect(creditable(member("community"), "community")).toBe(true);
        expect(creditable(member("moderation", "community"), "community")).toBe(true);
    });

    it("does not credit a moderator who is not in Community", () => {
        expect(creditable(member("moderation"), "community")).toBe(false);
        // A record from before departments reads as Moderation alone.
        expect(creditable({ active: true }, "community")).toBe(false);
    });

    it("does not credit somebody no longer on the team, or whose department has closed", () => {
        expect(creditable({ ...member("community"), active: false }, "community")).toBe(false);
        expect(
            creditable(
                { active: true, departments: [{ department: "appeals", since, until: new Date("2026-11-20T00:00:00Z") }] },
                "appeals"
            )
        ).toBe(false);
    });
});

describe("wording", () => {
    it("counts tickets and appeals with the right plural", () => {
        expect(countLabel("community", 1)).toBe("1 ticket");
        expect(countLabel("community", 11)).toBe("11 tickets");
        expect(countLabel("appeals", 1)).toBe("1 appeal");
        expect(tookPartLine("community", 6)).toBe("took part in 6 Community tickets");
    });

    it("gives a moderator in Community both figures, and the minimum note", () => {
        const line = lastWeekSummary({
            moderationMinutes: 96,
            target: 120,
            counts: [{ department: "community", count: 6 }]
        });
        expect(line).toBe(
            "-# Last week: 96 of 120 minutes; took part in 6 Community tickets. They do not need to meet the " +
                "minimum to be picked. The bot tells them when the week starts."
        );
    });
});

describe("pruning", () => {
    it("keeps twelve weeks of rows", () => {
        const week = new Date("2026-12-07T11:00:00Z");
        expect(PARTICIPATION_KEEP_WEEKS).toBe(12);
        expect(week.getTime() - participationCutoff(week).getTime()).toBe(12 * 7 * 86_400_000);
    });
});

describe("emoji prefixes", () => {
    const emoji = { ...config, communityTicketPrefixes: ["\u{1F3DD}\uFE0F", "\u2754"] };
    const name = (channelName: string) =>
        participationDepartment(emoji, { guildId: "public", categoryId: "tickets", channelName });

    it("matches a real ticket name under the configured prefix", () => {
        expect(name("\u2754\u3022other\u30224184")).toBe("community");
    });

    it("ignores the invisible variation selector on either side", () => {
        expect(name("\u{1F3DD}\u3022event\u30220042")).toBe("community");
        expect(name("\u2754\uFE0F\u3022other\u30224184")).toBe("community");
    });

    it("never treats a prefix that is only a selector as matching everything", () => {
        const blank = { ...config, communityTicketPrefixes: ["\uFE0F"] };
        expect(participationDepartment(blank, { guildId: "public", categoryId: "tickets", channelName: "report-1" })).toBeNull();
    });
});

describe("credit by roles", () => {
    it("credits somebody whose roles put them in the department, whatever the record says", () => {
        expect(creditableByRoles({ tier: "staff", departments: new Set(["moderation", "community"]) }, "community")).toBe(true);
    });

    it("credits nobody outside the department or off the team", () => {
        expect(creditableByRoles({ tier: "staff", departments: new Set(["moderation"]) }, "community")).toBe(false);
        expect(creditableByRoles({ tier: "none", departments: new Set(["community"]) }, "community")).toBe(false);
    });
});
