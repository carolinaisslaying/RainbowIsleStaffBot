import { describe, expect, it } from "vitest";
import {
    colourSettingsCard,
    colourStatusText,
    congratsCard,
    handoffText,
    reminderCard,
    standingsText,
    weekChoiceCard
} from "../src/render/sotwCards.js";
import { SOTW_CONGRATULATIONS, pickCongratulation } from "../src/render/sotwMessages.js";
import { DEPARTMENT_EMOJI, EMOJI } from "../src/render/emoji.js";
import { COLOUR } from "../src/render/theme.js";

const json = (card: { components: { toJSON(): unknown }[] }) =>
    JSON.stringify(card.components.map((component) => component.toJSON()));

describe("the reminder", () => {
    it("says what is decided, who is barred and who did well, and where to act", () => {
        const body = json(
            reminderCard({
                nextWeekLabel: "Mon 5 Oct to Sun 11 Oct",
                decision: "Not decided yet. If nobody is picked, the bot draws a name at random.",
                barred: ["Robin", "Sam"],
                standings: [
                    {
                        department: "moderation",
                        counted: true,
                        rows: [
                            { name: "Ashley", figure: "300 min", value: 300, pendingLeave: false },
                            { name: "Kai", figure: "250 min", value: 250, pendingLeave: true }
                        ]
                    }
                ],
                target: 120,
                setCommand: "</sotw set:1>"
            })
        );
        expect(body).toContain(EMOJI.staffOfWeek);
        expect(body).toContain("draws a name at random");
        expect(body).toContain("Robin");
        expect(body).toContain("Ashley");
        expect(body).toContain("has a leave request for that week waiting for a decision");
        expect(body).toContain("</sotw set:1>");
        expect(body).not.toContain("⚠");
    });
});

describe("the department standings", () => {
    const row = (name: string, value: number, also: string[] = []) => ({
        name,
        figure: `${value} tickets`,
        value,
        pendingLeave: false,
        also
    });

    it("caps the reminder at three per department, under each department's own emoji", () => {
        const body = standingsText(
            [
                {
                    department: "moderation",
                    counted: true,
                    rows: [1, 2, 3, 4].map((n) => ({ ...row(`M${n}`, n * 10), figure: `${n * 10} min` }))
                },
                { department: "community", counted: true, rows: [row("Ruby", 11), row("Ivy", 7, ["Moderation"])] }
            ],
            { cap: 3 }
        );
        expect(body).toContain(`${DEPARTMENT_EMOJI.moderation} **Moderation**`);
        expect(body).toContain(`${DEPARTMENT_EMOJI.community} **Community**`);
        expect(body).toContain("1. **M4** 40 min");
        expect(body).not.toContain("M1");
        expect(body).toContain("1. **Ruby** 11 tickets");
        // Untagged on the reminder.
        expect(body).not.toContain("also");
    });

    it("says a count that is off is not counted, never a zero", () => {
        const body = standingsText([{ department: "appeals", counted: false, rows: [] }], { cap: 3 });
        expect(body).toContain("_Not counted._");
        expect(body).not.toContain("0 appeals");
    });

    it("says when nobody has anything counted yet on the reminder", () => {
        const body = standingsText([{ department: "community", counted: true, rows: [row("Kai", 0)] }], { cap: 3 });
        expect(body).toContain("_Nobody has anything counted yet._");
        expect(body).not.toContain("Kai");
    });

    it("says nobody is eligible when the only people counted cannot be picked", () => {
        const body = standingsText(
            [{ department: "community", counted: true, rows: [row("Kai", 0)], barredCounted: 1 }],
            { cap: 3 }
        );
        expect(body).toContain("_Nobody is eligible._");
        expect(body).not.toContain("Nobody has anything counted");
    });

    it("lists everybody on the view, zeros last, tagged with their other department", () => {
        const body = standingsText(
            [{ department: "community", counted: true, rows: [row("Kai", 0), row("Ivy", 7, ["Moderation"])] }],
            { tagged: true }
        );
        expect(body.indexOf("Ivy")).toBeLessThan(body.indexOf("Kai"));
        expect(body).toContain("**Ivy** 7 tickets (also Moderation)");
        expect(body).toContain("2. **Kai** 0 tickets");
    });

    it("draws no heading for a department that is not passed", () => {
        const body = standingsText([{ department: "moderation", counted: true, rows: [] }], { cap: 3 });
        expect(body).not.toContain("Community");
        expect(body).not.toContain("Appeals");
    });
});

describe("the week choice", () => {
    it("offers the rest of this week and next week, carrying the staffId so a stale card cannot act on somebody else's pick", () => {
        const body = json(
            weekChoiceCard({ staffId: "64f000000000000000000001", name: "Robin", currentLabel: "this", nextLabel: "next" })
        );
        expect(body).toContain("sotw:rest:64f000000000000000000001");
        expect(body).toContain("sotw:next:64f000000000000000000001");
        expect(body).toContain("sotw:cancel");
    });
});

describe("the handoff notice", () => {
    it("says how the holder came to hold it", () => {
        expect(handoffText({ kind: "picked", holder: "Robin", by: "<@1>" })).toContain("picked by <@1>");
        const random = handoffText({ kind: "random", holder: "Robin", pool: ["Robin", "Sam", "Kai"], failedPick: null });
        expect(random).toContain("drawn at random");
        expect(random).toContain("Sam");
        expect(handoffText({ kind: "skipped", by: "<@1>" })).toContain("skipped");
        expect(handoffText({ kind: "empty", failedPick: null })).toContain("Nobody who could be picked met the weekly minimum");
    });

    it("says why the person picked could not have it", () => {
        const text = handoffText({ kind: "random", holder: "Sam", pool: ["Sam"], failedPick: "**Robin** has left." });
        expect(text).toContain("The person who was picked could not have it.");
        expect(text).toContain("**Robin** has left.");
    });
});

describe("the colour card", () => {
    it("says what saving will do, for each kind of member", () => {
        expect(colourStatusText("holding")).toContain("changes the role's colour now");
        expect(colourStatusText("saved")).toContain("next time");
        expect(colourStatusText("executive")).toContain("Executives cannot be Staff of the Week");
    });

    it("offers the picker link, a code and clearing when nothing is staged", () => {
        const body = json(
            colourSettingsCard({
                status: "saved",
                savedLabel: "Solid #FF66AA",
                staged: null,
                pickerUrl: "https://colour.example.nz/#v=1",
                preview: null,
                message: null,
                note: null
            })
        );
        expect(body).toContain("https://colour.example.nz/#v=1");
        expect(body).toContain("sotwColour:code");
        expect(body).toContain("sotwColour:clear");
        expect(body).not.toContain("sotwColour:save");
    });

    it("offers save, edit and cancel once something is staged", () => {
        const body = json(
            colourSettingsCard({
                status: "holding",
                savedLabel: "No colour",
                staged: { label: "Holographic" },
                pickerUrl: null,
                preview: null,
                message: null,
                note: "Holographic shows as a single colour here."
            })
        );
        expect(body).toContain("sotwColour:save");
        expect(body).toContain("sotwColour:code");
        expect(body).toContain("sotwColour:cancel");
        expect(body).toContain("Holographic shows as a single colour here.");
    });

    it("is drawn in the feature's colour", () => {
        const card = colourSettingsCard({
            status: "saved",
            savedLabel: "No colour",
            staged: null,
            pickerUrl: null,
            preview: null,
            message: null,
            note: null
        });
        expect((card.components[0].toJSON() as { accent_color: number }).accent_color).toBe(COLOUR.staffOfWeek);
    });
});

describe("the congratulation", () => {
    it("comes from the owner's list and carries the colour line", () => {
        expect(SOTW_CONGRATULATIONS.length).toBeGreaterThan(0);
        expect(SOTW_CONGRATULATIONS).toContain(pickCongratulation(() => 0.5));
        const body = json(congratsCard({ message: "Well done!", colourLine: "Your colour is on the role.", preview: null }));
        expect(body).toContain("Well done!");
        expect(body).toContain("Your colour is on the role.");
    });
});
