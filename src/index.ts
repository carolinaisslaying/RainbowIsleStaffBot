import { Events } from "discord.js";
import { assertEnvironment, env } from "./config/env.js";
import { connectDatabase, closeDatabase } from "./db/client.js";
import { ensureConfigDocument, loadConfig } from "./config/guildConfig.js";
import { assertAppealsRoleHierarchy, assertRoleHierarchy, createClient } from "./discord/client.js";
import { cacheGuildNames } from "./discord/guildNames.js";
import { registerCommands } from "./commands/index.js";
import { registerInteractionHandler } from "./events/interactionCreate.js";
import { registerMessageHandler } from "./events/messageCreate.js";
import { registerPresenceHandler } from "./events/presenceUpdate.js";
import { registerSotwMemberHandler } from "./events/sotwMembers.js";
import { registerRetirementHandler } from "./events/retirementMembers.js";
import { registerToolbarDmHandler } from "./events/toolbarDm.js";
import { toolbarsOnBoot } from "./services/toolbarService.js";
import { runRetirementSweep } from "./services/retirementService.js";
import { reconcileOnBoot } from "./jobs/reconcile.js";
import { removeBotStaffRecords } from "./services/botRecordCleanup.js";
import { registerJobs } from "./jobs/index.js";
import { stopScheduler } from "./jobs/scheduler.js";
import { startApiServer } from "./api/server.js";
import { warmTimezoneIndexes } from "./time/timezones.js";
import { log } from "./log.js";

/** Kept so shutdown can close it rather than relying on process.exit. */
let apiServer: ReturnType<typeof startApiServer> = null;

async function main(): Promise<void> {
    assertEnvironment();

    // Built once at startup so no member pays for it inside an autocomplete.
    warmTimezoneIndexes();

    await connectDatabase();
    await ensureConfigDocument();
    const config = await loadConfig();

    const client = createClient();

    registerInteractionHandler(client);
    registerMessageHandler(client);
    registerPresenceHandler(client);
    registerSotwMemberHandler(client);
    registerRetirementHandler(client);
    registerToolbarDmHandler(client);

    client.once(Events.ClientReady, async (ready) => {
        log.info(`Logged in as ${ready.user.tag}`);

        // Resolve both server names up front so every card and DM calls them
        // whatever they are actually called.
        await cacheGuildNames(client, config);

        // Register commands FIRST, before anything that can fail.
        //
        // The hierarchy check below can fail for reasons that are only fixable
        // with /config set, such as a mistyped or deleted role ID. If a
        // failure there stopped registration, the operator would be left with a
        // bot that has no commands and no way to correct the config that broke
        // it. Registration must not depend on the guild being correct.
        await registerCommands(config);

        // The bot's highest role must sit above every role it manages, or role
        // changes fail silently at exactly the wrong moment. The spec asks for a
        // fatal error logged at startup, which is what this is: loud, repeated
        // in the logs, and leaving the bot running so /config remains reachable
        // to fix it. Role writes already fail safe and are logged individually.
        const hierarchyOk = await assertRoleHierarchy(client, config);
        if (!hierarchyOk) {
            log.error(
                "FATAL: role hierarchy or permissions are wrong in the public guild. " +
                    "Role changes WILL fail until this is fixed. Move the bot's role above " +
                    "every managed role, or correct the role IDs with /config set. " +
                    "The bot is still running so that /config is reachable."
            );
        }
        // The appeals server only matters to leave, so a fault there is logged
        // and the rest of the bot carries on.
        if (!(await assertAppealsRoleHierarchy(client, config))) {
            log.error(
                "Leave can't take or give back roles in the appeals server until the bot is " +
                    "there with Manage Roles, above every role it manages."
            );
        }

        // A bot is never staff. Any record one picked up goes before anything
        // reconciles, rolls up or ranks it. A failure here must not stop boot.
        try {
            const removed = await removeBotStaffRecords(client);
            if (removed > 0) log.warn(`Removed ${removed} staff record(s) belonging to bots.`);
        } catch (error) {
            log.error("Checking for staff records that belong to bots failed", error);
        }

        // Who is on the team, before anything reconciles, rolls up or assesses
        // them. A failure here must not stop boot.
        try {
            await runRetirementSweep(client, config);
        } catch (error) {
            log.error("Checking who is on the team failed", error);
        }

        // Mandatory, and before the schedulers start touching anything.
        await reconcileOnBoot(client, config);

        // After reconcile, so every toolbar draws the shifts it kept. Edits in
        // place and never moves one, so a restart adds no unread. Not awaited:
        // one DM per member must not hold the jobs back.
        void toolbarsOnBoot(client, config).catch((error) =>
            log.error("Bringing the toolbars up to date at boot failed", error)
        );

        await registerJobs(client);
        apiServer = startApiServer();

        // Said once, loudly, because a deployment left with this on is one
        // mistyped fortnight number away from deleting real history.
        if (env.devDangerousCommands) {
            log.warn(
                "DEV_DANGEROUS_COMMANDS is on: /dev purge can delete real assessment records. " +
                    "Unset it when you are done."
            );
        }

        log.info("Rainbow Isle staff bot is ready.");
    });

    client.on(Events.Error, (error) => log.error("Discord client error", error));
    client.on(Events.Warn, (warning) => log.warn(`Discord warning: ${warning}`));

    await client.login(env.discordToken);

    for (const signal of ["SIGINT", "SIGTERM"] as const) {
        process.on(signal, () => {
            log.info(`Received ${signal}, shutting down.`);
            void shutdown(client);
        });
    }
}

async function shutdown(client: ReturnType<typeof createClient>): Promise<void> {
    stopScheduler();

    // Stop accepting requests before the database goes, or an in-flight one
    // fails on a closed client and logs an error that describes the shutdown
    // rather than a fault.
    if (apiServer) {
        await new Promise<void>((resolve) => {
            apiServer?.close(() => resolve());
            // close() waits for keep-alive connections to drain, which a held
            // socket can delay indefinitely. The shutdown is not allowed to
            // hang on one.
            setTimeout(resolve, 5000).unref?.();
        });
    }

    try {
        await client.destroy();
    } catch (error) {
        log.debug("Error destroying client", error);
    }
    await closeDatabase();
    process.exit(process.exitCode ?? 0);
}

process.on("unhandledRejection", (reason) => {
    log.error("Unhandled promise rejection", reason);
});

main().catch((error) => {
    log.error("Fatal startup error", error);
    process.exit(1);
});
