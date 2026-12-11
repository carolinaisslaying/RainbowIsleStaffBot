import type { StaffBotConfig } from "../config/guildConfig.js";

/**
 * The three departments the bot knows. Moderation is the one with shifts,
 * rings, the leaderboard and the fortnight review; Community and Appeals get a
 * staff record, leave, conduct warnings, retirement and Staff of the Week, and
 * nothing else.
 *
 * Pure: no discord.js types and no database, so every rule here is tested
 * directly.
 */
export type Department = "moderation" | "community" | "appeals";

export const DEPARTMENTS: readonly Department[] = ["moderation", "community", "appeals"];

export const DEPARTMENT_LABEL: Record<Department, string> = {
    moderation: "Moderation",
    community: "Community",
    appeals: "Appeals"
};

/** One stretch of time somebody spent in a department. `until` null or absent is now. */
export interface DepartmentSpan {
    department: Department;
    since: Date;
    until?: Date | null;
}

type DepartmentKey = "moderationDepartmentRole" | "communityDepartmentRole" | "appealsDepartmentRole";
type LeadKey = "moderationLeadRoles" | "communityLeadRoles" | "appealsLeadRoles";

const ROLE_KEY: Record<Department, DepartmentKey> = {
    moderation: "moderationDepartmentRole",
    community: "communityDepartmentRole",
    appeals: "appealsDepartmentRole"
};

const LEAD_KEY: Record<Department, LeadKey> = {
    moderation: "moderationLeadRoles",
    community: "communityLeadRoles",
    appeals: "appealsLeadRoles"
};

type RoleConfig = Pick<StaffBotConfig, DepartmentKey | LeadKey>;

/** Anything that can answer "does this member wear that role". */
export interface RoleHolder {
    has(roleId: string): boolean;
}

/** The department role, or "" when the department does not exist to the bot. */
export function departmentRole(config: Pick<StaffBotConfig, DepartmentKey>, department: Department): string {
    return config[ROLE_KEY[department]] ?? "";
}

export function leadRolesFor(config: Pick<StaffBotConfig, LeadKey>, department: Department): string[] {
    return (config[LEAD_KEY[department]] ?? []).filter(Boolean);
}

/** The base roles of these departments in the community server, in department order. */
export function departmentRolesOf(
    config: Pick<StaffBotConfig, DepartmentKey>,
    departments: Iterable<Department>
): string[] {
    const wanted = new Set(departments);
    return DEPARTMENTS.filter((department) => wanted.has(department))
        .map((department) => departmentRole(config, department))
        .filter(Boolean);
}

/** Every configured department role, in department order. */
export function allDepartmentRoles(config: Pick<StaffBotConfig, DepartmentKey>): string[] {
    return DEPARTMENTS.map((department) => departmentRole(config, department)).filter(Boolean);
}

/** Whether a department is switched on at all. Moderation always is. */
export function departmentEnabled(config: Pick<StaffBotConfig, DepartmentKey>, department: Department): boolean {
    return department === "moderation" || departmentRole(config, department) !== "";
}

export function departmentsFromRoles(roles: RoleHolder, config: RoleConfig): Set<Department> {
    const held = new Set<Department>();
    for (const department of DEPARTMENTS) {
        const role = departmentRole(config, department);
        if (role && roles.has(role)) held.add(department);
    }
    return held;
}

/** Departments somebody leads. A department the bot does not know has no Leads. */
export function leadsFromRoles(roles: RoleHolder, config: RoleConfig): Set<Department> {
    const leads = new Set<Department>();
    for (const department of DEPARTMENTS) {
        if (!departmentEnabled(config, department)) continue;
        if (leadRolesFor(config, department).some((role) => roles.has(role))) leads.add(department);
    }
    return leads;
}

/** The department whose role this is, if it is one. */
export function departmentOfRole(config: Pick<StaffBotConfig, DepartmentKey>, roleId: string): Department | null {
    return DEPARTMENTS.find((department) => departmentRole(config, department) === roleId) ?? null;
}

/**
 * The departments a record is in now.
 *
 * An absent field is a record written before departments existed, when the
 * moderation role was the only way onto the team, so it reads as Moderation.
 * That is what keeps every existing record valid without a migration. An
 * empty array is a record that knows it is in none.
 */
export function openDepartments(staff: { departments?: DepartmentSpan[] | null }): Set<Department> {
    if (!staff.departments) return new Set<Department>(["moderation"]);
    return new Set(staff.departments.filter((span) => !span.until).map((span) => span.department));
}

/**
 * The departments that decide which Leads may read somebody's record: the ones
 * they are in now, or, once they are in none, the ones they last left. A
 * retired member's warnings stay readable by the Leads who led them.
 */
export function scopeDepartments(staff: { departments?: DepartmentSpan[] | null }): Set<Department> {
    const open = openDepartments(staff);
    if (open.size > 0 || !staff.departments) return open;
    const closedAt = staff.departments
        .map((span) => span.until?.getTime() ?? 0)
        .reduce((latest, time) => Math.max(latest, time), 0);
    return new Set(
        staff.departments
            .filter((span) => (span.until?.getTime() ?? 0) === closedAt)
            .map((span) => span.department)
    );
}

export function inDepartment(staff: { departments?: DepartmentSpan[] | null }, department: Department): boolean {
    return openDepartments(staff).has(department);
}

/** The Mongo filter for "has an open entry for this department", legacy records included. */
export function openDepartmentFilter(department: Department): Record<string, unknown> {
    const open = { departments: { $elemMatch: { department, until: null } } };
    if (department !== "moderation") return open;
    return { $or: [open, { departments: { $exists: false } }] };
}

/**
 * Bring a record's spans in line with the departments somebody holds now.
 *
 * A department held without an open span opens one; an open span for a
 * department no longer held closes. Closed spans are history and are never
 * rewritten. A legacy record (no field) is first read as Moderation since it
 * joined, so the history it gains says what was true.
 */
export function reconcileDepartmentSpans(
    current: DepartmentSpan[] | null | undefined,
    held: ReadonlySet<Department>,
    joinedTeamAt: Date,
    now: Date
): { spans: DepartmentSpan[]; opened: Department[]; closed: Department[]; changed: boolean } {
    const base: DepartmentSpan[] = current
        ? current.map((span) => ({ ...span, until: span.until ?? null }))
        : [{ department: "moderation", since: joinedTeamAt, until: null }];
    const opened: Department[] = [];
    const closed: Department[] = [];

    for (const span of base) {
        if (!span.until && !held.has(span.department)) {
            span.until = now;
            closed.push(span.department);
        }
    }
    for (const department of DEPARTMENTS) {
        if (!held.has(department)) continue;
        if (base.some((span) => span.department === department && !span.until)) continue;
        base.push({ department, since: now, until: null });
        opened.push(department);
    }
    return { spans: base, opened, closed, changed: !current || opened.length > 0 || closed.length > 0 };
}

/**
 * When somebody stopped being in a department, if they are out of it now and
 * were ever in it. Used to treat leaving Moderation as retiring from it.
 */
export function departmentClosedSpans(
    staff: { departments?: DepartmentSpan[] | null },
    department: Department,
    now: Date
): { startDate: Date; endDate: Date }[] {
    const spans = (staff.departments ?? []).filter((span) => span.department === department);
    if (spans.length === 0) return [];
    // The gaps between this department's spans, and after the last one.
    const sorted = [...spans].sort((left, right) => left.since.getTime() - right.since.getTime());
    const gaps: { startDate: Date; endDate: Date }[] = [];
    for (let index = 0; index < sorted.length; index++) {
        const span = sorted[index];
        if (!span.until) continue;
        const next = sorted[index + 1];
        const end = next ? next.since : now;
        if (end.getTime() > span.until.getTime()) gaps.push({ startDate: span.until, endDate: end });
    }
    return gaps;
}

/**
 * Fold a command's department rule with its subcommand's. Like tier, a rule
 * can raise the bar and never lower it: both present is the intersection,
 * absent is "any department".
 */
export function foldDepartments(
    command: readonly Department[] | undefined,
    subcommand: readonly Department[] | undefined
): readonly Department[] | undefined {
    if (!command) return subcommand;
    if (!subcommand) return command;
    return command.filter((department) => subcommand.includes(department));
}

/** Whether somebody may run something with this department rule. Executives pass every one. */
export function departmentsPermit(
    required: readonly Department[] | undefined,
    held: ReadonlySet<Department>,
    executive: boolean
): boolean {
    if (executive || !required) return true;
    return required.some((department) => held.has(department));
}

/** Who a department rule is for, as a refusal names it: "the Moderation team". Never a role or a setting. */
export function teamsPhrase(required: readonly Department[]): string {
    const names = required.map((department) => DEPARTMENT_LABEL[department]);
    if (names.length === 0) return "nobody";
    if (names.length === 1) return `the ${names[0]} team`;
    return `the ${names.slice(0, -1).join(", ")} and ${names.at(-1)} teams`;
}

export function overlaps(left: ReadonlySet<Department>, right: ReadonlySet<Department>): boolean {
    for (const department of left) if (right.has(department)) return true;
    return false;
}

type ScopedTier = "none" | "staff" | "lead" | "executive";

/**
 * A tier as one department sees it. A Lead of Community is a Lead to
 * Community and staff to Moderation: Lead tier lets them past the dispatcher,
 * and this is what stops it reaching another department's views.
 */
export function scopeTier<T extends ScopedTier>(tier: T, leads: ReadonlySet<Department>, department: Department): T | "staff" {
    if (tier === "lead" && !leads.has(department)) return "staff";
    return tier;
}

/**
 * Whether somebody may read another member's record: an Executive always, a
 * Lead when the member is in a department they lead, nobody else.
 */
export function leadReaches(
    tier: ScopedTier,
    leads: ReadonlySet<Department>,
    targetDepartments: ReadonlySet<Department>
): boolean {
    if (tier === "executive") return true;
    if (tier !== "lead") return false;
    return overlaps(leads, targetDepartments);
}

/**
 * The departments a record should say somebody is in, from their roles.
 *
 * An Executive who wears no department role reads as Moderation, which is what
 * they have always been to this bot: assessed, on the leaderboard, able to
 * start a shift. Anybody else is exactly what their roles say.
 */
export function recordedDepartments(tier: ScopedTier, held: ReadonlySet<Department>): Set<Department> {
    if (held.size === 0 && tier === "executive") return new Set<Department>(["moderation"]);
    return new Set(held);
}
