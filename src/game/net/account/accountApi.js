/**
 * The game's end of the site's accounts and of a pilot's career in multiplayer (the backend's
 * AuthController and EchoesController): signing in, and reading back what the server keeps of
 * an account - its level, its rank this season, its matches, the leaderboard. Nothing here
 * knows the browser: it is given `fetch`, the server's address and where the token is, and
 * runs as well in Node (tests/game/account.test.js).
 *
 * Matches are not written from here. The lobby server settles a match on what the devices in
 * it report (net/lobby/LanMultiplayer.js `reportResult`); this only reads the result.
 */

/** What went wrong, as keys of the i18n files (`account.error.*`). */
export const ACCOUNT_ERROR = Object.freeze({
    NETWORK: 'account.error.network',
    CREDENTIALS: 'account.error.credentials',
    CAPTCHA: 'account.error.captcha',
    EXISTS: 'account.error.exists',
    PASSWORD: 'account.error.password',
    EMAIL: 'account.error.email',
    NAME: 'account.error.name',
    /** The token is no longer good: the player is signed out. */
    SESSION: 'account.error.session',
    UNKNOWN: 'account.error.unknown',
});

/** The server's own words for a refusal (AuthService), and what each means here. */
const SERVER_MESSAGES = Object.freeze([
    [/invalid email or password/i, ACCOUNT_ERROR.CREDENTIALS],
    [/captcha/i, ACCOUNT_ERROR.CAPTCHA],
    [/already exists/i, ACCOUNT_ERROR.EXISTS],
    [/password must be/i, ACCOUNT_ERROR.PASSWORD],
    [/invalid email/i, ACCOUNT_ERROR.EMAIL],
    [/name/i, ACCOUNT_ERROR.NAME],
]);

export const MIN_PASSWORD_LENGTH = 8;
/** The ladder's tiers, lowest first (the backend's EchoesLadder.Tiers). */
export const RANK_TIERS = Object.freeze(['iron', 'bronze', 'silver', 'gold', 'platinum', 'emerald', 'diamond', 'master', 'grandmaster', 'challenger']);
export const MATCH_OUTCOMES = Object.freeze(['None', 'Win', 'Loss', 'Draw', 'Abandon']);
export const MATCH_STATUSES = Object.freeze(['Completed', 'Disputed', 'NoResult', 'Voided']);

export class AccountError extends Error {
    constructor(code, cause = null) {
        super(code);
        this.name = 'AccountError';
        this.code = code;
        this.cause = cause;
    }
}

const count = (value) => (Number.isFinite(value) && value > 0 ? Math.floor(value) : 0);
const whole = (value) => (Number.isFinite(value) ? Math.trunc(value) : 0);
const text = (value, length = 64) => (typeof value === 'string' ? value.slice(0, length) : '');
const oneOf = (allowed, value, fallback) => (allowed.includes(value) ? value : fallback);
const tierOrNull = (value) => (RANK_TIERS.includes(value) ? value : null);
const list = (value, most) => (Array.isArray(value) ? value.slice(0, most) : []);

/** When a JWT expires (seconds since 1970), or null if it does not say. */
export function tokenExpiry(token) {
    try {
        const payload = token.split('.')[1].replace(/-/g, '+').replace(/_/g, '/');
        const { exp } = JSON.parse(atob(payload + '='.repeat((4 - (payload.length % 4)) % 4)));
        return Number.isFinite(exp) ? exp : null;
    } catch {
        return null;
    }
}

function cleanSeason(raw) {
    return { number: Math.max(1, count(raw?.number)), startsAt: text(raw?.startsAt), endsAt: text(raw?.endsAt) };
}

function cleanRank(raw) {
    return {
        tier: tierOrNull(raw?.tier),
        division: Math.min(4, count(raw?.division)),
        points: count(raw?.points),
        pointsToPromote: count(raw?.pointsToPromote),
        placements: count(raw?.placements),
        placementsNeeded: count(raw?.placementsNeeded),
        wins: count(raw?.wins),
        losses: count(raw?.losses),
        position: count(raw?.position) || null,
        peakTier: tierOrNull(raw?.peakTier),
        peakDivision: Math.min(4, count(raw?.peakDivision)),
    };
}

/** A career as the server sent it (EchoesCareerDTO), with every field of the type the screens expect; null if it is not one. */
export function cleanCareer(raw) {
    if (!raw || typeof raw !== 'object' || !Number.isFinite(raw.userId)) return null;
    return {
        userId: raw.userId,
        name: text(raw.name, 50),
        level: Math.max(1, count(raw.level)),
        levelXp: count(raw.levelXp),
        levelXpNeeded: Math.max(1, count(raw.levelXpNeeded)),
        totalXp: count(raw.totalXp),
        playSeconds: count(raw.playSeconds),
        matchesPlayed: count(raw.matchesPlayed),
        wins: count(raw.wins),
        losses: count(raw.losses),
        pilotKills: count(raw.pilotKills),
        shipKills: count(raw.shipKills),
        deaths: count(raw.deaths),
        assists: count(raw.assists),
        money: whole(raw.money),
        season: cleanSeason(raw.season),
        rank: cleanRank(raw.rank),
    };
}

/** An account's matches (EchoesMatchDTO), newest first. */
export function cleanMatches(raw) {
    return list(raw, 50).filter((match) => match && typeof match === 'object').map((match) => ({
        id: count(match.id),
        endedAt: text(match.endedAt),
        durationSeconds: count(match.durationSeconds),
        mode: text(match.mode, 32),
        queue: match.queue === 'Ranked' ? 'Ranked' : 'Normal',
        status: oneOf(MATCH_STATUSES, match.status, 'Completed'),
        winnerFaction: match.winnerFaction ? text(match.winnerFaction, 32) : null,
        outcome: oneOf(MATCH_OUTCOMES, match.outcome, 'None'),
        faction: match.faction ? text(match.faction, 32) : null,
        shipClassId: text(match.shipClassId, 32),
        pilotKills: count(match.pilotKills),
        shipKills: count(match.shipKills),
        deaths: count(match.deaths),
        assists: count(match.assists),
        score: count(match.score),
        xpGained: count(match.xpGained),
        ladderChange: whole(match.ladderChange),
        placement: Boolean(match.placement),
        players: list(match.players, 16).map((pilot) => ({
            name: text(pilot?.name, 50),
            isBot: Boolean(pilot?.isBot),
            isMe: Boolean(pilot?.isMe),
            faction: pilot?.faction ? text(pilot.faction, 32) : null,
            shipClassId: text(pilot?.shipClassId, 32),
            outcome: oneOf(MATCH_OUTCOMES, pilot?.outcome, 'None'),
            pilotKills: count(pilot?.pilotKills),
            shipKills: count(pilot?.shipKills),
            deaths: count(pilot?.deaths),
            assists: count(pilot?.assists),
            score: count(pilot?.score),
            left: Boolean(pilot?.left),
        })),
    }));
}

function cleanEntry(raw) {
    if (!raw || typeof raw !== 'object' || !tierOrNull(raw.tier)) return null;
    return {
        position: Math.max(1, count(raw.position)),
        userId: whole(raw.userId),
        name: text(raw.name, 50),
        level: Math.max(1, count(raw.level)),
        tier: raw.tier,
        division: Math.min(4, count(raw.division)),
        points: count(raw.points),
        wins: count(raw.wins),
        losses: count(raw.losses),
    };
}

/** The season's leaderboard (EchoesLeaderboardDTO): its first accounts, and the caller's own line if they have one. */
export function cleanLeaderboard(raw) {
    return {
        season: cleanSeason(raw?.season),
        entries: list(raw?.entries, 100).map(cleanEntry).filter(Boolean),
        me: cleanEntry(raw?.me),
    };
}

export class AccountApi {
    /**
     * @param {object} params
     * @param {string} params.baseUrl where the backend is, ending in a slash ('' or '/' for this page's own origin)
     * @param {typeof fetch} params.fetch
     * @param {() => string | null} params.getToken the signed-in player's token, or null
     */
    constructor({ baseUrl, fetch, getToken }) {
        this.baseUrl = baseUrl;
        this.fetch = fetch;
        this.getToken = getToken;
    }

    /** One request; the answer's JSON (null for none), or an AccountError saying what went wrong. */
    async request(path, { method = 'GET', body = null, signedIn = false } = {}) {
        const headers = {};
        if (body) headers['Content-Type'] = 'application/json';
        const token = this.getToken();
        if (token) headers.Authorization = `Bearer ${token}`;
        else if (signedIn) throw new AccountError(ACCOUNT_ERROR.SESSION);
        let response;
        try {
            response = await this.fetch(`${this.baseUrl}${path}`, { method, headers, body: body ? JSON.stringify(body) : undefined });
        } catch (error) {
            throw new AccountError(ACCOUNT_ERROR.NETWORK, error);
        }
        const answer = await response.json().catch(() => null);
        if (response.ok) return answer;
        // (Signing in answers 401 for a wrong password; anywhere else it means the token is no longer good.)
        if (response.status === 401 && signedIn) throw new AccountError(ACCOUNT_ERROR.SESSION);
        const said = typeof answer?.message === 'string' ? answer.message : '';
        throw new AccountError(SERVER_MESSAGES.find(([pattern]) => pattern.test(said))?.[1] ?? ACCOUNT_ERROR.UNKNOWN);
    }

    /** Signs in; answers the account's token. `captcha` is the Turnstile token the server asks for. */
    async login({ email, password, captcha }) {
        const answer = await this.request('auth/login', { method: 'POST', body: { email, password, cf_turnstile_token: captcha } });
        const token = answer?.jwtToken ?? answer?.JwtToken;
        if (typeof token !== 'string' || !token) throw new AccountError(ACCOUNT_ERROR.UNKNOWN);
        return token;
    }

    /** Makes an account (the player signs in with it afterwards). */
    async register({ name, email, password, captcha }) {
        await this.request('auth/register', { method: 'POST', body: { name, email, password, cf_turnstile_token: captcha } });
    }

    /** The signed-in account's career. */
    async career() {
        const career = cleanCareer(await this.request('echoes/me', { signedIn: true }));
        if (!career) throw new AccountError(ACCOUNT_ERROR.UNKNOWN);
        return career;
    }

    async matches(skip = 0, take = 10) {
        return cleanMatches(await this.request(`echoes/me/matches?skip=${count(skip)}&take=${count(take) || 10}`, { signedIn: true }));
    }

    /** The season's leaderboard; open to guests, who get no line of their own. */
    async leaderboard(take = 50) {
        return cleanLeaderboard(await this.request(`echoes/leaderboard?take=${count(take) || 50}`));
    }
}
