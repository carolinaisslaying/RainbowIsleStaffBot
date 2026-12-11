import { describe, expect, it } from "vitest";
import type { Department } from "../src/domain/departments.js";
import {
    appearsInClosedWeek,
    departmentExitsOverThreshold,
    departmentPlan,
    isOnLeaveNow,
    leaveCloseDue,
    LEAVE_CLOSE_DELAY_MS,
    retiredSpans,
    retirementAction,
    staffRolesProblem,
    sweepOverThreshold
} from "../src/domain/retirement.js";

import { noLongerOnTeamLine, withRetiredLine } from "../src/render/retired.js";

const base = { active: true, seeded: false, onLeave: false };
const present = (hasTier: boolean) => ({ kind: "present", hasTier }) as const;

describe("who is on the team", () => {
    it("retires somebody without a tier", () => {
        expect(retirementAction({ ...base, reading: present(false) })).toEqual({
            kind: "retire",
            cause: "role_removed"
        });
    });

    it("keeps somebody leave took the role from", () => {
        expect(retirementAction({ ...base, onLeave: true, reading: present(false) })).toEqual({
            kind: "none"
        });
    });

    it("retires somebody who left the server, on leave or not", () => {
        for (const onLeave of [true, false]) {
            expect(retirementAction({ ...base, onLeave, reading: { kind: "absent" } })).toEqual({
                kind: "retire",
                cause: "left_server"
            });
        }
    });

    it("does nothing when the lookup failed", () => {
        for (const active of [true, false]) {
            expect(
                retirementAction({ ...base, active, reading: { kind: "unknown" } })
            ).toEqual({ kind: "none" });
        }
    });

    it("brings somebody back when they hold a tier again", () => {
        expect(retirementAction({ ...base, active: false, reading: present(true) })).toEqual({
            kind: "return"
        });
    });

    it("does not bring back somebody who rejoined the server with no role", () => {
        expect(retirementAction({ ...base, active: false, reading: present(false) })).toEqual({
            kind: "none"
        });
    });

    it("never retires a seeded admin, whatever the reading", () => {
        for (const reading of [present(false), { kind: "absent" } as const]) {
            expect(retirementAction({ ...base, seeded: true, reading })).toEqual({ kind: "none" });
        }
    });

    it("puts back a seeded admin who was retired before being named", () => {
        expect(
            retirementAction({ ...base, active: false, seeded: true, reading: { kind: "absent" } })
        ).toEqual({ kind: "return" });
    });
});

describe("whether leave explains a missing role", () => {
    const now = new Date("2026-11-02T00:00:00Z");
    const past = new Date("2026-11-01T00:00:00Z");
    const future = new Date("2026-11-03T00:00:00Z");

    it("counts approved leave whose start has arrived, because activation takes the roles first", () => {
        expect(isOnLeaveNow([{ status: "approved", startDate: past }], false, now)).toBe(true);
    });

    it("does not count approved leave still to come", () => {
        expect(isOnLeaveNow([{ status: "approved", startDate: future }], false, now)).toBe(false);
    });

    it("does not count a pending request", () => {
        expect(isOnLeaveNow([{ status: "pending", startDate: past }], false, now)).toBe(false);
    });

    it("counts active leave and the on-leave role", () => {
        expect(isOnLeaveNow([{ status: "active", startDate: past }], false, now)).toBe(true);
        expect(isOnLeaveNow([], true, now)).toBe(true);
    });
});

describe("whether the role settings can be trusted", () => {
    const roles = { moderationDepartmentRole: "m", moderationLeadRoles: ["l"], executiveRoles: ["e"] };

    it("accepts roles that all exist", () => {
        expect(staffRolesProblem(roles, new Set(["m", "l", "e"]))).toBeNull();
    });

    it("refuses an unset department role, even with the others set", () => {
        expect(
            staffRolesProblem({ ...roles, moderationDepartmentRole: "" }, new Set(["l", "e"]))
        ).toContain("unset");
    });

    it("refuses a deleted role of any kind", () => {
        expect(staffRolesProblem(roles, new Set(["l", "e"]))).toContain("moderationDepartmentRole");
        expect(staffRolesProblem(roles, new Set(["m", "e"]))).toContain("moderationLeadRoles");
        expect(staffRolesProblem(roles, new Set(["m", "l"]))).toContain("executiveRoles");
    });
});

describe("the sweep's threshold", () => {
    it("allows exactly a quarter and stops above it", () => {
        expect(sweepOverThreshold(4, 16)).toBe(false);
        expect(sweepOverThreshold(5, 16)).toBe(true);
    });

    it("has nothing to say about an empty roster", () => {
        expect(sweepOverThreshold(0, 0)).toBe(false);
    });
});

describe("closed weeks", () => {
    it("lists a retired person only with minutes, and current staff always", () => {
        expect(appearsInClosedWeek({ active: false, minutes: 0 })).toBe(false);
        expect(appearsInClosedWeek({ active: false, minutes: 12 })).toBe(true);
        expect(appearsInClosedWeek({ active: true, minutes: 0 })).toBe(true);
    });
});

describe("time off the team", () => {
    const now = new Date("2026-11-02T00:00:00Z");
    const a = new Date("2026-10-01T00:00:00Z");
    const b = new Date("2026-10-02T00:00:00Z");

    it("covers past periods and the current one", () => {
        expect(retiredSpans({ retiredAt: b, retiredPeriods: [{ from: a, to: b }] }, now)).toEqual([
            { startDate: a, endDate: b },
            { startDate: b, endDate: now }
        ]);
    });

    it("is empty for somebody never retired", () => {
        expect(retiredSpans({}, now)).toEqual([]);
    });
});

describe("the lookup line", () => {
    const retiredAt = new Date("2026-11-03T00:00:00Z");

    it("says since when and why", () => {
        expect(noLongerOnTeamLine({ retiredAt, retiredCause: "role_removed" })).toContain(
            "role removed"
        );
        expect(noLongerOnTeamLine({ retiredAt, retiredCause: "left_server" })).toContain(
            "left the server"
        );
    });

    it("leaves a card for somebody on the team alone", () => {
        const message = { components: [], files: [] } as never;
        expect(withRetiredLine(message, { active: true })).toBe(message);
    });

    it("opens the card with it for somebody off the team", () => {
        const message = { components: [], files: [] } as never;
        const result = withRetiredLine(message, { active: false, retiredAt });
        expect(result.components).toHaveLength(1);
    });
});

describe("closing a retired person's leave", () => {
    const retiredAt = new Date("2026-11-02T00:00:00Z");
    const after = (ms: number) => new Date(retiredAt.getTime() + ms);

    it("waits five minutes, so a two-step role swap keeps it", () => {
        expect(LEAVE_CLOSE_DELAY_MS).toBe(300_000);
        expect(leaveCloseDue(retiredAt, after(299_999))).toBe(false);
    });

    it("closes it from then on", () => {
        expect(leaveCloseDue(retiredAt, after(300_000))).toBe(true);
    });

    it("does not wait on a record with no date", () => {
        expect(leaveCloseDue(null, retiredAt)).toBe(true);
    });
});

describe("departments in the retirement rules", () => {
    const set = (...departments: Department[]) => new Set<Department>(departments);
    const present = { kind: "present" } as const;

    it("keeps somebody on the team who leaves one of two departments, and moves their record", () => {
        const action = retirementAction({
            active: true,
            seeded: false,
            onLeave: false,
            reading: { kind: "present", hasTier: true }
        });
        expect(action.kind).toBe("none");
        const plan = departmentPlan({ seeded: false, onLeave: false, reading: present, tier: "staff", held: set("community") });
        expect([...plan!]).toEqual(["community"]);
    });

    it("retires somebody who leaves the last department, as before", () => {
        const action = retirementAction({
            active: true,
            seeded: false,
            onLeave: false,
            reading: { kind: "present", hasTier: false }
        });
        expect(action).toEqual({ kind: "retire", cause: "role_removed" });
    });

    it("moves nothing while leave holds the roles, or when the lookup failed", () => {
        expect(departmentPlan({ seeded: false, onLeave: true, reading: present, tier: "none", held: set() })).toBeNull();
        expect(
            departmentPlan({ seeded: false, onLeave: false, reading: { kind: "unknown" }, tier: "none", held: set() })
        ).toBeNull();
    });

    it("closes everything for somebody who left the server", () => {
        const plan = departmentPlan({ seeded: false, onLeave: true, reading: { kind: "absent" }, tier: "none", held: set() });
        expect(plan?.size).toBe(0);
    });

    it("leaves a seeded administrator's record alone when their roles say nothing", () => {
        expect(departmentPlan({ seeded: true, onLeave: false, reading: present, tier: "none", held: set() })).toBeNull();
    });

    it("stops a sweep that would empty a department, and lets one person leave a small one", () => {
        expect(departmentExitsOverThreshold(["community", "community", "community"], { community: 4 })).toEqual([
            "community"
        ]);
        expect(departmentExitsOverThreshold(["community"], { community: 2 })).toEqual([]);
        expect(departmentExitsOverThreshold(["appeals", "appeals"], { appeals: 20 })).toEqual([]);
    });

    it("reads a deleted Community role as a fault and an unset one as nothing", () => {
        const base = { moderationDepartmentRole: "mod", moderationLeadRoles: [], executiveRoles: [] };
        expect(staffRolesProblem({ ...base, communityDepartmentRole: "" }, new Set(["mod"]))).toBeNull();
        expect(staffRolesProblem({ ...base, communityDepartmentRole: "gone" }, new Set(["mod"]))).toContain(
            "communityDepartmentRole"
        );
        expect(staffRolesProblem({ ...base, appealsLeadRoles: ["gone"] }, new Set(["mod"]))).toContain(
            "appealsLeadRoles"
        );
    });
});
