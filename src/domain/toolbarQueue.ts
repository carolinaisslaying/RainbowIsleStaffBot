/** How long a DM stays quiet before the toolbar moves to the bottom of it. */
export const TOOLBAR_QUIET_MS = 3_000;

/**
 * Whether a message arriving in a staff member's DM means the toolbar is no
 * longer the last thing there. The toolbar's own message never does, and neither
 * does any bot message carrying toolbar buttons: its id may not be stored yet
 * when the event lands.
 */
export function shouldMoveFor(event: {
    messageId: string;
    storedToolbarId: string | null;
    authorIsBot: boolean;
    carriesToolbarButtons: boolean;
}): boolean {
    if (event.storedToolbarId !== null && event.messageId === event.storedToolbarId) return false;
    if (event.authorIsBot && event.carriesToolbarButtons) return false;
    return true;
}

export type FailureAction = "send" | "forget" | "keep";

const UNKNOWN_MESSAGE = 10008;
const CANNOT_SEND = 50007;

/** Editing or deleting the stored toolbar failed with this Discord code. */
export function editFailureAction(code: number | undefined): FailureAction {
    if (code === UNKNOWN_MESSAGE) return "send";
    if (code === CANNOT_SEND) return "forget";
    return "keep";
}

/** Sending a new toolbar failed with this Discord code. */
export function sendFailureAction(code: number | undefined): FailureAction {
    return code === CANNOT_SEND ? "forget" : "keep";
}

interface KeyState {
    timer: ReturnType<typeof setTimeout> | null;
    tail: Promise<void>;
    running: boolean;
    rerun: boolean;
}

/**
 * Per-key debounce and serialisation. A poke restarts the key's quiet timer and,
 * when it fires, runs once. Runs for one key never overlap: a poke arriving
 * during a run yields exactly one further run after it.
 */
export class MoveQueue {
    private readonly states = new Map<string, KeyState>();

    constructor(
        private readonly run: (key: string) => Promise<void>,
        private readonly quietMs: number = TOOLBAR_QUIET_MS,
        private readonly timers: { set: typeof setTimeout; clear: typeof clearTimeout } = {
            set: (...a: Parameters<typeof setTimeout>) => setTimeout(...a),
            clear: (...a: Parameters<typeof clearTimeout>) => clearTimeout(...a),
        } as { set: typeof setTimeout; clear: typeof clearTimeout },
    ) {}

    private state(key: string): KeyState {
        let s = this.states.get(key);
        if (!s) {
            s = { timer: null, tail: Promise.resolve(), running: false, rerun: false };
            this.states.set(key, s);
        }
        return s;
    }

    /** Restart this key's quiet timer; when it fires, run once, serialised per key. */
    poke(key: string): void {
        const s = this.state(key);
        if (s.timer !== null) this.timers.clear(s.timer);
        s.timer = this.timers.set(() => {
            s.timer = null;
            this.fire(key, s);
        }, this.quietMs);
    }

    /** Run now, behind anything already running for the key. */
    enqueue(key: string, task: () => Promise<void>): Promise<void> {
        const s = this.state(key);
        const next = s.tail.then(task).catch(() => undefined);
        s.tail = next;
        return next;
    }

    private fire(key: string, s: KeyState): void {
        if (s.running) {
            s.rerun = true;
            return;
        }
        s.running = true;
        this.enqueue(key, () => this.run(key)).then(() => {
            s.running = false;
            if (s.rerun) {
                s.rerun = false;
                this.fire(key, s);
            }
        });
    }
}
