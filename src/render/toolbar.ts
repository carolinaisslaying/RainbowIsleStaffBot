import { Resvg } from "@resvg/resvg-js";
import {
    ActionRowBuilder,
    AttachmentBuilder,
    ButtonBuilder,
    ButtonStyle,
    ContainerBuilder,
    MessageFlags,
    SectionBuilder,
    ThumbnailBuilder
} from "discord.js";
import type { ToolbarAccent, ToolbarButtonId, ToolbarView } from "../domain/toolbar.js";
import { LruCache } from "../util/cache.js";
import { EMOJI } from "./emoji.js";
import { text, V2_FLAGS, type RenderedMessage } from "./cards.js";
import { FONT_OPTIONS } from "./fonts.js";
import { panelDefs, panelGround, panelRim } from "./panel.js";
import { arcGradient, OUTER_COLOURS, OUTER_RADIUS, RING_CANVAS, ringMarkup } from "./rings.js";
import { escapeXml } from "./svg.js";
import { COLOUR, FONT_STACK, SURFACE } from "./theme.js";

export const TOOLBAR_NAMESPACE = "toolbar";
export const TOOLBAR_RING_FILE = "toolbar-ring.png";

export function toolbarButtonId(id: ToolbarButtonId): string {
    return `${TOOLBAR_NAMESPACE}:${id}`;
}

export function isToolbarCustomId(customId: string): boolean {
    return customId.startsWith(`${TOOLBAR_NAMESPACE}:`);
}

type Ring = NonNullable<ToolbarView["ring"]>;

/** The ring sits on the same square canvas as the rings card's outer ring, so the two read as one. */
const CANVAS = RING_CANVAS;
const CENTRE = CANVAS / 2;
const PAD = CENTRE - OUTER_RADIUS;

/** The hole is about 120 across: three digits and four need a smaller face, as on `ringsSvg`. */
function percentSize(percent: number): number {
    return percent >= 1000 ? 22 : percent >= 100 ? 30 : 38;
}

export function toolbarRingSvg(ring: Ring): string {
    // Exempt is grey whatever the stored state says: the week carries no requirement.
    const colours = OUTER_COLOURS[ring.exempt ? "leave" : ring.state];
    const share = ring.target > 0 ? ring.minutes / ring.target : ring.minutes > 0 ? 1 : 0;
    const progress = ring.exempt ? 0 : Math.max(0, share);
    // Rounded as everywhere else, but somebody a minute short never reads 100%.
    const percent = Math.max(0, Math.round(progress * 100));
    const shown = ring.minutes < ring.target ? Math.min(99, percent) : percent;
    const label = ring.exempt ? "exempt" : `${shown}%`;
    const size = ring.exempt ? 24 : percentSize(shown);

    return `<svg xmlns="http://www.w3.org/2000/svg" width="${CANVAS}" height="${CANVAS}" viewBox="0 0 ${CANVAS} ${CANVAS}">
    <defs>${panelDefs(CANVAS, CANVAS)}${arcGradient("toolbar", colours)}
    </defs>
    ${panelGround(CANVAS, CANVAS)}
    ${ringMarkup("toolbar", OUTER_RADIUS, progress, colours)}
    <text x="${CENTRE}" y="${CENTRE + size / 3}" fill="${SURFACE.text}" font-size="${size}" font-family="${FONT_STACK}" font-weight="bold" letter-spacing="-0.8" text-anchor="middle">${escapeXml(label)}</text>
    ${panelRim(CANVAS, CANVAS)}
</svg>`;
}

const ringCache = new LruCache<string, Buffer>(256);

export function renderToolbarRing(ring: Ring): Buffer {
    const key = [ring.minutes, ring.target, ring.exempt ? "leave" : ring.state, ring.exempt ? 1 : 0].join(":");
    const hit = ringCache.get(key);
    if (hit) return hit;
    const png = Buffer.from(
        new Resvg(toolbarRingSvg(ring), { fitTo: { mode: "width", value: CANVAS * 2 }, font: FONT_OPTIONS })
            .render()
            .asPng()
    );
    ringCache.set(key, png);
    return png;
}

const ACCENT: Record<ToolbarAccent, number> = {
    onShift: COLOUR.onShift,
    away: COLOUR.away,
    settled: COLOUR.settled,
    inProgress: COLOUR.inProgress
};

const BUTTONS: Record<ToolbarButtonId, { label: string; emoji: string; style: ButtonStyle }> = {
    start: { label: "Start shift", emoji: EMOJI.onShift, style: ButtonStyle.Success },
    end: { label: "End shift", emoji: EMOJI.endShift, style: ButtonStyle.Danger },
    stats: { label: "My stats", emoji: "📊", style: ButtonStyle.Secondary },
    leaderboard: { label: "Leaderboard", emoji: "📈", style: ButtonStyle.Secondary },
    leaveRequest: { label: "Request leave", emoji: "📆", style: ButtonStyle.Secondary },
    leaveCancel: { label: "Cancel leave", emoji: "📆", style: ButtonStyle.Secondary },
    leaveEnd: { label: "End leave early", emoji: EMOJI.welcome, style: ButtonStyle.Secondary }
};

function describeRing(ring: Ring): string {
    return ring.exempt
        ? "This week is exempt."
        : `${ring.minutes} of ${ring.target} activity minutes this week.`;
}

export function toolbarCard(view: ToolbarView): RenderedMessage {
    const body = text([`### ${view.heading}`, ...view.lines.map((line) => `-# ${line}`)].join("\n"));

    const row = new ActionRowBuilder<ButtonBuilder>().addComponents(
        view.buttons.map((id) =>
            new ButtonBuilder()
                .setCustomId(toolbarButtonId(id))
                .setLabel(BUTTONS[id].label)
                .setEmoji({ name: BUTTONS[id].emoji })
                .setStyle(BUTTONS[id].style)
        )
    );

    const container = new ContainerBuilder().setAccentColor(ACCENT[view.accent]);

    // Outside Moderation there is no ring, so no thumbnail and no file.
    if (!view.ring) {
        container.addTextDisplayComponents(body).addActionRowComponents(row);
        return { components: [container], files: [], flags: V2_FLAGS | MessageFlags.SuppressNotifications };
    }

    const description = describeRing(view.ring);
    const section = new SectionBuilder()
        .addTextDisplayComponents(body)
        .setThumbnailAccessory(
            new ThumbnailBuilder().setURL(`attachment://${TOOLBAR_RING_FILE}`).setDescription(description)
        );
    container.addSectionComponents(section).addActionRowComponents(row);

    return {
        components: [container],
        files: [new AttachmentBuilder(renderToolbarRing(view.ring), { name: TOOLBAR_RING_FILE, description })],
        flags: V2_FLAGS | MessageFlags.SuppressNotifications
    };
}

