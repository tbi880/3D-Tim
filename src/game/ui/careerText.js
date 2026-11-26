/**
 * A pilot's career in words: rank, play time, what a match gave - the same on the page
 * (ui/multiplayer/CareerPage.jsx, MatchResults.jsx) and in the headset (xr/VRAccountMenu.js).
 * `t` is the translator; the numbers come from the server (net/account/accountApi.js).
 */

const DIVISIONS = ['', 'I', 'II', 'III', 'IV'];

/** "Silver IV", "Master" - or null for no tier. */
export function tierName(t, tier, division) {
    if (!tier) return null;
    return division ? `${t(`account.tier.${tier}`)} ${DIVISIONS[division] ?? ''}`.trim() : t(`account.tier.${tier}`);
}

/** A rank as one line: "Silver IV · 24 LP", "Placement 2/5", or "Unranked". */
export function rankText(t, rank) {
    const name = tierName(t, rank?.tier, rank?.division);
    if (name) return `${name} · ${t('account.rank.points', { points: rank.points })}`;
    if (rank?.placements > 0) return t('account.rank.placing', { played: rank.placements, needed: rank.placementsNeeded });
    return t('account.rank.unranked');
}

/** Seconds as "3 h 20 min" / "12 min". */
export function playTimeText(t, seconds) {
    const minutes = Math.floor(seconds / 60);
    return minutes >= 60 ? t('career.time.hours', { hours: Math.floor(minutes / 60), minutes: minutes % 60 }) : t('career.time.minutes', { minutes });
}

/** Seconds as "12:05". */
export function clockText(seconds) {
    return `${Math.floor(seconds / 60)}:${String(Math.floor(seconds % 60)).padStart(2, '0')}`;
}

/** Wins as a share of the matches that were won or lost, in percent; null with none. */
export function winRate(wins, losses) {
    return wins + losses > 0 ? Math.round((wins / (wins + losses)) * 100) : null;
}

const signed = (value) => (value > 0 ? `+${value}` : `${value}`);

/** What a match did to the ladder, for a line of the history: "+24 LP", "Placement", or "" for a match that was not ranked. */
export function ladderText(t, match) {
    if (match.queue !== 'Ranked') return '';
    return match.placement ? t('career.match.placement') : t('career.match.lp', { change: signed(match.ladderChange) });
}

/**
 * What the server made of the match just played, as lines for the results screen:
 * `[{ text, tone }]`, tone 'good' | 'bad' | 'note'. `settlement` is the lobby's
 * (LanMultiplayer `readSettlement`), null while the server has not answered.
 */
export function settlementLines(t, settlement, signedIn) {
    if (!signedIn) return [{ text: t('mp.result.record.guest'), tone: 'note' }];
    if (!settlement) return [{ text: t('mp.result.record.waiting'), tone: 'note' }];
    if (settlement.status === 'Disputed') return [{ text: t('mp.result.record.disputed'), tone: 'bad' }];
    const { mine } = settlement;
    if (!mine || settlement.status !== 'Completed') return [{ text: t('mp.result.record.none'), tone: 'note' }];
    if (mine.outcome === 'Abandon') return [{ text: t('mp.result.record.abandon'), tone: 'bad' }];
    const lines = [{
        text: mine.leveledUp ? t('mp.result.record.levelUp', { xp: mine.xpGained, level: mine.level }) : t('mp.result.record.xp', { xp: mine.xpGained, level: mine.level, into: mine.levelXp, needed: mine.levelXpNeeded }),
        tone: 'good',
    }];
    if (settlement.queue !== 'Ranked') {
        lines.push({ text: t('mp.result.record.normal'), tone: 'note' });
    } else if (mine.placementsLeft > 0) {
        lines.push({ text: t('mp.result.record.placing', { left: mine.placementsLeft }), tone: 'note' });
    } else if (mine.tier) {
        const rank = `${tierName(t, mine.tier, mine.division)} · ${t('account.rank.points', { points: mine.points })}`;
        // (The match that places an account moves no points: it gives the rank.)
        lines.push(mine.ladderChange === 0 && mine.outcome !== 'Draw'
            ? { text: t('mp.result.record.placed', { rank }), tone: 'good' }
            : { text: t('mp.result.record.ladder', { change: signed(mine.ladderChange), rank }), tone: mine.ladderChange > 0 ? 'good' : 'bad' });
    }
    return lines;
}
