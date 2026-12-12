import { collections } from "../db/client.js";
import { env } from "../config/env.js";
import { isValidTimezone } from "../time/timezones.js";
import { log } from "../log.js";

/**
 * Policy lives here, not in constants. Everything the spec calls "configurable"
 * is a key in this single document with the stated default.
 */

export interface StaffBotConfig {
    publicGuildId: string;
    staffGuildId: string;

    executiveRoles: string[];
    staffExecutivePingRole: string;
    staffRankRoles: string[];
    trialStaffRole: string;
    onLeaveRole: string;
    leaveChannelId: string;
    warningChannelId: string;
    minimumLeaveDays: number;

    moderationDepartmentRole: string;
    moderationLeadRoles: string[];
    moderationAvailabilityRole: string;
    trackedChannels: string[];
    reportChannelId: string;
    recapChannelId: string;
    leaderboardLogChannelId: string;

    weeklyTargetMinutes: number;
    weeklyShiftTargetHours: number;
    weeklyActiveDaysTarget: number;
    amberThresholdPercent: number;
    softRingsEnabled: boolean;
    assessmentDryRun: boolean;
    reviewExecutives: boolean;
    reviewReminderDays: number;
    warningExpiryDays: number;

    awayAfterMinutes: number;
    autoEndAfterAwayMinutes: number;
    maxShiftHours: number;
    shiftReminderMessages: number;
    shiftReminderWindowMinutes: number;
    shiftReminderCooldownHours: number;
    heatmapLookbackWeeks: number;
    callModUserCooldownMinutes: number;
    callModServerCooldownMinutes: number;

    communityDepartmentRole: string;
    communityLeadRoles: string[];
    ticketCategoryId: string;
    communityTicketPrefixes: string[];

    appealsDepartmentRole: string;
    appealsLeadRoles: string[];
    appealsGuildId: string;
    appealsServerStaffRole: string;
    appealsServerRankRoles: string[];
    appealsServerOnLeaveRole: string;
    appealsCategoryIds: string[];

    staffOfWeekRole: string;
    staffOfWeekChannelId: string;
    staffOfWeekColourPickerUrl: string;
    staffOfWeekAllowTrialStaff: boolean;
    staffOfWeekReminderOffsetMinutes: number;

    accountingTimezone: string;
    weekStartDay: number;
    fortnightAnchor: string;
}

type KeyKind =
    | "string"
    | "number"
    | "boolean"
    | "stringArray"
    | "textArray"
    | "timezone"
    | "isoDate"
    | "weekday"
    | "url";

/** What a value points at, so the UI can render and autocomplete it properly. */
export type KeyTarget = "guild" | "role" | "channel" | "plain";

/** How badly the bot needs this before it can do its job. */
export type KeyImportance = "required" | "recommended" | "optional";

export type KeyGroup =
    | "servers"
    | "team"
    | "moderation"
    | "targets"
    | "shifts"
    | "community"
    | "appeals"
    | "staffOfWeek"
    | "calendar";

interface KeySpec {
    kind: KeyKind;
    description: string;
    target: KeyTarget;
    importance: KeyImportance;
    group: KeyGroup;
    /** What breaks while this is unset. Shown in the setup checklist. */
    consequence?: string;
    min?: number;
    max?: number;
}

export const CONFIG_KEYS: Record<keyof StaffBotConfig, KeySpec> = {
    publicGuildId: {
        kind: "string",
        description: "The community server",
        target: "guild",
        importance: "required",
        group: "servers",
        consequence: "Nothing resolves at all"
    },
    staffGuildId: {
        kind: "string",
        description: "The staff server",
        target: "guild",
        importance: "required",
        group: "servers",
        consequence: "Executive commands have nowhere to live"
    },
    executiveRoles: {
        kind: "stringArray",
        description: "Decide leave, review assessments, change config",
        target: "role",
        importance: "required",
        group: "team",
        consequence: "Nobody can configure the bot or decide anything"
    },
    staffExecutivePingRole: {
        kind: "string",
        description: "Pinged in the staff server when something needs an Executive",
        target: "role",
        importance: "required",
        group: "team",
        consequence: "Leave requests and reviews wait without anybody being pinged"
    },
    staffRankRoles: {
        kind: "stringArray",
        description: "Rank roles in the community server, from every department. Leave removes the ones a member holds",
        target: "role",
        importance: "recommended",
        group: "team",
        consequence: "Leave removes department roles only, not ranks"
    },
    trialStaffRole: {
        kind: "string",
        description: "Worn by staff on trial in any department, in the community server",
        target: "role",
        importance: "optional",
        group: "team",
        consequence: "Nobody counts as on trial, so anybody can be Staff of the Week"
    },
    onLeaveRole: {
        kind: "string",
        description: "Worn while on approved leave",
        target: "role",
        importance: "recommended",
        group: "team",
        consequence: "Leave activates, but nobody can see who is away"
    },
    leaveChannelId: {
        kind: "string",
        description: "Leave requests awaiting an Executive decision",
        target: "channel",
        importance: "required",
        group: "team",
        consequence: "Leave requests have nowhere to post and nobody can approve one"
    },
    warningChannelId: {
        kind: "string",
        description: "Where every warning's card is kept, of either kind",
        target: "channel",
        importance: "recommended",
        group: "team",
        consequence: "Warnings still issue; there is just no durable log of them"
    },
    minimumLeaveDays: {
        kind: "number",
        description: "Shortest leave accepted, and the leave days that exempt a week",
        target: "plain",
        importance: "optional",
        group: "team",
        min: 1,
        max: 7
    },
    moderationDepartmentRole: {
        kind: "string",
        description: "Marks someone as Moderation staff",
        target: "role",
        importance: "required",
        group: "moderation",
        consequence: "Nobody resolves as staff and every command is refused"
    },
    moderationLeadRoles: {
        kind: "stringArray",
        description: "Moderation leads: a Lead over Moderation and nobody else",
        target: "role",
        importance: "recommended",
        group: "moderation",
        consequence: "Moderation has no Lead"
    },
    moderationAvailabilityRole: {
        kind: "string",
        description: "Worn while a moderator is on shift, and pinged by /callmod",
        target: "role",
        importance: "required",
        group: "moderation",
        consequence: "Shifts open, but nothing shows who is available and /callmod pings nobody"
    },
    trackedChannels: {
        kind: "stringArray",
        description:
            "Channels, or whole categories, where participation counts, in the community server",
        target: "channel",
        importance: "required",
        group: "moderation",
        consequence: "No activity minutes are ever credited"
    },
    reportChannelId: {
        kind: "string",
        description: "Fortnight report cards and assessment outcomes",
        target: "channel",
        importance: "required",
        group: "moderation",
        consequence: "Fortnight report cards have nowhere to post"
    },
    recapChannelId: {
        kind: "string",
        description: "The team's week, posted when the week closes",
        target: "channel",
        importance: "optional",
        group: "moderation",
        consequence: "No team summary is posted; members still get their own by DM"
    },
    leaderboardLogChannelId: {
        kind: "string",
        description:
            "Each closed week's leaderboard, kept as a record. Executive-only: it lists hidden members",
        target: "channel",
        importance: "optional",
        group: "moderation",
        consequence: "Closed weeks' standings are not kept anywhere"
    },
    weeklyTargetMinutes: {
        kind: "number",
        description: "Weekly minimum. A fortnight requires one per week that counts",
        target: "plain",
        importance: "optional",
        group: "targets",
        min: 1,
        max: 10080
    },
    weeklyShiftTargetHours: {
        kind: "number",
        description: "Middle ring target",
        target: "plain",
        importance: "optional",
        group: "targets",
        min: 1,
        max: 168
    },
    weeklyActiveDaysTarget: {
        kind: "number",
        description: "Inner ring target",
        target: "plain",
        importance: "optional",
        group: "targets",
        min: 1,
        max: 7
    },
    amberThresholdPercent: {
        kind: "number",
        description: "Amber floor, percent of the weekly minimum",
        target: "plain",
        importance: "optional",
        group: "targets",
        min: 1,
        max: 99
    },
    softRingsEnabled: {
        kind: "boolean",
        description: "Render the two soft rings",
        target: "plain",
        importance: "optional",
        group: "targets"
    },
    assessmentDryRun: {
        kind: "boolean",
        description: "Rehearse fortnight reviews without telling anyone",
        target: "plain",
        importance: "optional",
        group: "targets",
        consequence: "Reviews are rehearsals: cards post, nobody is DMed, nothing is issued"
    },
    reviewExecutives: {
        kind: "boolean",
        description:
            "Put Executives under the requirement in the fortnight review. Decided when a fortnight closes",
        target: "plain",
        importance: "optional",
        group: "targets"
    },
    reviewReminderDays: {
        kind: "number",
        description: "Days before one reminder about an unfinished review",
        target: "plain",
        importance: "optional",
        group: "targets",
        min: 1,
        max: 90
    },
    warningExpiryDays: {
        kind: "number",
        description: "Days an activity warning counts toward the total. Conduct warnings do not expire",
        target: "plain",
        importance: "optional",
        group: "targets",
        min: 1,
        max: 3650
    },
    awayAfterMinutes: {
        kind: "number",
        description: "Silence duration before marking as Away",
        target: "plain",
        importance: "optional",
        group: "shifts",
        min: 1,
        max: 240
    },
    autoEndAfterAwayMinutes: {
        kind: "number",
        description: "Away duration before the shift auto-ends",
        target: "plain",
        importance: "optional",
        group: "shifts",
        min: 1,
        max: 1440
    },
    maxShiftHours: {
        kind: "number",
        description: "Hard ceiling for a shift length",
        target: "plain",
        importance: "optional",
        group: "shifts",
        min: 1,
        max: 24
    },
    shiftReminderMessages: {
        kind: "number",
        description:
            "Off-shift messages in tracked channels before the bot DMs a reminder to start a shift. 0 turns it off",
        target: "plain",
        importance: "optional",
        group: "shifts",
        min: 0,
        max: 500
    },
    shiftReminderWindowMinutes: {
        kind: "number",
        description: "Minutes the bot counts those messages over",
        target: "plain",
        importance: "optional",
        group: "shifts",
        min: 1,
        max: 240
    },
    shiftReminderCooldownHours: {
        kind: "number",
        description: "Hours between two shift reminders to one member, at least",
        target: "plain",
        importance: "optional",
        group: "shifts",
        min: 1,
        max: 168
    },
    heatmapLookbackWeeks: {
        kind: "number",
        description: "Lookback period for coverage heatmap",
        target: "plain",
        importance: "optional",
        group: "shifts",
        min: 1,
        max: 52
    },
    callModUserCooldownMinutes: {
        kind: "number",
        description: "Minutes before one member can run /callmod again. 0 turns it off",
        target: "plain",
        importance: "optional",
        group: "shifts",
        min: 0,
        max: 1440
    },
    callModServerCooldownMinutes: {
        kind: "number",
        description: "Minutes before anybody in the community server can run /callmod again. 0 turns it off",
        target: "plain",
        importance: "optional",
        group: "shifts",
        min: 0,
        max: 1440
    },
    communityDepartmentRole: {
        kind: "string",
        description: "Marks someone as Community staff. Unset turns Community off",
        target: "role",
        importance: "optional",
        group: "community",
        consequence: "The bot treats Community staff as members of the public"
    },
    communityLeadRoles: {
        kind: "stringArray",
        description: "Community leads: a Lead over Community and nobody else",
        target: "role",
        importance: "optional",
        group: "community",
        consequence: "Community has no Lead"
    },
    ticketCategoryId: {
        kind: "string",
        description: "The category holding Moderation and Community tickets, in the community server",
        target: "channel",
        importance: "optional",
        group: "community",
        consequence: "Community tickets are not counted"
    },
    communityTicketPrefixes: {
        kind: "textArray",
        description: "Channel name prefixes that mark a Community ticket",
        target: "plain",
        importance: "optional",
        group: "community",
        consequence: "Community tickets are not counted"
    },
    appealsDepartmentRole: {
        kind: "string",
        description: "Marks someone as Appeals staff. Unset turns Appeals off",
        target: "role",
        importance: "optional",
        group: "appeals",
        consequence: "The bot treats Appeals staff as members of the public"
    },
    appealsLeadRoles: {
        kind: "stringArray",
        description: "Appeals leads: a Lead over Appeals and nobody else",
        target: "role",
        importance: "optional",
        group: "appeals",
        consequence: "Appeals has no Lead"
    },
    appealsGuildId: {
        kind: "string",
        description: "The appeals server",
        target: "guild",
        importance: "optional",
        group: "appeals",
        consequence: "Leave never touches roles in the appeals server, and nobody's appeals count"
    },
    appealsServerStaffRole: {
        kind: "string",
        description: "The base Appeals staff role in the appeals server, removed during leave",
        target: "role",
        importance: "optional",
        group: "appeals",
        consequence: "Leave strips no base role in the appeals server"
    },
    appealsServerRankRoles: {
        kind: "stringArray",
        description: "Appeals rank roles in the appeals server, removed during leave if held",
        target: "role",
        importance: "optional",
        group: "appeals",
        consequence: "Leave strips no rank roles in the appeals server"
    },
    appealsServerOnLeaveRole: {
        kind: "string",
        description:
            "Given to Appeals staff in the appeals server while on leave, so the appeals bot does not kick them. " +
            "Needs no permissions; place it above the appeals bot's role",
        target: "role",
        importance: "optional",
        group: "appeals",
        consequence: "Appeals staff on leave hold no role in the appeals server there"
    },
    appealsCategoryIds: {
        kind: "stringArray",
        description: "Categories whose channels are appeals, in the appeals server",
        target: "channel",
        importance: "optional",
        group: "appeals",
        consequence: "Appeals are not counted"
    },
    staffOfWeekRole: {
        kind: "string",
        description: "The Staff of the Week role, in the community server. Leave unset to turn it off",
        target: "role",
        importance: "optional",
        group: "staffOfWeek",
        consequence: "Staff of the Week is off: no reminder, no handoff, no draw"
    },
    staffOfWeekChannelId: {
        kind: "string",
        description: "Where Executives see Staff of the Week updates",
        target: "channel",
        importance: "optional",
        group: "staffOfWeek",
        consequence: "Staff of the Week updates are not posted anywhere"
    },
    staffOfWeekColourPickerUrl: {
        kind: "url",
        description: "The page members choose their Staff of the Week colour on",
        target: "plain",
        importance: "optional",
        group: "staffOfWeek",
        consequence: "No picker link; colour codes and hex still work"
    },
    staffOfWeekAllowTrialStaff: {
        kind: "boolean",
        description: "Let staff on trial, in any department, be picked or drawn for Staff of the Week",
        target: "plain",
        importance: "optional",
        group: "staffOfWeek"
    },
    staffOfWeekReminderOffsetMinutes: {
        kind: "number",
        description: "Minutes after the week starts that Executives are reminded to pick Staff of the Week",
        target: "plain",
        importance: "optional",
        group: "staffOfWeek",
        min: 0,
        max: 10079
    },
    accountingTimezone: {
        kind: "timezone",
        description: "Timezone used for measuring weekly boundaries",
        target: "plain",
        importance: "optional",
        group: "calendar"
    },
    weekStartDay: {
        kind: "weekday",
        description: "The day a new week begins",
        target: "plain",
        importance: "optional",
        group: "calendar"
    },
    fortnightAnchor: {
        kind: "isoDate",
        description: "Origin date the fortnight cycle counts from",
        target: "plain",
        importance: "optional",
        group: "calendar"
    }
};

export const GROUP_LABELS: Record<KeyGroup, string> = {
    servers: "Servers",
    team: "Every department",
    moderation: "Moderation",
    targets: "Moderation targets",
    shifts: "Moderation shifts",
    community: "Community",
    appeals: "Appeals",
    staffOfWeek: "Staff of the Week",
    calendar: "Calendar"
};

/** Reading order on /config view: shared wiring, then one block per department. */
export const GROUP_ORDER: readonly KeyGroup[] = Object.keys(GROUP_LABELS) as KeyGroup[];

export function keysInGroup(group: KeyGroup): (keyof StaffBotConfig)[] {
    return (Object.keys(CONFIG_KEYS) as (keyof StaffBotConfig)[]).filter(
        (key) => CONFIG_KEYS[key].group === group
    );
}

/**
 * Whether a string names a configuration key.
 *
 * Lives here beside CONFIG_KEYS rather than in the command, because the button
 * that confirms a change validates the key it was handed in a customId and must
 * reach the same answer as the command that drew it.
 */
export function isKey(value: string): value is keyof StaffBotConfig {
    return Object.prototype.hasOwnProperty.call(CONFIG_KEYS, value);
}

export function isArrayKey(key: keyof StaffBotConfig): boolean {
    return CONFIG_KEYS[key].kind === "stringArray" || CONFIG_KEYS[key].kind === "textArray";
}

/** Keys whose roles or channels live in the appeals server rather than the community one. */
export const APPEALS_SERVER_KEYS: ReadonlySet<keyof StaffBotConfig> = new Set([
    "appealsServerStaffRole",
    "appealsServerRankRoles",
    "appealsServerOnLeaveRole",
    "appealsCategoryIds"
] as (keyof StaffBotConfig)[]);

/**
 * Keys that decide who is on the team and in which department. Changing one
 * re-reads every record against Discord, because nothing else would: a member
 * event fires only when somebody's roles move, and somebody who already held
 * a newly configured department role never moves.
 */
export const MEMBERSHIP_KEYS: ReadonlySet<keyof StaffBotConfig> = new Set([
    "executiveRoles",
    "moderationDepartmentRole",
    "moderationLeadRoles",
    "communityDepartmentRole",
    "communityLeadRoles",
    "appealsDepartmentRole",
    "appealsLeadRoles"
] as (keyof StaffBotConfig)[]);

/** True when the key still holds nothing usable. */
export function isUnset(config: StaffBotConfig, key: keyof StaffBotConfig): boolean {
    const value = config[key];
    if (Array.isArray(value)) return value.length === 0;
    return value === "" || value === null || value === undefined;
}

export const DEFAULT_CONFIG: StaffBotConfig = {
    publicGuildId: "",
    staffGuildId: "",
    executiveRoles: [],
    staffExecutivePingRole: "",
    staffRankRoles: [],
    trialStaffRole: "",
    onLeaveRole: "",
    leaveChannelId: "",
    warningChannelId: "",
    minimumLeaveDays: 3,
    moderationDepartmentRole: "",
    moderationLeadRoles: [],
    moderationAvailabilityRole: "",
    trackedChannels: [],
    reportChannelId: "",
    recapChannelId: "",
    leaderboardLogChannelId: "",
    weeklyTargetMinutes: 120,
    weeklyShiftTargetHours: 4,
    weeklyActiveDaysTarget: 3,
    amberThresholdPercent: 75,
    softRingsEnabled: true,
    assessmentDryRun: false,
    // Off: an Executive's rank outranks the requirement in practice, so their
    // rows were only ever dismissed. Their figures are still assessed.
    reviewExecutives: false,
    reviewReminderDays: 3,
    // Activity warnings only. Conduct warnings (Caution/Misconduct) never
    // expire and have no config key of their own to ship a default for.
    warningExpiryDays: 180,
    awayAfterMinutes: 20,
    autoEndAfterAwayMinutes: 30,
    maxShiftHours: 12,
    // High at the Executives' request. Members learn to ignore a reminder that
    // fires on a few off-duty replies, and then miss the one that mattered.
    shiftReminderMessages: 20,
    shiftReminderWindowMinutes: 30,
    shiftReminderCooldownHours: 6,
    heatmapLookbackWeeks: 8,
    callModUserCooldownMinutes: 30,
    callModServerCooldownMinutes: 5,
    communityDepartmentRole: "",
    communityLeadRoles: [],
    ticketCategoryId: "",
    communityTicketPrefixes: [],
    appealsDepartmentRole: "",
    appealsLeadRoles: [],
    appealsGuildId: "",
    appealsServerStaffRole: "",
    appealsServerRankRoles: [],
    appealsServerOnLeaveRole: "",
    appealsCategoryIds: [],
    staffOfWeekRole: "",
    staffOfWeekChannelId: "",
    staffOfWeekColourPickerUrl: "",
    staffOfWeekAllowTrialStaff: false,
    // 5 days 6 hours: Saturday 06:00 when weeks start Monday 00:00.
    staffOfWeekReminderOffsetMinutes: 7560,
    accountingTimezone: "UTC",
    weekStartDay: 1,
    fortnightAnchor: "2026-09-28T00:00:00Z"
};

/**
 * Carry a pre-split deployment forward.
 *
 * `reviewChannelId` used to carry both leave requests and fortnight report
 * cards. It is two keys now, and an install configured before the split would
 * otherwise wake up with both of them empty and post nothing at all, silently.
 * The old value seeds whichever new key is still unset, so such an install
 * behaves exactly as it did until an Executive separates the two channels.
 *
 * Anything already set wins: this only ever fills a gap.
 */
export function adoptLegacyReviewChannel(
    config: StaffBotConfig,
    legacy: unknown
): StaffBotConfig {
    if (typeof legacy !== "string" || !legacy) return config;
    if (!config.leaveChannelId) config.leaveChannelId = legacy;
    if (!config.reportChannelId) config.reportChannelId = legacy;
    return config;
}

/**
 * Keys that were renamed, old name to new.
 *
 * Moderation's own roles used to carry no department in their names
 * (`leadRoles`, `availabilityRole`), which read as the whole team's once
 * Community and Appeals arrived. The trial role is everybody's, not only
 * moderators'. A deployment configured under the old names keeps its values:
 * boot renames them in the stored document, `loadConfig` reads an old name
 * the rename has not reached, and an imported export may use either.
 */
export const RENAMED_KEYS: Readonly<Record<string, keyof StaffBotConfig>> = {
    leadRoles: "moderationLeadRoles",
    availabilityRole: "moderationAvailabilityRole",
    trialModeratorRole: "trialStaffRole",
    staffOfWeekAllowTrialModerators: "staffOfWeekAllowTrialStaff"
};

/**
 * Values stored under an old name whose new name holds nothing. The new name
 * wins whenever both are present, because only `/config set` writes it.
 */
export function adoptRenamedKeys(
    config: StaffBotConfig,
    stored: Readonly<Record<string, unknown>> | null | undefined
): StaffBotConfig {
    if (!stored) return config;
    for (const [oldName, newName] of Object.entries(RENAMED_KEYS)) {
        const legacy = stored[oldName];
        const current = stored[newName];
        if (legacy === undefined || legacy === null) continue;
        if (current !== undefined && current !== null) continue;
        (config as unknown as Record<string, unknown>)[newName] = legacy;
    }
    return config;
}

const CONFIG_ID = "guild";

let cache: StaffBotConfig | null = null;

/** Load once, then serve from memory. /config set invalidates. */
export async function loadConfig(): Promise<StaffBotConfig> {
    if (cache) return cache;
    const stored = await collections.guildConfig().findOne({ _id: CONFIG_ID });
    const merged: StaffBotConfig = { ...DEFAULT_CONFIG };
    if (stored) {
        for (const key of Object.keys(CONFIG_KEYS) as (keyof StaffBotConfig)[]) {
            const value = stored[key];
            if (value !== undefined && value !== null) {
                (merged as unknown as Record<string, unknown>)[key] = value;
            }
        }
    }
    // Environment bootstraps the guild IDs on first run so the bot can start
    // before anyone has run /config set.
    if (!merged.publicGuildId) merged.publicGuildId = env.publicGuildId;
    if (!merged.staffGuildId) merged.staffGuildId = env.staffGuildId;

    adoptLegacyReviewChannel(merged, stored?.reviewChannelId);
    adoptRenamedKeys(merged, stored);

    cache = merged;
    return merged;
}

export function cachedConfig(): StaffBotConfig {
    if (!cache) throw new Error("Config not loaded. Call loadConfig() first.");
    return cache;
}

export function invalidateConfigCache(): void {
    cache = null;
}

export async function ensureConfigDocument(): Promise<void> {
    await collections.guildConfig().updateOne(
        { _id: CONFIG_ID },
        {
            $setOnInsert: {
                ...DEFAULT_CONFIG,
                publicGuildId: env.publicGuildId,
                staffGuildId: env.staffGuildId,
                createdAt: new Date()
            }
        },
        { upsert: true }
    );
    // Only where the new name is absent, so a value already set under it is
    // never overwritten. The old field then stays, and adoptRenamedKeys ignores it.
    for (const [oldName, newName] of Object.entries(RENAMED_KEYS)) {
        await collections.guildConfig().updateOne(
            { _id: CONFIG_ID, [oldName]: { $exists: true }, [newName]: { $exists: false } },
            { $rename: { [oldName]: newName } }
        );
    }
}

export interface ParseResult {
    ok: boolean;
    value?: unknown;
    error?: string;
}

/** Everything arrives from Discord as a string. Coerce and validate here. */
export function parseConfigValue(key: keyof StaffBotConfig, raw: string): ParseResult {
    const spec = CONFIG_KEYS[key];
    if (!spec) return { ok: false, error: `Unknown key ${key}.` };
    const trimmed = raw.trim();

    switch (spec.kind) {
        case "string": {
            if (!trimmed) return { ok: false, error: "Value cannot be empty." };
            // Every single-value string key is a snowflake: a guild, a channel
            // or a role. Strip the decoration so a pasted <@&123> or <#456>
            // mention works, then insist on the ID underneath.
            const bare = trimmed.replace(/[<>@&#]/g, "");
            if (!/^\d{15,25}$/.test(bare)) {
                return {
                    ok: false,
                    error: "Expected a Discord ID. Paste the role or channel mention, or turn " +
                        "on Developer Mode and copy the ID."
                };
            }
            return { ok: true, value: bare };
        }
        case "stringArray": {
            const items = trimmed
                .split(/[\s,]+/)
                .map((item) => item.replace(/[<>@&#]/g, "").trim())
                .filter(Boolean);
            const bad = items.find((item) => !/^\d{15,25}$/.test(item));
            if (bad) return { ok: false, error: `**${bad}** is not a Discord ID.` };
            return { ok: true, value: items };
        }
        case "textArray": {
            // Channel name prefixes. Discord lowercases channel names, so the
            // stored form is lowercase too and a match never depends on case.
            const items = [
                ...new Set(
                    trimmed
                        .split(/[\s,]+/)
                        .map((item) => item.trim().toLowerCase())
                        .filter(Boolean)
                )
            ];
            if (items.length === 0) return { ok: false, error: "Give at least one prefix." };
            const bad = items.find((item) => !/^[^\s#@<>]{1,100}$/u.test(item));
            if (bad) return { ok: false, error: `**${bad}** cannot start a channel name.` };
            return { ok: true, value: items };
        }
        case "number": {
            const parsed = Number(trimmed);
            if (!Number.isFinite(parsed)) return { ok: false, error: "Expected a number." };
            if (spec.min !== undefined && parsed < spec.min) {
                return { ok: false, error: `Minimum is ${spec.min}.` };
            }
            if (spec.max !== undefined && parsed > spec.max) {
                return { ok: false, error: `Maximum is ${spec.max}.` };
            }
            return { ok: true, value: parsed };
        }
        case "boolean": {
            if (/^(true|yes|on|1|enabled)$/i.test(trimmed)) return { ok: true, value: true };
            if (/^(false|no|off|0|disabled)$/i.test(trimmed)) return { ok: true, value: false };
            return { ok: false, error: "Expected true or false." };
        }
        case "timezone": {
            if (!isValidTimezone(trimmed)) {
                return { ok: false, error: "Not a recognised IANA timezone identifier." };
            }
            return { ok: true, value: trimmed };
        }
        case "weekday": {
            const parsed = Number(trimmed);
            if (!Number.isInteger(parsed) || parsed < 0 || parsed > 6) {
                return { ok: false, error: "Expected 0 (Sunday) through 6 (Saturday)." };
            }
            return { ok: true, value: parsed };
        }
        case "isoDate": {
            const parsed = new Date(trimmed);
            if (Number.isNaN(parsed.getTime())) {
                return { ok: false, error: "Expected an ISO 8601 instant." };
            }
            return { ok: true, value: parsed.toISOString() };
        }
        case "url": {
            let parsed: URL;
            try {
                parsed = new URL(trimmed);
            } catch {
                return { ok: false, error: "Expected a full address starting https://." };
            }
            if (parsed.protocol !== "https:") {
                return { ok: false, error: "Expected an address starting https://." };
            }
            // The bot writes its own fragment on every link it builds.
            parsed.hash = "";
            return { ok: true, value: parsed.toString() };
        }
        default:
            return { ok: false, error: "Unsupported key kind." };
    }
}

export async function setConfigValue(
    key: keyof StaffBotConfig,
    value: unknown
): Promise<void> {
    await collections.guildConfig().updateOne(
        { _id: CONFIG_ID },
        { $set: { [key]: value, updatedAt: new Date() } },
        { upsert: true }
    );
    invalidateConfigCache();
    log.info(`Config key ${key} updated`);
}

export function fortnightAnchorDate(config: StaffBotConfig): Date {
    const anchor = new Date(config.fortnightAnchor);
    if (Number.isNaN(anchor.getTime())) {
        return new Date(DEFAULT_CONFIG.fortnightAnchor);
    }
    return anchor;
}
