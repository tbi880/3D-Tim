import { clockText, ladderText, playTimeText, rankText, settlementLines, tierName } from '../ui/careerText.js';

/**
 * Who is flying, inside the headset (ui/multiplayer/AccountGate.jsx and CareerPage.jsx on the
 * flat page): the question a pilot who is not signed in is asked on the way in to
 * multiplayer, the row on the multiplayer menu that says who they are, and their record - as
 * menus for VRMenu, which draws them and moves the selection (see there for what a row is).
 *
 * A headset has no keyboard, so nobody signs in here: a pilot signs in on the page before
 * entering VR (the site remembers it), and the question says so.
 *
 * `view` is VRMenu's end of it: `signedIn`, the account store's `career` / `matches` /
 * `leaderboard` / `error`, `page` (CAREER_PAGES) with `setPage`, `playAsGuest`, `openCareer` /
 * `closeCareer`, and `back` (to the title menu).
 */

export const CAREER_PAGES = Object.freeze(['overview', 'matches', 'leaderboard']);
/** How many matches and leaderboard lines the panel has room for. */
const MATCH_LINES = 6;
const BOARD_LINES = 8;

const cycle = (list, current, step) => list[(list.indexOf(current) + step + list.length) % list.length];

/** "Who is flying?" - asked of a pilot who is not signed in. */
export function accountQuestion(t, view, exitItem) {
    return {
        key: 'account:ask',
        title: t('account.gate.title'),
        lines: [t('account.gate.text'), t('account.gate.vr')],
        items: [
            { label: t('account.gate.guest'), sub: t('account.gate.guestHint'), select: view.playAsGuest },
            { label: t('ui.back'), select: view.back },
            exitItem,
        ],
    };
}

/** The row on the multiplayer menu: who is flying, and the way to their record (for a guest, to the leaderboard). */
export function accountRow(t, view) {
    const { signedIn, career } = view;
    const who = !signedIn ? t('account.vr.guest')
        : career ? t('account.vr.record', { name: career.name, level: career.level, rank: rankText(t, career.rank) })
            : t('account.bar.loading');
    return { id: 'career', label: t(signedIn ? 'career.title' : 'career.tab.leaderboard'), sub: who, select: view.openCareer };
}

function overviewLines(t, career) {
    if (!career) return [t('career.loading')];
    const { rank, season } = career;
    return [
        t('account.vr.record', { name: career.name, level: career.level, rank: rankText(t, rank) }),
        `${t('career.xp', { xp: career.levelXp, needed: career.levelXpNeeded })} · ${t('career.season', { number: season.number })} · ${t('career.record', { wins: rank.wins, losses: rank.losses })}${rank.position ? ` · ${t('career.position', { position: rank.position })}` : ''}`,
        t('career.vr.totals', { matches: career.matchesPlayed, wins: career.wins, losses: career.losses, kills: career.pilotKills, deaths: career.deaths, assists: career.assists }),
        t('career.vr.time', { time: playTimeText(t, career.playSeconds), money: career.money.toLocaleString() }),
    ];
}

function matchLines(t, matches) {
    if (!matches) return [t('career.loading')];
    if (matches.length === 0) return [t('career.matches.empty')];
    return matches.slice(0, MATCH_LINES).map((match) => {
        const outcome = match.status === 'Completed' ? t(`career.match.outcome.${match.outcome}`) : t(`career.match.status.${match.status}`);
        const gain = [match.xpGained > 0 ? t('career.match.xp', { xp: match.xpGained }) : '', ladderText(t, match), clockText(match.durationSeconds)].filter(Boolean).join(' · ');
        return t('career.vr.match', { outcome, ship: t(`ship.${match.shipClassId}`), kills: match.pilotKills, deaths: match.deaths, assists: match.assists, gain });
    });
}

function boardLines(t, board) {
    if (!board) return [t('career.loading')];
    const line = (entry) => t('career.vr.board', {
        position: entry.position, name: entry.name, rank: `${tierName(t, entry.tier, entry.division)} · ${t('account.rank.points', { points: entry.points })}`,
    });
    const lines = board.entries.slice(0, BOARD_LINES).map(line);
    // The pilot's own line, when it is below the ones there is room for.
    if (board.me && board.me.position > lines.length) lines.push(line(board.me));
    return lines.length > 0 ? [t('career.season', { number: board.season.number }), ...lines] : [t('career.board.empty')];
}

/** The pilot's record: a page of it at a time (left and right change the page). A guest has the leaderboard only. */
export function careerMenu(t, view, exitItem) {
    const pages = view.signedIn ? CAREER_PAGES : ['leaderboard'];
    const page = pages.includes(view.page) ? view.page : pages[0];
    const lines = page === 'overview' ? overviewLines(t, view.career) : page === 'matches' ? matchLines(t, view.matches) : boardLines(t, view.leaderboard);
    if (view.error) lines.push(t(view.error));
    if (!view.signedIn) lines.push(t('career.guestNote'), t('account.gate.vr'));
    const turn = (step) => () => view.setPage(cycle(pages, page, step));
    const items = pages.length > 1
        ? [{ id: 'career-page', label: t('career.title'), value: t(`career.tab.${page}`), left: turn(-1), right: turn(1), select: turn(1) }]
        : [];
    items.push({ label: t('ui.back'), select: view.closeCareer }, exitItem);
    return { key: `career:${page}`, title: t(view.signedIn ? 'career.title' : 'career.tab.leaderboard'), lines, items };
}

/**
 * What the match just played did for the pilot's record, as one line for the result panel
 * (null when there is nothing to say: the lobby does not know who the pilot is).
 */
export function recordLine(t, lanState, matchId) {
    if (!lanState.me) return null;
    const settlement = lanState.settlement?.matchId === matchId ? lanState.settlement : null;
    return settlementLines(t, settlement, !lanState.me.isGuest).map((line) => line.text).join(' · ');
}
