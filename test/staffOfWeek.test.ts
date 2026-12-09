import { describe, expect, it } from "vitest";
import {
    barredAsTrial,
    barredIds,
    bootHandoff,
    creditedHolders,
    decideHandoff,
    draw,
    drawPool,
    eligibilityFor,
    isHardRefusal,
    refusalText,
    type BootHandoffInput,
    type Candidate,
    type Eligibility
} from "../src/domain/staffOfWeek.js";

const candidate = (overrides: Partial<Candidate> = {}): Candidate => ({
    staffId: "a",
    active: true,
    tier: "staff",
    barredAsTrial: false,
    exemptByLeave: false,
    pendingLeave: false,
    ...overrides
});

describe("who held it", () => {
    it("credits everyone who held it except those removed", () => {
        expect(creditedHolders({ holders: ["a", "b"], removedHolders: ["a"] })).toEqual(["b"]);
        expect(creditedHolders(null)).toEqual([]);
    });

    it("bars the credited holders of the two weeks before, and nobody for a skipped or empty week", () => {
        const barred = barredIds([
            { holders: ["a", "b"], removedHolders: ["a"] },
            { holders: [], removedHolders: [] },
            null
        ]);
        expect([...barred]).toEqual(["b"]);
    });
});

describe("eligibility", () => {
    it("refuses in the spec's order", () => {
        const everything = candidate({ active: false, tier: "executive", exemptByLeave: true });
        expect(eligibilityFor(everything, new Set(["a"]))).toEqual({ eligible: false, reason: "inactive" });
        expect(eligibilityFor(candidate({ tier: "none", exemptByLeave: true }), new Set(["a"]))).toEqual({
            eligible: false,
            reason: "notStaff"
        });
        expect(eligibilityFor(candidate({ tier: "executive" }), new Set(["a"]))).toEqual({
            eligible: false,
            reason: "executive"
        });
        expect(eligibilityFor(candidate({ exemptByLeave: true }), new Set(["a"]))).toEqual({
            eligible: false,
            reason: "recentHolder"
        });
        expect(eligibilityFor(candidate({ exemptByLeave: true }), new Set())).toEqual({
            eligible: false,
            reason: "onLeave"
        });
    });

    it("admits Staff and Leads, flagging pending leave rather than refusing it", () => {
        expect(eligibilityFor(candidate({ tier: "lead" }), new Set())).toEqual({ eligible: true, pendingLeave: false });
        expect(eligibilityFor(candidate({ pendingLeave: true }), new Set())).toEqual({
            eligible: true,
            pendingLeave: true
        });
    });

    it("treats only the first three refusals as hard", () => {
        expect(isHardRefusal({ eligible: false, reason: "notStaff" })).toBe(true);
        expect(isHardRefusal({ eligible: false, reason: "onLeave" })).toBe(false);
        expect(isHardRefusal({ eligible: true, pendingLeave: false })).toBe(false);
    });

    it("words every refusal for the Executive reading it", () => {
        for (const reason of ["inactive", "notStaff", "executive", "onTrial", "recentHolder", "onLeave"] as const) {
            expect(refusalText(reason, "Robin")).toContain("**Robin**");
        }
    });
});

describe("moderators on trial", () => {
    const rule = { trialRole: "trial", allowTrial: false, wornRoles: [], rolesTakenByLeave: [] };

    it("bars somebody wearing the role, by default", () => {
        expect(barredAsTrial({ ...rule, wornRoles: ["mod", "trial"] })).toBe(true);
    });

    it("does not bar anybody else", () => {
        expect(barredAsTrial({ ...rule, wornRoles: ["mod"] })).toBe(false);
    });

    it("still bars somebody whose leave took the role", () => {
        expect(barredAsTrial({ ...rule, rolesTakenByLeave: ["trial"] })).toBe(true);
    });

    it("bars nobody once allowed, or with no role set", () => {
        expect(barredAsTrial({ ...rule, allowTrial: true, wornRoles: ["trial"] })).toBe(false);
        expect(barredAsTrial({ ...rule, trialRole: "", wornRoles: [""] })).toBe(false);
    });

    it("refuses them, ahead of having held it recently", () => {
        expect(eligibilityFor(candidate({ barredAsTrial: true }), new Set(["a"]))).toEqual({
            eligible: false,
            reason: "onTrial"
        });
    });

    it("refuses a recorded pick at the handoff, and leaves them out of the draw", () => {
        const refused = eligibilityFor(candidate({ barredAsTrial: true }), new Set());
        expect(isHardRefusal(refused)).toBe(true);
        expect(
            drawPool([{ staffId: "a", minutes: 500 }], 120, new Map([["a", refused]]))
        ).toEqual([]);
    });
});

describe("the draw", () => {
    const yes: Eligibility = { eligible: true, pendingLeave: false };
    const all = (ids: string[], value: Eligibility = yes) => new Map(ids.map((id) => [id, value]));

    it("takes the top three who met the target", () => {
        const pool = drawPool(
            [
                { staffId: "a", minutes: 300 },
                { staffId: "b", minutes: 250 },
                { staffId: "c", minutes: 200 },
                { staffId: "d", minutes: 150 },
                { staffId: "e", minutes: 100 }
            ],
            120,
            all(["a", "b", "c", "d", "e"])
        );
        expect(pool.map((row) => row.staffId)).toEqual(["a", "b", "c"]);
    });

    it("keeps every member tied at the cut", () => {
        const pool = drawPool(
            [
                { staffId: "a", minutes: 200 },
                { staffId: "b", minutes: 200 },
                { staffId: "c", minutes: 200 },
                { staffId: "d", minutes: 200 },
                { staffId: "e", minutes: 199 }
            ],
            120,
            all(["a", "b", "c", "d", "e"])
        );
        expect(pool.map((row) => row.staffId).sort()).toEqual(["a", "b", "c", "d"]);
    });

    it("leaves out anyone ineligible or with pending leave", () => {
        const eligibility = new Map<string, Eligibility>([
            ["a", { eligible: false, reason: "recentHolder" }],
            ["b", { eligible: true, pendingLeave: true }],
            ["c", yes]
        ]);
        const pool = drawPool(
            [
                { staffId: "a", minutes: 300 },
                { staffId: "b", minutes: 250 },
                { staffId: "c", minutes: 200 },
                { staffId: "d", minutes: 500 }
            ],
            120,
            eligibility
        );
        expect(pool.map((row) => row.staffId)).toEqual(["c"]);
    });

    it("draws from a thin week", () => {
        const pool = drawPool([{ staffId: "a", minutes: 130 }], 120, all(["a"]));
        expect(draw(pool, () => 0.99)?.staffId).toBe("a");
    });

    it("returns nobody when nobody met the target", () => {
        const pool = drawPool(
            [
                { staffId: "a", minutes: 0 },
                { staffId: "b", minutes: 0 }
            ],
            120,
            all(["a", "b"])
        );
        expect(pool).toEqual([]);
        expect(draw(pool, () => 0.5)).toBeNull();
    });

    it("is uniform over the pool with the rng given", () => {
        const pool = ["a", "b", "c"];
        expect(draw(pool, () => 0)).toBe("a");
        expect(draw(pool, () => 0.34)).toBe("b");
        expect(draw(pool, () => 0.999999)).toBe("c");
        expect(draw(pool, () => 1)).toBe("c");
    });
});

describe("the handoff decision", () => {
    const pool = [{ staffId: "z", minutes: 300 }];

    it("honours a pick that can still hold it, late leave included", () => {
        expect(
            decideHandoff({
                week: { status: "pending", staffId: "p" },
                pickEligibility: { eligible: false, reason: "onLeave" },
                pool,
                rng: () => 0
            })
        ).toEqual({ decision: { kind: "picked", staffId: "p" }, pickFailed: null });
    });

    it("falls back to the draw when the pick can no longer hold it at all", () => {
        expect(
            decideHandoff({
                week: { status: "pending", staffId: "p" },
                pickEligibility: { eligible: false, reason: "notStaff" },
                pool,
                rng: () => 0
            })
        ).toEqual({ decision: { kind: "random", staffId: "z" }, pickFailed: "notStaff" });
    });

    it("hands a skipped week to nobody and never draws", () => {
        expect(
            decideHandoff({ week: { status: "skipped", staffId: null }, pickEligibility: null, pool, rng: () => 0 })
                .decision
        ).toEqual({ kind: "skipped" });
    });

    it("draws for an undecided week, and records nobody when the pool is empty", () => {
        expect(decideHandoff({ week: null, pickEligibility: null, pool, rng: () => 0 }).decision).toEqual({
            kind: "random",
            staffId: "z"
        });
        expect(decideHandoff({ week: null, pickEligibility: null, pool: [], rng: () => 0 }).decision).toEqual({
            kind: "empty"
        });
    });
});

describe("the boot handoff", () => {
    const base: BootHandoffInput = { coldStart: false, claimed: false, handedOff: false, pastGrace: false, week: null };
    const pending = { status: "pending" as const, staffId: "p" };

    it("only re-asserts the role once the week is handed off", () => {
        expect(bootHandoff({ ...base, claimed: true, handedOff: true, pastGrace: true, week: pending })).toEqual({
            kind: "reassert"
        });
    });

    it("runs the ordinary handoff inside the grace hour", () => {
        expect(bootHandoff({ ...base, week: pending })).toEqual({ kind: "run" });
        expect(bootHandoff(base)).toEqual({ kind: "run" });
    });

    it("keeps a cold start as it was, a pick included", () => {
        expect(bootHandoff({ ...base, coldStart: true, week: pending })).toEqual({ kind: "coldStart" });
        expect(bootHandoff({ ...base, coldStart: true, pastGrace: true })).toEqual({ kind: "coldStart" });
    });

    describe("past the grace hour, with no receipt", () => {
        const late = { ...base, pastGrace: true };

        it("honours a pending pick, claiming first", () => {
            expect(bootHandoff({ ...late, week: pending })).toEqual({ kind: "pick", claim: true });
        });

        it("records nobody and never draws for an undecided or pickless week", () => {
            expect(bootHandoff(late)).toEqual({ kind: "empty", claim: true });
            expect(bootHandoff({ ...late, week: { status: "pending", staffId: null } })).toEqual({
                kind: "empty",
                claim: true
            });
        });

        it("keeps an Executive's skip rather than recording the week as empty", () => {
            expect(bootHandoff({ ...late, week: { status: "skipped", staffId: null } })).toEqual({
                kind: "mark",
                claim: true
            });
        });

        it("never overwrites somebody already given the rest of the week, or an empty week", () => {
            for (const status of ["picked", "random"] as const) {
                expect(bootHandoff({ ...late, week: { status, staffId: "g" } })).toEqual({ kind: "mark", claim: true });
            }
            expect(bootHandoff({ ...late, week: { status: "empty", staffId: null } })).toEqual({
                kind: "mark",
                claim: true
            });
        });
    });

    describe("a receipt claimed by a handoff that never finished", () => {
        const unfinished = { ...base, claimed: true };

        it("finishes a pending pick without claiming again, in or out of the grace hour", () => {
            expect(bootHandoff({ ...unfinished, week: pending })).toEqual({ kind: "pick", claim: false });
            expect(bootHandoff({ ...unfinished, pastGrace: true, week: pending })).toEqual({
                kind: "pick",
                claim: false
            });
        });

        it("records nobody for a pending week without a pick", () => {
            expect(bootHandoff({ ...unfinished, week: { status: "pending", staffId: null } })).toEqual({
                kind: "empty",
                claim: false
            });
            expect(bootHandoff(unfinished)).toEqual({ kind: "empty", claim: false });
        });

        it("only marks a week already granted, so nobody is congratulated twice", () => {
            for (const status of ["picked", "random", "skipped", "empty"] as const) {
                expect(bootHandoff({ ...unfinished, week: { status, staffId: null } })).toEqual({
                    kind: "mark",
                    claim: false
                });
            }
        });

        it("wins over a cold start, which would claim a receipt already spent", () => {
            expect(bootHandoff({ ...unfinished, coldStart: true, week: pending })).toEqual({
                kind: "pick",
                claim: false
            });
        });
    });
});

describe("the draw across departments", () => {
    it("never draws somebody outside Moderation, whatever their figures", () => {
        const eligible = new Map<string, Eligibility>([
            ["mod", { eligible: true, pendingLeave: false }],
            ["com", { eligible: true, pendingLeave: false }]
        ]);
        const pool = drawPool(
            [
                { staffId: "mod", minutes: 150 },
                { staffId: "com", minutes: 900 }
            ],
            120,
            eligible,
            new Set(["mod"])
        );
        expect(pool.map((row) => row.staffId)).toEqual(["mod"]);
    });

    it("lets a Community member be picked, and bars them after a win like anybody", () => {
        const candidate = {
            staffId: "com",
            active: true,
            tier: "staff" as const,
            barredAsTrial: false,
            exemptByLeave: false,
            pendingLeave: false
        };
        expect(eligibilityFor(candidate, new Set()).eligible).toBe(true);
        expect(eligibilityFor(candidate, new Set(["com"]))).toEqual({ eligible: false, reason: "recentHolder" });
    });
});
