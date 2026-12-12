import {
    ActionRowBuilder,
    AttachmentBuilder,
    ButtonBuilder,
    ButtonStyle,
    ContainerBuilder,
    MediaGalleryBuilder,
    MediaGalleryItemBuilder,
    MessageFlags
} from "discord.js";
import { noticeCard, separator, text, V2_FLAGS, type RenderedMessage } from "./cards.js";
import { COLOUR } from "./theme.js";
import { DEPARTMENT_EMOJI, EMOJI } from "./emoji.js";
import { DEPARTMENT_LABEL, type Department } from "../domain/departments.js";
import { PREVIEW_FILE } from "./sotwPreview.js";

/**
 * Every Staff of the Week card. Mint and the trophy, from the palette, so
 * nothing here picks a colour or a mark at the call site.
 */

export function sotwCard(title: string, body: string, options: { ephemeral?: boolean } = {}): RenderedMessage {
    return noticeCard(title, body, { colour: COLOUR.staffOfWeek, ephemeral: options.ephemeral });
}

/**
 * One person's line in a department's standings. `figure` is already worded
 * ("214 min", "11 tickets"); `value` only sorts. `also` names the person's
 * other departments, drawn on `/sotw view` and left off the reminder.
 */
export interface StandingRow {
    name: string;
    figure: string;
    value: number;
    pendingLeave: boolean;
    also?: string[];
}

/**
 * A department's standings. `counted: false` is a count that is switched off,
 * which reads "Not counted." rather than as everybody on zero. A department
 * whose role is unset is not passed at all and draws no heading.
 */
export interface DepartmentStanding {
    department: Department;
    counted: boolean;
    rows: StandingRow[];
    /**
     * How many people have something counted but cannot be picked. The rows
     * hold only the eligible, so without this a week where everybody counted
     * is barred reads as a week where nobody did.
     */
    barredCounted?: number;
}

const standingLine = (row: StandingRow, index: number, tagged: boolean) =>
    `${index + 1}. **${row.name}** ${row.figure}` +
    (tagged && row.also && row.also.length > 0 ? ` (also ${row.also.join(", ")})` : "") +
    (row.pendingLeave ? ` (${EMOJI.warning} has a leave request for that week waiting for a decision)` : "");

/**
 * The per-department lists. The reminder passes a cap and shows the top few
 * with anything counted; `/sotw view` passes none and lists everybody who can
 * be picked, those with nothing counted last.
 */
export function standingsText(
    sections: DepartmentStanding[],
    options: { cap?: number; tagged?: boolean } = {}
): string {
    const blocks: string[] = [];
    for (const section of sections) {
        const heading = `${DEPARTMENT_EMOJI[section.department]} **${DEPARTMENT_LABEL[section.department]}**`;
        if (!section.counted) {
            blocks.push(`${heading}\n_Not counted._`);
            continue;
        }
        const sorted = [...section.rows].sort(
            (left, right) => right.value - left.value || left.name.localeCompare(right.name)
        );
        const shown =
            options.cap === undefined ? sorted : sorted.filter((row) => row.value > 0).slice(0, options.cap);
        if (shown.length === 0) {
            const empty =
                options.cap === undefined
                    ? "_Nobody can be picked._"
                    : (section.barredCounted ?? 0) > 0
                      ? "_Nobody is eligible._"
                      : "_Nobody has anything counted yet._";
            blocks.push(`${heading}\n${empty}`);
            continue;
        }
        const lines = shown.map((row, index) => standingLine(row, index, options.tagged ?? false));
        blocks.push(`${heading}\n${lines.join("\n")}`);
    }
    return blocks.length > 0 ? blocks.join("\n") : "_Nobody can be picked._";
}

export function reminderCard(input: {
    nextWeekLabel: string;
    decision: string;
    barred: string[];
    standings: DepartmentStanding[];
    target: number;
    setCommand: string;
}): RenderedMessage {
    const lines = [
        `### ${EMOJI.staffOfWeek} Staff of the Week: next week`,
        input.nextWeekLabel,
        input.decision,
        "### Cannot be picked next week",
        input.barred.length > 0 ? input.barred.map((name) => `- ${name}`).join("\n") : "Nobody.",
        "### Most active this week so far",
        standingsText(input.standings, { cap: 3 }),
        `-# The weekly minimum is ${input.target} minutes. You can pick somebody who has not met it.`,
        `Pick somebody with ${input.setCommand}, or skip the week.`
    ];
    return {
        components: [new ContainerBuilder().setAccentColor(COLOUR.staffOfWeek).addTextDisplayComponents(text(lines.join("\n")))],
        files: [],
        flags: V2_FLAGS
    };
}

/**
 * `staffId` rides in the Rest/Next customIds so a second `/sotw set` for
 * somebody else, run while this card is still sitting there, cannot have its
 * pick honoured by a press on the stale card: `handleSotwButton` refuses
 * unless the id on the button matches what is actually staged. Cancel needs
 * no id — it clears whatever is staged, stale or not.
 */
export function weekChoiceCard(input: {
    staffId: string;
    name: string;
    currentLabel: string;
    nextLabel: string;
}): RenderedMessage {
    const container = new ContainerBuilder()
        .setAccentColor(COLOUR.staffOfWeek)
        .addTextDisplayComponents(
            text(
                `### ${EMOJI.staffOfWeek} Which week for ${input.name}?\n` +
                    "Nobody is Staff of the Week right now.\n" +
                    `**Rest of this week** (${input.currentLabel}) gives them the role now.\n` +
                    `**Next week** (${input.nextLabel}) gives them the role when that week starts.`
            )
        )
        .addActionRowComponents(
            new ActionRowBuilder<ButtonBuilder>().addComponents(
                new ButtonBuilder()
                    .setCustomId(`sotw:rest:${input.staffId}`)
                    .setLabel("Rest of this week")
                    .setStyle(ButtonStyle.Success),
                new ButtonBuilder()
                    .setCustomId(`sotw:next:${input.staffId}`)
                    .setLabel("Next week")
                    .setStyle(ButtonStyle.Primary),
                new ButtonBuilder().setCustomId("sotw:cancel").setLabel("Cancel").setStyle(ButtonStyle.Secondary)
            )
        );
    return { components: [container], files: [], flags: V2_FLAGS | MessageFlags.Ephemeral };
}

export type HandoffSummary =
    | { kind: "picked"; holder: string; by: string }
    | { kind: "random"; holder: string; pool: string[]; failedPick: string | null }
    | { kind: "skipped"; by: string }
    /** `midWeek`: finished after the week began, when there is never a draw. */
    | { kind: "empty"; failedPick: string | null; midWeek?: boolean };

export function handoffText(summary: HandoffSummary): string {
    const failed = (reason: string | null) =>
        reason ? `\n${EMOJI.warning} The person who was picked could not have it. ${reason}` : "";
    switch (summary.kind) {
        case "picked":
            return `**${summary.holder}** is Staff of the Week, picked by ${summary.by}.`;
        case "random":
            return (
                `**${summary.holder}** is Staff of the Week, drawn at random from ` +
                `${summary.pool.map((name) => `**${name}**`).join(", ")}.` +
                failed(summary.failedPick)
            );
        case "skipped":
            return `Nobody is Staff of the Week this week. ${summary.by} skipped it.`;
        case "empty":
            if (summary.midWeek) {
                return (
                    "Nobody is Staff of the Week this week. The bot did not hand it over before the " +
                    "week started, and it does not draw a name once a week has begun." +
                    failed(summary.failedPick)
                );
            }
            return (
                "Nobody is Staff of the Week this week. Nobody who could be picked met the weekly " +
                "minimum last week, so there was nobody to draw from." +
                failed(summary.failedPick)
            );
    }
}

export function viewCard(input: {
    current: string;
    next: string;
    history: string[];
    eligible: DepartmentStanding[];
    target: number;
}): RenderedMessage {
    const lines = [
        `## ${EMOJI.staffOfWeek} Staff of the Week`,
        "### This week",
        input.current,
        "### Next week",
        input.next,
        "### Recent weeks",
        input.history.length > 0 ? input.history.join("\n") : "Nothing recorded yet.",
        "### Can be picked next week",
        standingsText(input.eligible, { tagged: true }),
        "-# This week so far: minutes for Moderation, and tickets or appeals taken part in for Community " +
            `and Appeals. The weekly minimum is ${input.target} minutes.`
    ];
    return {
        components: [new ContainerBuilder().setAccentColor(COLOUR.staffOfWeek).addTextDisplayComponents(text(lines.join("\n")))],
        files: [],
        flags: V2_FLAGS | MessageFlags.Ephemeral
    };
}

export type ColourStatusLine = "holding" | "saved" | "executive";

export function colourStatusText(status: ColourStatusLine): string {
    switch (status) {
        case "holding":
            return "You are Staff of the Week, so saving changes the role's colour now.";
        case "saved":
            return "Your colour goes on the role the next time you are Staff of the Week.";
        case "executive":
            return "Executives cannot be Staff of the Week, so this colour is only used if that changes.";
    }
}

export function colourSettingsCard(input: {
    status: ColourStatusLine;
    savedLabel: string;
    staged: { label: string } | null;
    pickerUrl: string | null;
    preview: { png: Buffer; alt: string } | null;
    message: string | null;
    note: string | null;
}): RenderedMessage {
    const heading = input.staged
        ? `### ${EMOJI.staffOfWeek} Save this colour?\n**${input.staged.label}**`
        : `### ${EMOJI.staffOfWeek} Your Staff of the Week colour\n**${input.savedLabel}**`;

    const container = new ContainerBuilder()
        .setAccentColor(COLOUR.staffOfWeek)
        // After a save or a refused code, the message is the news; the status
        // line would only say the same thing again above the picture.
        .addTextDisplayComponents(text(input.message ? heading : `${heading}\n${colourStatusText(input.status)}`));

    const files: AttachmentBuilder[] = [];
    if (input.preview) {
        files.push(new AttachmentBuilder(input.preview.png, { name: PREVIEW_FILE, description: input.preview.alt }));
        container.addMediaGalleryComponents(
            new MediaGalleryBuilder().addItems(
                new MediaGalleryItemBuilder().setURL(`attachment://${PREVIEW_FILE}`).setDescription(input.preview.alt)
            )
        );
    }

    const notes = [input.note ? `${EMOJI.warning} ${input.note}` : null, input.message].filter(Boolean);
    if (notes.length > 0) container.addTextDisplayComponents(text(notes.join("\n")));

    container.addSeparatorComponents(separator());
    const buttons = input.staged
        ? [
              new ButtonBuilder().setCustomId("sotwColour:save").setLabel("Save").setStyle(ButtonStyle.Success),
              new ButtonBuilder().setCustomId("sotwColour:code").setLabel("Edit").setStyle(ButtonStyle.Secondary),
              new ButtonBuilder().setCustomId("sotwColour:cancel").setLabel("Cancel").setStyle(ButtonStyle.Secondary)
          ]
        : [
              ...(input.pickerUrl
                  ? [new ButtonBuilder().setURL(input.pickerUrl).setLabel("Open colour picker").setStyle(ButtonStyle.Link)]
                  : []),
              new ButtonBuilder().setCustomId("sotwColour:code").setLabel("Enter code").setStyle(ButtonStyle.Primary),
              new ButtonBuilder().setCustomId("sotwColour:clear").setLabel("Clear colour").setStyle(ButtonStyle.Secondary)
          ];
    container.addActionRowComponents(new ActionRowBuilder<ButtonBuilder>().addComponents(...buttons));

    return { components: [container], files, flags: V2_FLAGS | MessageFlags.Ephemeral };
}

export function congratsCard(input: {
    message: string;
    colourLine: string;
    preview: { png: Buffer; alt: string } | null;
}): RenderedMessage {
    const container = new ContainerBuilder()
        .setAccentColor(COLOUR.staffOfWeek)
        .addTextDisplayComponents(text(`## ${EMOJI.staffOfWeek} Staff of the Week\n${input.message}`));
    const files: AttachmentBuilder[] = [];
    if (input.preview) {
        files.push(new AttachmentBuilder(input.preview.png, { name: PREVIEW_FILE, description: input.preview.alt }));
        container.addMediaGalleryComponents(
            new MediaGalleryBuilder().addItems(
                new MediaGalleryItemBuilder().setURL(`attachment://${PREVIEW_FILE}`).setDescription(input.preview.alt)
            )
        );
    }
    container.addTextDisplayComponents(text(`-# ${input.colourLine}`));
    return { components: [container], files, flags: V2_FLAGS };
}
