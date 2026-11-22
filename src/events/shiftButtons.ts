import { MessageFlags, type ButtonInteraction, type Client } from "discord.js";
import type { StaffBotConfig } from "../config/guildConfig.js";
import type { StaffDoc } from "../db/types.js";
import { fetchPublicMember, resolveTier, type Tier } from "../domain/permissions.js";
import { findStaffByDiscordId, needsRingFace, needsTimezone } from "../domain/staff.js";
import { beginShift } from "../services/shiftService.js";
import {
    errorCard,
    faceSetupCard,
    timezoneSetupCard,
    type RenderedMessage
} from "../render/cards.js";
import { FACES } from "../render/faces.js";
import { respond, sendOptions } from "../discord/respond.js";
import { staffDisplayName } from "../discord/displayName.js";

/**
 * How a button refusal or onboarding card answers. `update` replaces the card
 * the button sat on (the shift reminder: nothing left to press twice).
 * `reply` answers beside it, ephemerally, so a card that must stay where it is —
 * the DM toolbar — is never overwritten by a refusal.
 */
export type ButtonAnswerMode = "update" | "reply";

/**
 * The gate every staff button passes before it runs a command's path: the
 * member holds a tier and has a staff record that is on the team, and both
 * onboarding questions are answered. Answers the interaction itself whenever it
 * refuses or asks, and returns null; otherwise touches nothing, so the caller
 * may still open a modal.
 *
 * `tierOf` decides the tier: roles alone by default, which is what the shift
 * reminder has always checked. The toolbar passes `resolveTierAllowingLeave`,
 * the dispatcher's own rule, so End leave early still works for somebody whose
 * roles their leave removed.
 */
export async function staffForButton(
    client: Client,
    config: StaffBotConfig,
    interaction: ButtonInteraction,
    mode: ButtonAnswerMode,
    tierOf: (
        userId: string,
        member: Awaited<ReturnType<typeof fetchPublicMember>>,
        config: StaffBotConfig
    ) => Tier | Promise<Tier> = resolveTier
): Promise<StaffDoc | null> {
    const answer = async (card: RenderedMessage): Promise<void> => {
        if (mode === "update") {
            await interaction.update(sendOptions(card) as never);
            return;
        }
        await respond(interaction, { ...card, flags: card.flags | MessageFlags.Ephemeral });
    };

    const member = await fetchPublicMember(client, config, interaction.user.id);
    const staff = await findStaffByDiscordId(interaction.user.id);
    if ((await tierOf(interaction.user.id, member, config)) === "none" || !staff) {
        await answer(errorCard("You no longer hold the Moderation Department role."));
        return null;
    }
    // Retired: off the team. Nothing a staff button does is theirs to do, and
    // a toolbar or reminder left in their DM must not act as if they were back.
    if (!staff.active) {
        await answer(errorCard("You are no longer on the Moderation team."));
        return null;
    }

    if (needsTimezone(staff)) {
        await answer(timezoneSetupCard(interaction.guildId));
        return null;
    }
    if (needsRingFace(staff)) {
        await answer(faceSetupCard(FACES, interaction.guildId));
        return null;
    }
    return staff;
}

/**
 * `shift:start`, the button on the reminder DM. It runs `/shift start` from a
 * card: the same tier, the same onboarding gates, and `beginShift` itself, so
 * leave, an open shift and an offline status refuse it as they refuse the
 * command. Its answer replaces the reminder, which leaves nothing to press twice.
 */
export async function handleShiftButton(
    client: Client,
    config: StaffBotConfig,
    interaction: ButtonInteraction,
    action: string
): Promise<void> {
    if (action !== "start") return;

    const staff = await staffForButton(client, config, interaction, "update");
    if (!staff) return;

    await interaction.deferUpdate();
    const displayName = await staffDisplayName(
        client,
        config,
        interaction.user.id,
        interaction.user.username
    );
    const result = await beginShift(client, config, staff, displayName, interaction.guildId);
    await respond(interaction, result.card);
}
