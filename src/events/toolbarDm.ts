import { ChannelType, Events, type Client, type Message } from "discord.js";
import { findStaffByDiscordId } from "../domain/staff.js";
import { shouldMoveFor } from "../domain/toolbarQueue.js";
import { isToolbarCustomId } from "../render/toolbar.js";
import { pokeToolbar } from "../services/toolbarService.js";
import { log } from "../log.js";

/** Whether any button on the message, nested in containers and sections, is a toolbar button. */
function carriesToolbarButtons(message: Message): boolean {
    const walk = (component: unknown): boolean => {
        if (!component || typeof component !== "object") return false;
        const c = component as { customId?: unknown; components?: unknown[]; accessory?: unknown };
        if (typeof c.customId === "string" && isToolbarCustomId(c.customId)) return true;
        if (Array.isArray(c.components) && c.components.some(walk)) return true;
        return walk(c.accessory);
    };
    return message.components.some(walk);
}

/**
 * Anything arriving in a staff member's DM with the bot, from either side,
 * buries the toolbar, so it pokes a debounced move. Only the fact that a message
 * arrived is used: content is never read, and the DirectMessages intent does not
 * carry it without MessageContent anyway.
 */
export function registerToolbarDmHandler(client: Client): void {
    client.on(Events.MessageCreate, async (message: Message) => {
        try {
            const channel = message.channel;
            if (!channel.isDMBased() || channel.type !== ChannelType.DM) return;

            const discordId = message.author.bot ? channel.recipientId : message.author.id;
            if (!discordId) return;

            const staff = await findStaffByDiscordId(discordId);
            if (!staff || !staff.active) return;

            const move = shouldMoveFor({
                messageId: message.id,
                storedToolbarId: staff.toolbar?.messageId ?? null,
                authorIsBot: message.author.bot,
                carriesToolbarButtons: message.author.bot && carriesToolbarButtons(message)
            });
            if (move) pokeToolbar(client, staff._id);
        } catch (error) {
            log.error("Handling a DM for the toolbar failed", error);
        }
    });
}
