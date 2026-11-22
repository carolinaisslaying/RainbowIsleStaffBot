import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { everyFiveMinutes } from "../src/jobs/scheduler.js";
import {
    MoveQueue,
    TOOLBAR_QUIET_MS,
    editFailureAction,
    sendFailureAction,
    shouldMoveFor,
} from "../src/domain/toolbarQueue.js";

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

describe("MoveQueue", () => {
    it("three pokes inside the quiet gap move once, after the last", async () => {
        const runs: number[] = [];
        const q = new MoveQueue(async () => {
            runs.push(Date.now());
        });
        q.poke("a");
        vi.advanceTimersByTime(1000);
        q.poke("a");
        vi.advanceTimersByTime(1000);
        q.poke("a");
        await vi.advanceTimersByTimeAsync(2999);
        expect(runs).toHaveLength(0);
        await vi.advanceTimersByTimeAsync(1);
        expect(runs).toHaveLength(1);
        expect(TOOLBAR_QUIET_MS).toBe(3000);
    });

    it("never runs one key twice at once, and coalesces pokes during a run", async () => {
        let active = 0;
        let max = 0;
        let runs = 0;
        let release!: () => void;
        const q = new MoveQueue(async () => {
            runs++;
            active++;
            max = Math.max(max, active);
            await new Promise<void>((r) => (release = r));
            active--;
        }, 100);
        q.poke("a");
        await vi.advanceTimersByTimeAsync(100);
        expect(runs).toBe(1);
        q.poke("a");
        await vi.advanceTimersByTimeAsync(100);
        q.poke("a");
        await vi.advanceTimersByTimeAsync(100);
        expect(runs).toBe(1);
        release();
        await vi.advanceTimersByTimeAsync(0);
        expect(runs).toBe(2);
        release();
        await vi.advanceTimersByTimeAsync(1000);
        expect(runs).toBe(2);
        expect(max).toBe(1);
    });

    it("enqueue runs behind a run in flight and resolves when done", async () => {
        const order: string[] = [];
        let release!: () => void;
        const q = new MoveQueue(async () => {
            order.push("run-start");
            await new Promise<void>((r) => (release = r));
            order.push("run-end");
        }, 10);
        q.poke("a");
        await vi.advanceTimersByTimeAsync(10);
        const p = q.enqueue("a", async () => {
            order.push("task");
        });
        await vi.advanceTimersByTimeAsync(0);
        expect(order).toEqual(["run-start"]);
        release();
        await p;
        expect(order).toEqual(["run-start", "run-end", "task"]);
    });

    it("a rejected run does not poison the key", async () => {
        let runs = 0;
        const q = new MoveQueue(async () => {
            runs++;
            if (runs === 1) throw new Error("boom");
        }, 10);
        q.poke("a");
        await vi.advanceTimersByTimeAsync(10);
        q.poke("a");
        await vi.advanceTimersByTimeAsync(10);
        expect(runs).toBe(2);
        await expect(q.enqueue("a", async () => { throw new Error("x"); })).resolves.toBeUndefined();
        let ran = false;
        await q.enqueue("a", async () => { ran = true; });
        expect(ran).toBe(true);
    });

    it("different keys run independently", async () => {
        const keys: string[] = [];
        let release!: () => void;
        const q = new MoveQueue(async (k) => {
            keys.push(k);
            if (k === "a") await new Promise<void>((r) => (release = r));
        }, 10);
        q.poke("a");
        await vi.advanceTimersByTimeAsync(10);
        q.poke("b");
        await vi.advanceTimersByTimeAsync(10);
        expect(keys).toEqual(["a", "b"]);
        release();
    });
});

describe("shouldMoveFor", () => {
    it("ignores its own message, stored or not yet stored", () => {
        expect(shouldMoveFor({ messageId: "9", storedToolbarId: "9", authorIsBot: true, carriesToolbarButtons: true })).toBe(false);
        expect(shouldMoveFor({ messageId: "10", storedToolbarId: "9", authorIsBot: true, carriesToolbarButtons: true })).toBe(false);
        expect(shouldMoveFor({ messageId: "10", storedToolbarId: "9", authorIsBot: true, carriesToolbarButtons: false })).toBe(true);
        expect(shouldMoveFor({ messageId: "10", storedToolbarId: "9", authorIsBot: false, carriesToolbarButtons: false })).toBe(true);
    });
});

describe("failure actions", () => {
    it("resends a toolbar the member deleted, forgets one it could not send", () => {
        expect(editFailureAction(10008)).toBe("send");
        expect(editFailureAction(undefined)).toBe("keep");
        expect(sendFailureAction(50007)).toBe("forget");
        expect(sendFailureAction(10008)).toBe("keep");
    });

    it("keeps a toolbar it cannot reach behind closed DMs, quietly: it may still be in the DM", () => {
        // Forgetting it here sends a second card beside it once the DMs reopen.
        expect(editFailureAction(50007)).toBe("quiet");
        expect(editFailureAction(50007)).not.toBe("forget");
    });
});

describe("everyFiveMinutes", () => {
    const at = (iso: string) => new Date(iso);
    it("ticks on the five-minute boundary", () => {
        expect(everyFiveMinutes(at("2026-11-23T01:02:10Z")).toISOString()).toBe("2026-11-23T01:05:00.000Z");
        expect(everyFiveMinutes(at("2026-11-23T01:05:00Z")).toISOString()).toBe("2026-11-23T01:10:00.000Z");
    });
});
