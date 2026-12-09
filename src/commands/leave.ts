import {
    SlashCommandBuilder,
    type ButtonInteraction,
    type ChatInputCommandInteraction
} from "discord.js";
import { leadReaches, scopeDepartments } from "../domain/departments.js";
import { ContainerBuilder } from "discord.js";
import type { Command } from "./types.js";
import {
    currentAndUpcomingLeave,
    activeLeaveFor,
    pendingOrApprovedLeaveFor
} from "../domain/leave.js";
import { findStaffById } from "../domain/staff.js";
import type { StaffDoc } from "../db/types.js";
import type { StaffBotConfig } from "../config/guildConfig.js";
import { isLeadOrAbove } from "../domain/permissions.js";
import { EMOJI } from "../render/emoji.js";
import { containersMessage, errorCard, leaveReturnConfirmCard, text } from "../render/cards.js";
import { leaveExtendModal, leaveRequestModal, leaveWithdrawModal } from "../render/modals.js";
import { defer, respond } from "../discord/respond.js";
import { ts } from "../time/format.js";
import { formatForInput, inputExample } from "../time/input.js";
import { cmd } from "../discord/commandMentions.js";
import { COLOUR } from "../render/theme.js";

/**
 * Ask a member whether they really want their leave ended. Used by `/leave end`
 * and by the DM toolbar's button, so the two cannot differ.
 */
export async function startLeaveEnd(
    interaction: ChatInputCommandInteraction | ButtonInteraction,
    staff: StaffDoc
): Promise<void> {
    const active = await activeLeaveFor(staff._id);
    if (!active) {
        await respond(interaction, errorCard("You have no active leave to end."));
        return;
    }
    await respond(interaction, leaveReturnConfirmCard(active._id.toHexString()));
}

/**
 * Open the leave request form, or say why there is nothing to request. Used by
 * `/leave request` and the DM toolbar's Request leave, so the two cannot differ.
 *
 * A modal is the reply, and it cannot follow a defer, so nothing may touch the
 * interaction before this is called.
 */
export async function openLeaveRequest(
    interaction: ChatInputCommandInteraction | ButtonInteraction,
    staff: StaffDoc,
    config: StaffBotConfig
): Promise<void> {
    const zone = staff.timezone ?? config.accountingTimezone;
    const existing = await pendingOrApprovedLeaveFor(staff._id);
    if (existing.length > 0) {
        const held = existing[0];
        await respond(
            interaction,
            errorCard(
                `You already have leave **${held.status}**, ` +
                    `${ts(held.startDate, "D")} to ` +
                    `${ts(held.endDate, "D")}. Use ` +
                    `${cmd("leave extend", interaction.guildId)} to move the return ` +
                    `date, or ${cmd("leave cancel", interaction.guildId)} to call it off ` +
                    "before it starts."
            )
        );
        return;
    }
    await interaction.showModal(leaveRequestModal(zone, inputExample(new Date(), zone)));
}

/**
 * Open the form that cancels leave before it starts, or say why there is
 * nothing to cancel. Used by `/leave cancel` and the DM toolbar's Cancel leave.
 * Same rule as `openLeaveRequest`: nothing may touch the interaction first.
 */
export async function openLeaveCancel(
    interaction: ChatInputCommandInteraction | ButtonInteraction,
    staff: StaffDoc,
    config: StaffBotConfig
): Promise<void> {
    const zone = staff.timezone ?? config.accountingTimezone;
    // One leave at a time, so there is at most one to cancel. Leave that has
    // started is ended, not cancelled: roles are involved by then, and
    // /leave end is the command that gives them back.
    const held = await pendingOrApprovedLeaveFor(staff._id);
    const upcoming = held.find(
        (record) => record.status === "pending" || record.status === "approved"
    );
    if (!upcoming) {
        await respond(
            interaction,
            errorCard(
                held.some((record) => record.status === "active")
                    ? "Your leave has already started, so it can't be cancelled. Use " +
                          `${cmd("leave end", interaction.guildId)} to come back.`
                    : "You have no upcoming leave to cancel."
            )
        );
        return;
    }
    await interaction.showModal(
        leaveWithdrawModal(
            upcoming._id.toHexString(),
            (upcoming.status === "pending"
                ? "Your request, still waiting on an Executive:"
                : "Your approved leave:") +
                ` **${formatForInput(upcoming.startDate, zone)}** to ` +
                `**${formatForInput(upcoming.endDate, zone)}** (${zone}).`
        )
    );
}

/**
 * Leave, as five verbs.
 *
 * Requesting and extending both open a modal rather than taking slash command
 * options. Dates and times belong together in one form with room to explain the
 * format, and the reason needs more than the single line a string option gives
 * it. The modal submission is handled in events/leaveModals.ts, which is also
 * where every validity rule lives, so the two entry points cannot disagree.
 */
export const leaveCommand: Command = {
    tier: "staff",
    data: new SlashCommandBuilder()
        .setName("leave")
        .setDescription("Request, extend, cancel, end or list leave")
        .addSubcommand((sub) =>
            sub.setName("request").setDescription("Request leave. Opens a form.")
        )
        .addSubcommand((sub) =>
            sub.setName("extend").setDescription("Ask for a later return date. An Executive approves it.")
        )
        .addSubcommand((sub) =>
            sub.setName("cancel").setDescription("Cancel your leave before it starts")
        )
        .addSubcommand((sub) => sub.setName("end").setDescription("End your leave and come back"))
        .addSubcommand((sub) =>
            sub.setName("list").setDescription("Current and upcoming leave (Lead and Executive)")
        ),

    async execute({ client, config, interaction, staff, tier, membership }) {
        const sub = interaction.options.getSubcommand();
        const zone = staff.timezone ?? config.accountingTimezone;
        const now = new Date();

        if (sub === "request") {
            await openLeaveRequest(interaction, staff, config);
            return;
        }

        if (sub === "extend") {
            const candidates = await pendingOrApprovedLeaveFor(staff._id);
            const extendable = candidates.find(
                (record) => record.status === "approved" || record.status === "active"
            );
            if (!extendable) {
                await respond(
                    interaction,
                    errorCard(
                        "You have no approved or active leave to extend. A request still " +
                            "waiting on an Executive cannot be extended: wait for the decision, " +
                            "and extend it after."
                    )
                );
                return;
            }
            if (extendable.pendingExtension) {
                await respond(
                    interaction,
                    errorCard(
                        "You already asked to extend this leave to " +
                            `${ts(extendable.pendingExtension.endDate, "f")}. An Executive ` +
                            "decides that first, and you hear back either way."
                    )
                );
                return;
            }
            await interaction.showModal(
                leaveExtendModal(
                    extendable._id.toHexString(),
                    zone,
                    formatForInput(extendable.endDate, zone),
                    inputExample(now, zone)
                )
            );
            return;
        }

        if (sub === "cancel") {
            await openLeaveCancel(interaction, staff, config);
            return;
        }

        if (sub === "end") {
            await startLeaveEnd(interaction, staff);
            return;
        }

        // list
        if (!isLeadOrAbove(tier)) {
            await respond(interaction, errorCard("Listing leave requires Lead or Executive."));
            return;
        }

        await defer(interaction, true);
        const isExecutive = tier === "executive";
        // A Lead sees the leave of people in the departments they lead, by the
        // rule /warnings view uses; an Executive sees everybody's.
        const records = [];
        for (const record of await currentAndUpcomingLeave()) {
            const subject = await findStaffById(record.staffId);
            if (isExecutive || (subject && leadReaches(tier, membership.leads, scopeDepartments(subject)))) {
                records.push(record);
            }
        }

        const container = new ContainerBuilder()
            .setAccentColor(COLOUR.report)
            .addTextDisplayComponents(text(`## Current and upcoming leave`));

        if (records.length === 0) {
            container.addTextDisplayComponents(text("_Nobody is on or scheduled for leave._"));
        } else {
            const lines: string[] = [];
            for (const record of records) {
                const subject = await findStaffById(record.staffId);
                // Leave reasons are Executive only, per the permission tiers.
                const reason = isExecutive ? `, ${record.reason.split("\n")[0]}` : "";
                lines.push(
                    `<@${subject?.discordId ?? "unknown"}>, **${record.status}**, ` +
                        `${ts(record.startDate, "f")} to ` +
                        `${ts(record.endDate, "f")}${reason}` +
                        (record.pendingExtension
                            ? `, extension to ${ts(record.pendingExtension.endDate, "D")} waiting`
                            : "")
                );
            }
            container.addTextDisplayComponents(text(lines.join("\n")));
            if (!isExecutive) {
                container.addTextDisplayComponents(
                    text("-# Reasons are visible to Executives only.")
                );
            }
        }

        await respond(interaction, containersMessage([container]));
    }
};
