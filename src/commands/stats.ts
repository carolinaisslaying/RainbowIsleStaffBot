import { scopeTier } from "../domain/departments.js";
import { SlashCommandBuilder, type Client } from "discord.js";
import type { StaffBotConfig } from "../config/guildConfig.js";
import type { StaffDoc } from "../db/types.js";
import type { Command, CommandContext } from "./types.js";
import { findStaffByDiscordId } from "../domain/staff.js";
import {
    computeStreak,
    currentWeekStats,
    leaveNoteFor,
    weekWindowFor
} from "../domain/weekly.js";
import { isLeadOrAbove } from "../domain/permissions.js";
import { weekRingFor } from "../domain/carryOver.js";
import { timesHeld } from "../domain/staffOfWeek.js";
import { toHolderRecord, weeksHeldBy } from "../domain/staffOfWeekStore.js";
import { errorCard, noticeCard, ringCard, type RenderedMessage } from "../render/cards.js";
import { withRetiredLine } from "../render/retired.js";
import { defer, respond } from "../discord/respond.js";
import { staffDisplayName } from "../discord/displayName.js";
import { showLeaderboard } from "./leaderboard.js";

export const statsCommand: Command = {
    tier: "staff",
    departments: ["moderation"],
    data: new SlashCommandBuilder()
        .setName("stats")
        .setDescription("Your activity rings and the team leaderboard")
        .addSubcommand((sub) =>
            sub
                .setName("rings")
                .setDescription("This week's activity rings")
                .addUserOption((option) =>
                    option
                        .setName("user")
                        .setDescription("Whose rings. Defaults to you. (Lead and Executive)")
                        .setRequired(false)
                )
        )
        .addSubcommand((sub) =>
            sub
                .setName("leaderboard")
                .setDescription("Activity minutes, ranked")
                .addStringOption((option) =>
                    option
                        .setName("scope")
                        .setDescription("Which window. Defaults to this week.")
                        .addChoices(
                            { name: "week", value: "week" },
                            { name: "fortnight", value: "fortnight" },
                            { name: "alltime", value: "alltime" }
                        )
                        .setRequired(false)
                )
                .addIntegerOption((option) =>
                    option
                        .setName("page")
                        .setDescription("Page number")
                        .setMinValue(1)
                        .setRequired(false)
                )
        ),

    async execute(context) {
        if (context.interaction.options.getSubcommand() === "leaderboard") {
            await showLeaderboard(context);
            return;
        }
        await showRings(context);
    }
};

async function showRings({ client, config, interaction, staff, tier, membership }: CommandContext) {
    const target = interaction.options.getUser("user");
    const isSelf = !target || target.id === interaction.user.id;

    // Self is always permitted. Anyone else needs a Moderation Lead or an
    // Executive: rings are Moderation's, and so is reading somebody else's.
    if (!isSelf && !isLeadOrAbove(scopeTier(tier, membership.leads, "moderation"))) {
        await respond(
            interaction,
            errorCard("Viewing another member's rings requires Lead or Executive.")
        );
        return;
    }

    await defer(interaction, false);

    const subject = isSelf ? staff : await findStaffByDiscordId(target.id);
    if (!subject) {
        await respond(
            interaction,
            noticeCard("No staff record", `<@${target?.id}> is not tracked as Moderation staff.`)
        );
        return;
    }

    await respond(
        interaction,
        isSelf
            ? await ownRingCard(client, config, subject, interaction.user.username)
            : // The subject's handle, not the viewer's. A Lead looking at
              // someone who has left both servers used to get their own name
              // on the other member's card.
              await ringCardOf(client, config, subject, target.username)
    );
}

/**
 * A member's own ring card, as `/stats rings` draws it for them. The DM
 * toolbar's My stats button sends the same card.
 */
export async function ownRingCard(
    client: Client,
    config: StaffBotConfig,
    staff: StaffDoc,
    fallbackName: string
): Promise<RenderedMessage> {
    return ringCardOf(client, config, staff, fallbackName);
}

async function ringCardOf(
    client: Client,
    config: StaffBotConfig,
    subject: StaffDoc,
    fallbackName: string
): Promise<RenderedMessage> {
    const window = weekWindowFor(new Date(), config);
    const stats = await currentWeekStats(subject._id, config);
    const streak = await computeStreak(subject._id, config);
    const ring = await weekRingFor(subject, stats, config);

    const held = timesHeld(
        (await weeksHeldBy(subject._id)).map((doc) => ({
            weekStart: doc.weekStart,
            ...(toHolderRecord(doc) ?? { holders: [], removedHolders: [] })
        })),
        subject._id.toHexString()
    );

    return withRetiredLine(ringCard({
        staffId: subject._id.toHexString(),
        displayName: await staffDisplayName(client, config, subject.discordId, fallbackName),
        weekStart: window.start,
        weekEnd: window.end,
        activityMinutes: stats.activityMinutes,
        activityTarget: ring.activityTarget,
        carriedMinutes: ring.carriedMinutes,
        shiftMs: stats.shiftMs,
        shiftTargetHours: config.weeklyShiftTargetHours,
        activeDays: stats.activeDays,
        activeDaysTarget: config.weeklyActiveDaysTarget,
        state: ring.state,
        softRingsEnabled: config.softRingsEnabled,
        face: subject.ringFace,
        streak,
        staffOfWeek: { times: held.count, last: held.last },
        footnote: leaveNoteFor(stats, config.minimumLeaveDays)
    }), subject);
}
