/**
 * Who may see a rendered leaderboard, and therefore where it may be posted.
 *
 * The leaderboard is public by design: standings are more use in the channel
 * than in one person's ephemeral reply. But two copies of it are not public
 * documents. A Lead or Executive sees the members who marked themselves hidden,
 * flagged rather than removed, because the ranks they read have to be the real
 * ranks. And a member who marked themselves hidden still sees their own row.
 * Posting either copy in a channel publishes exactly what the setting exists to
 * withhold, to the people it was withheld from.
 *
 * So the card is private when the viewer's copy contains something the room may
 * not see, and public when it does not. It always says which, and why.
 * The card explaining itself every time is what makes a rule that changes with
 * the roster safe: nobody has to remember it, because it is on the card.
 *
 * Every sentence of that explanation is written here, and nowhere else. The
 * public branch used to assert "Nobody is hidden from the leaderboard" without
 * ever checking, and the caller stapled a count of the omitted onto the end of
 * it, so the card denied and reported the same fact in consecutive sentences.
 * A claim and its own caveat cannot live in two files.
 */

import { EMOJI } from "../render/emoji.js";

export interface LeaderboardAudience {
    /** Lead or Executive: sees hidden members, flagged. */
    privileged: boolean;
    /** The viewer has hidden themselves, so their own row is a private row. */
    viewerHidden: boolean;
    /** How many members are currently hiding, the viewer included. */
    hiddenCount: number;
    /**
     * The leaderboard log: a record kept in a channel only Executives read, so
     * it lists everybody and says so. The other fields do not apply to it.
     */
    executiveRecord?: boolean;
    /**
     * The copy is a private reply whatever it shows: the DM toolbar answers
     * ephemerally, and so does a page turned on that copy. Nothing on it goes
     * to a room, so the room sentence is replaced; the private sentences above
     * are already true of it and stand.
     */
    privateReply?: boolean;
}

export interface LeaderboardVisibility {
    /** Send it where only the viewer can read it. */
    ephemeral: boolean;
    /** Said on the card, every time, whichever way it went. */
    note: string;
}

/**
 * "One Moderator" / "3 Moderators". Written out rather than left as the old
 * "member(s)", which reads as an unfinished template and forced the sentence
 * around it into the same hedged grammar.
 */
function moderators(count: number): string {
    return count === 1 ? "One Moderator" : `${count} Moderators`;
}

export function leaderboardVisibility(audience: LeaderboardAudience): LeaderboardVisibility {
    if (audience.executiveRecord) {
        if (audience.hiddenCount === 0) {
            return {
                ephemeral: false,
                note: "An Executive record. Every Moderator is listed."
            };
        }
        const who =
            audience.hiddenCount === 1
                ? "the one Moderator who has hidden themselves"
                : `the ${audience.hiddenCount} Moderators who have hidden themselves`;
        return {
            ephemeral: false,
            note:
                `An Executive record. It lists ${who}, marked ${EMOJI.hidden}. ` +
                "Do not share it outside this channel."
        };
    }

    const seesHiddenOthers = audience.privileged && audience.hiddenCount > 0;

    if (seesHiddenOthers && audience.viewerHidden) {
        return {
            ephemeral: true,
            note:
                `Only you can see this. It shows ${moderators(audience.hiddenCount)} who have ` +
                `hidden themselves, marked ${EMOJI.hidden}, and your own row, which is hidden ` +
                "from other Moderators. Do not screenshot it into a shared channel."
        };
    }

    if (seesHiddenOthers) {
        return {
            ephemeral: true,
            note:
                "Only you can see this, because you are Lead or Executive and it shows " +
                `${moderators(audience.hiddenCount)} who have hidden themselves, marked ` +
                `${EMOJI.hidden}. Other Moderators posting the leaderboard do not see those ` +
                "rows. Do not screenshot it into a shared channel."
        };
    }

    if (audience.viewerHidden) {
        // Their own row is why this copy is private. It is not necessarily the
        // only row missing from it, and saying so here stops the count having
        // to be bolted on somewhere downstream.
        const others = audience.hiddenCount - 1;
        return {
            ephemeral: true,
            note:
                "Only you can see this, because you have hidden yourself from the leaderboard " +
                `and your own row is on it, marked ${EMOJI.hidden}. Everyone else's copy ` +
                "leaves you out." +
                (others > 0
                    ? ` ${moderators(others)} ${others === 1 ? "has" : "have"} also hidden themselves and ${others === 1 ? "is" : "are"} not on ` +
                      "your copy either."
                    : "")
        };
    }

    // Nothing on this copy is withheld from anyone, so it can go in the
    // channel. A privileged viewer lands here too, whenever nobody is hiding.
    // A private reply carries the same roster sentence, said of a copy only
    // the viewer can read.
    const opening = audience.privateReply
        ? "Only you can see this."
        : "Everyone in this channel can see this.";
    const ephemeral = audience.privateReply === true;
    if (audience.hiddenCount > 0) {
        const have = audience.hiddenCount === 1 ? "has" : "have";
        return {
            ephemeral,
            note:
                `${opening} ${moderators(audience.hiddenCount)} ` +
                `${have} chosen not to appear on the leaderboard and ${
                    audience.hiddenCount === 1 ? "is" : "are"
                } not listed. ` +
                "Their minutes still count towards the team total."
        };
    }

    return {
        ephemeral,
        note: `${opening} Every Moderator is listed.`
    };
}

/**
 * Whether one member's row belongs on a particular copy of the leaderboard.
 *
 * Three ways a hidden row is admitted, and the third was the leak. A privileged
 * reader sees every row, flagged, because the ranks they read have to be the
 * real ranks. A member always sees their own. And a card going into a channel
 * has neither of those readers: `publicView` is the everyone view, where the
 * person who pressed the button is not the audience.
 *
 * That last case is not hypothetical. Paging edits the message the buttons are
 * on, so a member who had hidden themselves, pressing Next on a leaderboard
 * sitting in a channel, rewrote that public message with their own row on it —
 * admitted by the "always sees their own" exception, and pinned at the bottom
 * whatever their rank, in front of the room they had hidden from. Forcing the
 * reader's tier down to Staff covered the Lead case and not this one, because
 * this exception is by identity rather than by rank.
 *
 * Pure, so every combination can be enumerated without a Discord fixture.
 */
export function leaderboardRowVisible(options: {
    optedOut: boolean;
    isViewer: boolean;
    privileged: boolean;
    publicView: boolean;
}): boolean {
    if (!options.optedOut) return true;
    if (options.publicView) return false;
    return options.privileged || options.isViewer;
}

export interface StandingInput<T> {
    member: T;
    minutes: number;
    onLeave: boolean;
    optedOut: boolean;
}

export interface Standing<T> {
    rank: number;
    member: T;
    minutes: number;
    onLeave: boolean;
    hidden: boolean;
}

/**
 * A closed week's standings as the leaderboard log keeps them: everybody, most
 * minutes first, ranked 1..n, with hidden members flagged in their real place.
 *
 * The log goes to a channel only Executives read, and it is their record of
 * how the week finished. It used to be the public view, which left hidden
 * members out: the ranks under them were wrong and the record was incomplete,
 * for readers who see hidden rows everywhere else anyway.
 *
 * `hiddenCount` comes back with the rows so the card can say how many are
 * flagged through `leaderboardVisibility`, rather than counting them again.
 */
export function logStandings<T>(inputs: StandingInput<T>[]): {
    rows: Standing<T>[];
    hiddenCount: number;
} {
    const rows = [...inputs]
        .sort((left, right) => right.minutes - left.minutes)
        .map((input, index) => ({
            rank: index + 1,
            member: input.member,
            minutes: input.minutes,
            onLeave: input.onLeave,
            hidden: input.optedOut
        }));
    return { rows, hiddenCount: inputs.filter((input) => input.optedOut).length };
}
