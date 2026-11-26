import assert from 'node:assert/strict';
import test from 'node:test';
import { translate } from '../../src/game/i18n/index.js';
import { ACCOUNT_ERROR, AccountApi, AccountError, RANK_TIERS, cleanCareer, cleanLeaderboard, cleanMatches, tokenExpiry } from '../../src/game/net/account/accountApi.js';
import { clockText, ladderText, playTimeText, rankText, settlementLines, tierName, winRate } from '../../src/game/ui/careerText.js';
import { CAREER_PAGES, accountQuestion, accountRow, careerMenu, recordLine } from '../../src/game/xr/VRAccountMenu.js';

/**
 * A pilot's account in the game: signing in and reading the career back from the server
 * (net/account/accountApi.js), the words it is shown in (ui/careerText.js), and the menus of
 * it inside the headset (xr/VRAccountMenu.js).
 */

const t = (key, params) => translate('en', key, params);
const zh = (key, params) => translate('zh', key, params);

/** A stand-in for the backend: answers by path, and remembers what it was asked. */
function fakeBackend(answers) {
    const asked = [];
    const fetch = async (url, options) => {
        asked.push({ url, ...options, body: options.body ? JSON.parse(options.body) : null });
        const answer = answers[url] ?? { status: 404, body: null };
        if (answer === 'down') throw new TypeError('Failed to fetch');
        return { ok: answer.status >= 200 && answer.status < 300, status: answer.status, json: async () => { if (answer.body === undefined) throw new Error('no body'); return answer.body; } };
    };
    return { fetch, asked };
}

const api = (answers, token = null) => {
    const backend = fakeBackend(answers);
    return { ...backend, api: new AccountApi({ baseUrl: '/', fetch: backend.fetch, getToken: () => token }) };
};

const CAREER = {
    userId: 7, name: 'Tim', level: 4, levelXp: 120, levelXpNeeded: 300, totalXp: 870, playSeconds: 7500, matchesPlayed: 9, wins: 4, losses: 5,
    pilotKills: 12, shipKills: 40, deaths: 9, assists: 6, money: 98000,
    season: { number: 2, startsAt: '2026-10-01T00:00:00Z', endsAt: '2027-01-01T00:00:00Z' },
    rank: { tier: 'silver', division: 3, points: 40, pointsToPromote: 100, placements: 5, placementsNeeded: 5, wins: 4, losses: 3, position: 2, peakTier: 'silver', peakDivision: 2 },
};

// ---- Signing in ----------------------------------------------------------------------------------

test('signing in sends the email, the password and the human check, and answers the token', async () => {
    const { api: account, asked } = api({ '/auth/login': { status: 200, body: { email: 'tim@test.com', jwtToken: 'the.token' } } });

    assert.equal(await account.login({ email: 'tim@test.com', password: 'secret', captcha: 'human' }), 'the.token');

    assert.deepEqual(asked, [{ url: '/auth/login', method: 'POST', headers: { 'Content-Type': 'application/json' }, body: { email: 'tim@test.com', password: 'secret', cf_turnstile_token: 'human' } }]);
});

test('the server\'s refusals become texts the forms can show', async () => {
    /** The code of the error a call ends in when the server answers it with `status` and `message`. */
    const refusal = async (status, message, call) => {
        const { api: account } = api({ '/auth/login': { status, body: { message } }, '/auth/register': { status, body: { message } } });
        const error = await call(account).then(() => null, (thrown) => thrown);
        assert.ok(error instanceof AccountError);
        return error.code;
    };
    const login = (account) => account.login({ email: 'a@b.c', password: 'x', captcha: 'c' });
    const register = (account) => account.register({ name: 'A', email: 'a@b.c', password: 'x', captcha: 'c' });

    assert.equal(await refusal(401, 'Invalid Email or password', login), ACCOUNT_ERROR.CREDENTIALS);
    assert.equal(await refusal(401, 'Captcha verification failed', login), ACCOUNT_ERROR.CAPTCHA);
    assert.equal(await refusal(400, 'User already exists', register), ACCOUNT_ERROR.EXISTS);
    assert.equal(await refusal(400, 'Password must be at least 8 characters long', register), ACCOUNT_ERROR.PASSWORD);
    assert.equal(await refusal(400, 'Invalid email', register), ACCOUNT_ERROR.EMAIL);
    assert.equal(await refusal(500, 'boom', login), ACCOUNT_ERROR.UNKNOWN);
    for (const code of Object.values(ACCOUNT_ERROR)) assert.notEqual(t(code), code, `${code} has words`);
});

test('a server that cannot be reached, and an answer without a token, are errors too', async () => {
    const down = api({ '/auth/login': 'down' });
    await assert.rejects(down.api.login({ email: 'a@b.c', password: 'x', captcha: 'c' }), (error) => error.code === ACCOUNT_ERROR.NETWORK);
    const empty = api({ '/auth/login': { status: 200, body: {} } });
    await assert.rejects(empty.api.login({ email: 'a@b.c', password: 'x', captcha: 'c' }), (error) => error.code === ACCOUNT_ERROR.UNKNOWN);
});

test('a token says when it runs out', () => {
    const token = `x.${btoa(JSON.stringify({ exp: 1900000000 })).replace(/=/g, '')}.y`;

    assert.equal(tokenExpiry(token), 1900000000);
    assert.equal(tokenExpiry('rubbish'), null);
});

// ---- Reading the career ----------------------------------------------------------------------------

test('the career is asked for with the token, and without one nothing is asked', async () => {
    const signedIn = api({ '/echoes/me': { status: 200, body: CAREER } }, 'the.token');
    assert.deepEqual(await signedIn.api.career(), CAREER);
    assert.equal(signedIn.asked[0].headers.Authorization, 'Bearer the.token');

    const guest = api({ '/echoes/me': { status: 200, body: CAREER } });
    await assert.rejects(guest.api.career(), (error) => error.code === ACCOUNT_ERROR.SESSION);
    assert.equal(guest.asked.length, 0);

    const stale = api({ '/echoes/me': { status: 401, body: undefined } }, 'old.token');
    await assert.rejects(stale.api.career(), (error) => error.code === ACCOUNT_ERROR.SESSION, 'a token the server no longer takes');
});

test('what the server sends is checked before a screen shows it', () => {
    assert.equal(cleanCareer(null), null);
    assert.equal(cleanCareer({ name: 'no id' }), null);
    const mangled = cleanCareer({ userId: 1, name: 5, level: -3, levelXpNeeded: 0, money: 'lots', rank: { tier: 'wood', division: 9, position: 0 } });
    assert.deepEqual([mangled.name, mangled.level, mangled.levelXpNeeded, mangled.money], ['', 1, 1, 0]);
    assert.deepEqual([mangled.rank.tier, mangled.rank.division, mangled.rank.position], [null, 4, null]);

    assert.deepEqual(cleanMatches('nope'), []);
    const [match] = cleanMatches([{ id: 3, queue: 'Odd', status: 'Odd', outcome: 'Odd', ladderChange: -12.7, players: [{ name: 'x', isMe: 1 }, null] }]);
    assert.deepEqual([match.queue, match.status, match.outcome, match.ladderChange, match.players.length, match.players[0].isMe], ['Normal', 'Completed', 'None', -12, 2, true]);

    const board = cleanLeaderboard({ season: { number: 2 }, entries: [{ position: 1, userId: 7, name: 'Tim', tier: 'gold', division: 4 }, { tier: 'wood' }], me: null });
    assert.deepEqual([board.season.number, board.entries.length, board.me], [2, 1, null]);
});

test('matches and the leaderboard go to their own addresses; the leaderboard is open to guests', async () => {
    const { api: account, asked } = api({
        '/echoes/me/matches?skip=0&take=10': { status: 200, body: [] },
        '/echoes/leaderboard?take=50': { status: 200, body: { season: { number: 1 }, entries: [], me: null } },
    }, 'the.token');
    assert.deepEqual(await account.matches(), []);
    assert.equal((await account.leaderboard()).season.number, 1);
    assert.deepEqual(asked.map((request) => request.url), ['/echoes/me/matches?skip=0&take=10', '/echoes/leaderboard?take=50']);

    const guest = api({ '/echoes/leaderboard?take=50': { status: 200, body: { season: { number: 1 }, entries: [] } } });
    assert.deepEqual((await guest.api.leaderboard()).entries, []);
    assert.equal(guest.asked[0].headers.Authorization, undefined);
});

// ---- The words -------------------------------------------------------------------------------------

test('a rank reads as tier, division and points - or as placement, or unranked', () => {
    assert.equal(rankText(t, CAREER.rank), 'Silver III · 40 LP');
    assert.equal(rankText(zh, CAREER.rank), '白银 III · 40 胜点');
    assert.equal(rankText(t, { tier: 'master', division: 0, points: 120 }), 'Master · 120 LP');
    assert.equal(rankText(t, { tier: null, placements: 2, placementsNeeded: 5 }), 'Placement 2/5');
    assert.equal(rankText(t, { tier: null, placements: 0, placementsNeeded: 5 }), 'Unranked');
    assert.equal(tierName(t, null, 0), null);
    for (const tier of RANK_TIERS) {
        assert.notEqual(t(`account.tier.${tier}`), `account.tier.${tier}`);
        assert.notEqual(zh(`account.tier.${tier}`), t(`account.tier.${tier}`), `${tier} has a Chinese name`);
    }
});

test('times, win rates and what a match did to the ladder', () => {
    assert.equal(playTimeText(t, 7500), '2 h 5 min');
    assert.equal(playTimeText(t, 300), '5 min');
    assert.equal(clockText(725), '12:05');
    assert.equal(winRate(3, 1), 75);
    assert.equal(winRate(0, 0), null);
    assert.equal(ladderText(t, { queue: 'Ranked', placement: false, ladderChange: 24 }), '+24 LP');
    assert.equal(ladderText(t, { queue: 'Ranked', placement: false, ladderChange: -16 }), '-16 LP');
    assert.equal(ladderText(t, { queue: 'Ranked', placement: true, ladderChange: 0 }), 'Placement');
    assert.equal(ladderText(t, { queue: 'Normal', placement: false, ladderChange: 0 }), '');
});

test('the results screen says what the match did for the record - or why it did nothing', () => {
    const mine = { outcome: 'Win', xpGained: 140, level: 3, levelXp: 20, levelXpNeeded: 250, leveledUp: false, ladderChange: 24, tier: 'silver', division: 4, points: 24, placementsLeft: 0 };
    const settled = (overrides = {}, own = {}) => ({ matchId: 'm', queue: 'Ranked', status: 'Completed', mine: { ...mine, ...own }, ...overrides });
    const texts = (...args) => settlementLines(t, ...args).map((line) => line.text);

    assert.deepEqual(texts(null, false), [t('mp.result.record.guest')]);
    assert.deepEqual(texts(null, true), [t('mp.result.record.waiting')]);
    assert.deepEqual(texts(settled(), true), ['+140 XP · Level 3 (20/250)', '+24 LP · Silver IV · 24 LP']);
    assert.deepEqual(settlementLines(t, settled({}, { ladderChange: -16 }), true).map((line) => line.tone), ['good', 'bad']);
    assert.deepEqual(texts(settled({}, { leveledUp: true }), true)[0], '+140 XP · Level up! Level 3');
    assert.deepEqual(texts(settled({}, { placementsLeft: 3, tier: null }), true)[1], 'Placement match: 3 more to a rank.');
    assert.deepEqual(texts(settled({}, { ladderChange: 0 }), true)[1], 'Placed: Silver IV · 24 LP');
    assert.deepEqual(texts(settled({}, { ladderChange: 0, outcome: 'Draw' }), true)[1], '0 LP · Silver IV · 24 LP');
    assert.deepEqual(texts(settled({ queue: 'Normal' }), true)[1], t('mp.result.record.normal'));
    assert.deepEqual(texts(settled({ status: 'Disputed' }), true), [t('mp.result.record.disputed')]);
    assert.deepEqual(texts(settled({ status: 'NoResult' }), true), [t('mp.result.record.none')]);
    assert.deepEqual(texts({ ...settled(), mine: null }, true), [t('mp.result.record.none')]);
    assert.deepEqual(texts(settled({}, { outcome: 'Abandon', xpGained: 0 }), true), [t('mp.result.record.abandon')]);
});

// ---- In the headset --------------------------------------------------------------------------------

const EXIT = { label: 'Leave VR', select() {} };

function vrView(overrides = {}) {
    const calls = [];
    const view = {
        signedIn: true, career: CAREER, matches: null, leaderboard: null, error: null, page: CAREER_PAGES[0],
        setPage: (page) => calls.push(['page', page]), playAsGuest: () => calls.push(['guest']), back: () => calls.push(['back']),
        openCareer: () => calls.push(['open']), closeCareer: () => calls.push(['close']), ...overrides,
    };
    return { view, calls };
}

test('in the headset a pilot who is not signed in is asked, and told where to sign in', () => {
    const { view, calls } = vrView({ signedIn: false, career: null });
    const menu = accountQuestion(t, view, EXIT);

    assert.equal(menu.key, 'account:ask');
    assert.deepEqual(menu.lines, [t('account.gate.text'), t('account.gate.vr')]);
    assert.deepEqual(menu.items.map((item) => item.label), [t('account.gate.guest'), t('ui.back'), 'Leave VR']);
    menu.items[0].select();
    menu.items[1].select();
    assert.deepEqual(calls, [['guest'], ['back']]);
});

test('the multiplayer menu\'s row says who is flying', () => {
    const { view, calls } = vrView();
    const row = accountRow(t, view);
    assert.deepEqual([row.id, row.label, row.sub], ['career', 'Service record', 'Tim · Level 4 · Silver III · 40 LP']);
    row.select();
    assert.deepEqual(calls, [['open']]);
    assert.equal(accountRow(t, vrView({ career: null }).view).sub, t('account.bar.loading'));
    const guest = accountRow(t, vrView({ signedIn: false, career: null }).view);
    assert.deepEqual([guest.label, guest.sub], ['Leaderboard', t('account.vr.guest')]);
});

test('the record in the headset is a page at a time; a guest has the leaderboard only', () => {
    const matches = cleanMatches([{ id: 1, status: 'Completed', queue: 'Ranked', outcome: 'Win', shipClassId: 'kestrel', pilotKills: 3, deaths: 1, assists: 2, xpGained: 140, ladderChange: 24, durationSeconds: 725 }]);
    const leaderboard = cleanLeaderboard({ season: { number: 2 }, entries: [{ position: 1, userId: 9, name: 'Ann', tier: 'gold', division: 4, points: 10 }], me: { position: 12, userId: 7, name: 'Tim', tier: 'silver', division: 3, points: 40 } });
    const { view, calls } = vrView({ matches, leaderboard });

    const overview = careerMenu(t, view, EXIT);
    assert.equal(overview.key, 'career:overview');
    assert.equal(overview.lines[0], 'Tim · Level 4 · Silver III · 40 LP');
    assert.ok(overview.lines.some((line) => line.includes('9 matches')));
    assert.deepEqual(overview.items.map((item) => item.label), ['Service record', t('ui.back'), 'Leave VR']);
    overview.items[0].right();
    overview.items[0].left();
    overview.items[1].select();
    assert.deepEqual(calls, [['page', 'matches'], ['page', 'leaderboard'], ['close']]);

    assert.deepEqual(careerMenu(t, { ...view, page: 'matches' }, EXIT).lines, ['Victory · Kestrel · 3/1/2 · +140 XP · +24 LP · 12:05']);
    assert.deepEqual(careerMenu(t, { ...view, page: 'leaderboard' }, EXIT).lines, ['Season 2', '1. Ann · Gold IV · 10 LP', '12. Tim · Silver III · 40 LP']);
    assert.deepEqual(careerMenu(t, { ...view, page: 'matches', matches: null }, EXIT).lines, [t('career.loading')]);

    const guest = careerMenu(t, { ...view, signedIn: false, career: null, page: 'overview' }, EXIT);
    assert.equal(guest.key, 'career:leaderboard');
    assert.deepEqual(guest.items.map((item) => item.label), [t('ui.back'), 'Leave VR']);
    assert.ok(guest.lines.includes(t('account.gate.vr')));
});

test('the result panel in the headset has one line for the record', () => {
    const settlement = { matchId: 'm', queue: 'Normal', status: 'Completed', mine: { outcome: 'Win', xpGained: 90, level: 2, levelXp: 10, levelXpNeeded: 200, leveledUp: false, ladderChange: 0, tier: null, division: 0, points: 0, placementsLeft: 0 } };

    assert.equal(recordLine(t, { me: null, settlement }, 'm'), null);
    assert.equal(recordLine(t, { me: { isGuest: true }, settlement: null }, 'm'), t('mp.result.record.guest'));
    assert.equal(recordLine(t, { me: { isGuest: false }, settlement }, 'm'), `+90 XP · Level 2 (10/200) · ${t('mp.result.record.normal')}`);
    assert.equal(recordLine(t, { me: { isGuest: false }, settlement }, 'another'), t('mp.result.record.waiting'), 'the last match\'s settlement says nothing of this one');
});
