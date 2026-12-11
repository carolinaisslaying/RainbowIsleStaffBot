import type { GuildMember } from "discord.js";
import { describe, expect, it } from "vitest";
import { DEFAULT_CONFIG } from "../src/config/guildConfig.js";
import { effectiveMembership, membershipOf } from "../src/domain/permissions.js";
import {
    departmentClosedSpans,
    departmentsPermit,
    leadReaches,
    openDepartmentFilter,
    openDepartments,
    reconcileDepartmentSpans,
    recordedDepartments,
    scopeDepartments,
    scopeTier,
    teamsPhrase,
    type Department
} from "../src/domain/departments.js";

const config = {
    ...DEFAULT_CONFIG,
    moderationDepartmentRole: "mod",
    communityDepartmentRole: "com",
    appealsDepartmentRole: "app",
    moderationLeadRoles: ["modlead"],
    communityLeadRoles: ["comlead"],
    appealsLeadRoles: ["applead"],
    executiveRoles: ["exec"]
};

function member(roles: string[], bot = false): GuildMember {
    return {
        user: { bot },
        roles: { cache: new Map(roles.map((role) => [role, {}])) }
    } as unknown as GuildMember;
}

const set = (...departments: Department[]) => new Set(departments);
const at = (iso: string) => new Date(iso);

describe("membershipOf", () => {
    it("reads a moderator exactly as tierOf always did", () => {
        const membership = membershipOf(member(["mod"]), config);
        expect(membership.tier).toBe("staff");
        expect([...membership.departments]).toEqual(["moderation"]);
        expect(membership.leads.size).toBe(0);
    });

    it("makes a Community member staff without making them a moderator", () => {
        const membership = membershipOf(member(["com"]), config);
        expect(membership.tier).toBe("staff");
        expect([...membership.departments]).toEqual(["community"]);
    });

    it("keeps somebody in two departments as one member in both", () => {
        const membership = membershipOf(member(["mod", "app"]), config);
        expect(membership.tier).toBe("staff");
        expect([...membership.departments].sort()).toEqual(["appeals", "moderation"]);
    });

    it("makes a lead of one department a Lead, scoped to that department", () => {
        const membership = membershipOf(member(["com", "comlead"]), config);
        expect(membership.tier).toBe("lead");
        expect([...membership.leads]).toEqual(["community"]);
    });

    it("puts a Lead in the department they lead, with or without its base role", () => {
        const membership = membershipOf(member(["modlead"]), config);
        expect(membership.tier).toBe("lead");
        expect([...membership.departments]).toEqual(["moderation"]);
    });

    it("gives no Lead to a department the bot does not know", () => {
        const membership = membershipOf(member(["comlead"]), { ...config, communityDepartmentRole: "" });
        expect(membership.tier).toBe("none");
        expect(membership.leads.size).toBe(0);
    });

    it("keeps an Executive an Executive whatever else they hold", () => {
        expect(membershipOf(member(["exec", "com"]), config).tier).toBe("executive");
        expect(membershipOf(member(["exec"]), config).tier).toBe("executive");
    });

    it("never makes a bot staff", () => {
        const membership = membershipOf(member(["mod", "com", "comlead", "exec"], true), config);
        expect(membership.tier).toBe("none");
        expect(membership.departments.size).toBe(0);
    });

    it("treats an unset department as not existing", () => {
        const membership = membershipOf(member(["com"]), { ...config, communityDepartmentRole: "" });
        expect(membership.tier).toBe("none");
    });

    it("reads somebody on leave from their record, and never lends them a Lead's reach", () => {
        const roles = membershipOf(member([]), config);
        const record = { departments: [{ department: "community" as const, since: at("2026-01-01T00:00:00Z") }] };
        const effective = effectiveMembership(roles, "staff", record);
        expect([...effective.departments]).toEqual(["community"]);
        expect(effective.leads.size).toBe(0);
    });
});

describe("scopeDepartments", () => {
    it("is the open departments while there are any", () => {
        const record = {
            departments: [
                { department: "community" as const, since: at("2026-01-01T00:00:00Z"), until: null },
                { department: "moderation" as const, since: at("2026-01-01T00:00:00Z"), until: at("2026-03-01T00:00:00Z") }
            ]
        };
        expect([...scopeDepartments(record)]).toEqual(["community"]);
    });

    it("is what somebody last left, once they are in none", () => {
        const record = {
            departments: [
                { department: "moderation" as const, since: at("2026-01-01T00:00:00Z"), until: at("2026-03-01T00:00:00Z") },
                { department: "appeals" as const, since: at("2026-01-01T00:00:00Z"), until: at("2026-06-01T00:00:00Z") },
                { department: "community" as const, since: at("2026-02-01T00:00:00Z"), until: at("2026-06-01T00:00:00Z") }
            ]
        };
        expect([...scopeDepartments(record)].sort()).toEqual(["appeals", "community"]);
    });

    it("reads a legacy record as Moderation", () => {
        expect([...scopeDepartments({})]).toEqual(["moderation"]);
    });
});

describe("records written before departments", () => {
    it("read as Moderation", () => {
        expect([...openDepartments({})]).toEqual(["moderation"]);
        expect(openDepartments({ departments: [] }).size).toBe(0);
    });

    it("are matched by the Moderation roster filter and no other", () => {
        expect(JSON.stringify(openDepartmentFilter("moderation"))).toContain("$exists");
        expect(JSON.stringify(openDepartmentFilter("community"))).not.toContain("$exists");
    });
});

describe("reconcileDepartmentSpans", () => {
    const joined = at("2026-01-01T00:00:00Z");
    const now = at("2026-12-01T00:00:00Z");

    it("writes a legacy record's history from when it joined", () => {
        const result = reconcileDepartmentSpans(undefined, set("moderation"), joined, now);
        expect(result.changed).toBe(true);
        expect(result.spans).toEqual([{ department: "moderation", since: joined, until: null }]);
        expect(result.opened).toEqual([]);
    });

    it("opens a department newly held and closes one given up", () => {
        const current = [{ department: "moderation" as const, since: joined, until: null }];
        const result = reconcileDepartmentSpans(current, set("community"), joined, now);
        expect(result.closed).toEqual(["moderation"]);
        expect(result.opened).toEqual(["community"]);
        expect(result.spans).toEqual([
            { department: "moderation", since: joined, until: now },
            { department: "community", since: now, until: null }
        ]);
    });

    it("changes nothing when roles and record agree", () => {
        const current = [{ department: "appeals" as const, since: joined, until: null }];
        expect(reconcileDepartmentSpans(current, set("appeals"), joined, now).changed).toBe(false);
    });

    it("never rewrites a closed span", () => {
        const closedAt = at("2026-06-01T00:00:00Z");
        const current = [{ department: "moderation" as const, since: joined, until: closedAt }];
        const result = reconcileDepartmentSpans(current, set("moderation"), joined, now);
        expect(result.spans[0]).toEqual({ department: "moderation", since: joined, until: closedAt });
        expect(result.spans[1]).toEqual({ department: "moderation", since: now, until: null });
    });
});

describe("leaving Moderation, for assessment", () => {
    it("is a span from when they left until now", () => {
        const left = at("2026-11-10T00:00:00Z");
        const now = at("2026-11-20T00:00:00Z");
        const record = {
            departments: [
                { department: "moderation" as const, since: at("2026-01-01T00:00:00Z"), until: left },
                { department: "community" as const, since: left, until: null }
            ]
        };
        expect(departmentClosedSpans(record, "moderation", now)).toEqual([{ startDate: left, endDate: now }]);
    });

    it("is nothing for a record that never left", () => {
        expect(departmentClosedSpans({}, "moderation", new Date())).toEqual([]);
    });

    it("ends where they came back", () => {
        const left = at("2026-11-10T00:00:00Z");
        const back = at("2026-11-12T00:00:00Z");
        const record = {
            departments: [
                { department: "moderation" as const, since: at("2026-01-01T00:00:00Z"), until: left },
                { department: "moderation" as const, since: back, until: null }
            ]
        };
        expect(departmentClosedSpans(record, "moderation", at("2026-11-20T00:00:00Z"))).toEqual([
            { startDate: left, endDate: back }
        ]);
    });
});

describe("Lead scope", () => {
    it("lets a Community Leader read a member in both Moderation and Community", () => {
        expect(leadReaches("lead", set("community"), set("moderation", "community"))).toBe(true);
    });

    it("does not let a Community Leader read a moderator", () => {
        expect(leadReaches("lead", set("community"), set("moderation"))).toBe(false);
    });

    it("lets an Executive read anybody and staff read nobody", () => {
        expect(leadReaches("executive", set(), set("appeals"))).toBe(true);
        expect(leadReaches("staff", set("community"), set("community"))).toBe(false);
    });

    it("makes a Lead of another department staff to Moderation's views", () => {
        expect(scopeTier("lead", set("community"), "moderation")).toBe("staff");
        expect(scopeTier("lead", set("moderation"), "moderation")).toBe("lead");
        expect(scopeTier("executive", set(), "moderation")).toBe("executive");
    });
});

describe("department rules", () => {
    it("pass anybody when absent and every Executive always", () => {
        expect(departmentsPermit(undefined, set(), false)).toBe(true);
        expect(departmentsPermit(["moderation"], set(), true)).toBe(true);
        expect(departmentsPermit(["moderation"], set("appeals"), false)).toBe(false);
    });

    it("name the team in a refusal", () => {
        expect(teamsPhrase(["moderation"])).toBe("the Moderation team");
        expect(teamsPhrase(["community", "appeals"])).toBe("the Community and Appeals teams");
    });

    it("record an Executive with no department role as Moderation, as they always were", () => {
        expect([...recordedDepartments("executive", set())]).toEqual(["moderation"]);
        expect([...recordedDepartments("executive", set("community"))]).toEqual(["community"]);
        expect(recordedDepartments("staff", set()).size).toBe(0);
    });
});
