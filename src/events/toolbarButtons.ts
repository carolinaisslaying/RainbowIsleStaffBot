import { MessageFlags, type ButtonInteraction, type Client } from "discord.js";
import { inDepartment, scopeTier } from "../domain/departments.js";
import type { StaffBotConfig } from "../config/guildConfig.js";
import { fetchPublicMember, membershipOf, resolveTierAllowingLeave } from "../domain/permissions.js";
import { beginShift, finishShift } from "../services/shiftService.js";
import { noticeCard, type RenderedMessage } from "../render/cards.js";
import { defer, followUp, respond } from "../discord/respond.js";
import { tryDm } from "../discord/roles.js";
import { staffDisplayName } from "../discord/displayName.js";
import { ownRingCard } from "../commands/stats.js";
import { renderLeaderboard } from "../commands/leaderboard.js";
import { openLeaveCancel, openLeaveRequest, startLeaveEnd } from "../commands/leave.js";
import { staffForButton } from "./shiftButtons.js";
import { refreshToolbarSoon } from "../services/toolbarService.js";

/**
 * The DM toolbar's buttons (`toolbar:<id>`). Each runs the path of the command
 * it stands for, behind the same gate (`staffForButton`, with the dispatcher's
 * own tier rule), so a button never checks less than its command.
 *
 * Nothing here ever replaces the toolbar. Refusals, questions and the two
 * read-only views are ephemeral replies beside it; Start and End shift post
 * their usual card into the DM as an ordinary message, and the DM handler moves
 * the toolbar beneath it.
 */
export async function handleToolbarButton(
    client: Client,
    config: StaffBotConfig,
    interaction: ButtonInteraction,
    action: string
): Promise<void> {
    const staff = await staffForButton(client, config, interaction, "reply", resolveTierAllowingLeave);
    if (!staff) return;

    // A modal is the reply and cannot follow a defer, so these two go before
    // anything else touches the interaction.
    if (action === "leaveRequest") {
        await openLeaveRequest(interaction, staff, config);
        return;
    }
    if (action === "leaveCancel") {
        await openLeaveCancel(interaction, staff, config);
        return;
    }

    if (action === "leaveEnd") {
        await startLeaveEnd(interaction, staff);
        return;
    }

    if (action === "start" || action === "end") {
        // Acknowledged without a reply, so the toolbar stays exactly as it is
        // until the refresh that follows the shift change redraws it.
        await interaction.deferUpdate();
        const displayName = await staffDisplayName(
            client,
            config,
            interaction.user.id,
            interaction.user.username
        );

        if (action === "start") {
            const result = await beginShift(client, config, staff, displayName, interaction.guildId);
            if (!result.ok) {
                await followUp(interaction, ephemeral(result.card));
                return;
            }
            await postIntoDm(client, interaction, result.card);
            return;
        }

        const card = await finishShift(client, config, staff, displayName, "manual");
        if (!card) {
            await followUp(
                interaction,
                noticeCard("No open shift", "You are not on shift right now.", { ephemeral: true })
            );
            return;
        }
        await postIntoDm(client, interaction, card);
        return;
    }

    // Stats and Leaderboard are Moderation's. A toolbar drawn before somebody
    // left Moderation can still carry them until it is redrawn.
    if ((action === "stats" || action === "leaderboard") && !inDepartment(staff, "moderation")) {
        await respond(
            interaction,
            noticeCard("Rings are for the Moderation team", "You aren't in Moderation, so you have no rings.", {
                ephemeral: true
            })
        );
        refreshToolbarSoon(client, staff._id);
        return;
    }

    if (action === "stats") {
        await defer(interaction, true);
        await respond(
            interaction,
            await ownRingCard(client, config, staff, interaction.user.username)
        );
        return;
    }

    if (action === "leaderboard") {
        await defer(interaction, true);
        const member = await fetchPublicMember(client, config, interaction.user.id);
        const tier = scopeTier(
            await resolveTierAllowingLeave(interaction.user.id, member, config),
            membershipOf(member, config).leads,
            "moderation"
        );
        await respond(
            interaction,
            // Always a private reply here, so the footnote says so.
            await renderLeaderboard(client, config, staff, tier, "week", 1, false, true)
        );
    }
}

function ephemeral(card: RenderedMessage): RenderedMessage {
    return { ...card, flags: card.flags | MessageFlags.Ephemeral };
}

/**
 * A shift card goes into the DM as a record, not as a reply only this click
 * can see: it is what `/shift start` and `/shift end` show, and the toolbar
 * moves under it. A closed DM falls back to an ephemeral copy, so the result
 * is never lost.
 */
async function postIntoDm(
    client: Client,
    interaction: ButtonInteraction,
    card: RenderedMessage
): Promise<void> {
    const sent = await tryDm(client, interaction.user.id, {
        components: card.components,
        files: card.files,
        // The member is looking at this DM already, so it does not buzz.
        flags: (card.flags & ~MessageFlags.Ephemeral) | MessageFlags.SuppressNotifications
    });
    if (!sent) await followUp(interaction, ephemeral(card));
}
