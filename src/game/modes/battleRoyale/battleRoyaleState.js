import { BATTLE_ROYALE, PLAYER_FACTIONS, STAR_SYSTEM } from '../../config/battleRoyale.js';
import { CONQUEST } from '../../config/conquest.js';
import { GAME_MODE } from '../../config/gameModes.js';
import { RATING_ORDER } from '../../config/playerShips.js';
import { MATCH_PHASE } from '../../net/match/matchState.js';
import { LOYALTY } from './allegiance.js';
import { PLANET_STATUS } from './collapse.js';
import { SPOILS, SPOIL_ORDER } from '../../config/weapons.js';
import { isPirate } from './allegiance.js';
import { EQUIPMENT, EQUIPMENT_ORDER } from './equipment.js';
import { RAID_STAGE } from './raids.js';

/**
 * The battle royale's match state, as each player's device receives it (built by
 * BattleRoyaleMode.describeState; this file is its description and its check).
 *
 * {
 *   mode, matchId,        'battleRoyale' (the evacuation) or 'conquest' (MATCH_MODES): conquest plays by the same
 *                         rules but for what its `conquest` entry is about, and its state is this one
 *   phase,                MATCH_PHASE
 *   winner,               the winning side once the match is over, or null (nobody won)
 *   record,               once the match is over: every pilot's part in it, those who left included (null before) -
 *                         [{ id, name, classId, bot, faction, kills, pilotKills, deaths, assists, score, left, early }];
 *                         what each device reports to the lobby server (cleanMatchRecord)
 *   time,                 seconds played
 *   clock,                seconds on the collapse clock, to a hundredth (null before anybody is in the system):
 *                         what the planets' `fallsAt` / `goneAt` are times on (planetFall.js FallClock)
 *   intro,                seconds of introduction left (nobody is in the system yet), or null once it is over
 *   skip: {               while the introduction is on (else null): it ends early once every player has asked to skip it
 *     voted, voters,      how many players have asked, of how many (the computer-flown ones are not asked)
 *     you,                whether this player has
 *   },
 *   finalStand,           seconds left of the last planet's stand, or null before it
 *   out: [faction],       the sides that are out (every pilot of theirs was down at once)
 *   conquest: {           in a conquest match (null in the evacuation):
 *     seconds, left,      how long the match is fought, and how much of that is left
 *     ore,                { dawn, umbra, pirate }: the ore each side has mined so far - the score: the most when
 *                         time is up wins (every station held yields CONQUEST.ore.amount every CONQUEST.ore.seconds)
 *     tally,              { dawn, umbra, pirate }: stations each side holds now - what it is mining with, and
 *                         what settles it between sides that have mined as much
 *     protection,         { faction, left }: the side that is behind and is protected for `left` more seconds -
 *                         taking a station pays its pilots double (modes/conquest/protection.js); null while none is
 *   },
 *   events: {             what is happening to the whole system (events.js), the same for every player:
 *     flare,              a solar flare: { in, left } - seconds until it is here (0: it is on) and seconds it
 *                         lasts from then; null when none is coming
 *     drop,               a supply pod: { planet, item, at, in, left } - where it drops (and the point there,
 *                         [x, y, z] in that place's axes), the piece of equipment in it, seconds until it drops
 *                         (0: it is there) and seconds it waits from then; null when there is none
 *     meteors,            a meteor shower: { planet, in, left } - the planet whose sky it crosses, seconds until
 *                         its first rocks are at the station there (0: they are) and seconds until the last is
 *                         through from then; null when there is none. (The rocks themselves are told to the
 *                         devices at that planet with the place: net/server/Zone.js `describe`.)
 *   },
 *   you: {
 *     faction,            the side this player is on now (it changes if they turn pirate)
 *     planet,             where they are
 *     alive,
 *     points, summons,    refit points and calls for reinforcements not yet used (a pirate's calls are their
 *                         side's, shared: every pirate is shown the same count)
 *     raidVote,           while the pirates vote on a call (pirates only, else null): { by, planet, left, agreed,
 *                         voters, you } - who put it and where, the seconds left, how many have agreed of how
 *                         many, and whether this pilot has
 *     upgrades,           { rating: levels } installed on their ship
 *     loyalty,            LOYALTY
 *     jump: { cooldown, to, spool, trapped, reach },   seconds until the drive is charged; the jump in progress;
 *                         stuck on a swallowed planet; orbits the next jump can cross (jumpChoice says what
 *                         a jump to a planet would be)
 *     dock,               the station where they are: { ready, left, seconds, busy } - can they clamp on; seconds
 *                         left of a docking in progress (else null) out of `seconds`; `busy`: { faction, name } of
 *                         the pilot whose ship is in the dock while that alone keeps them out of it (a dock holds
 *                         one ship at a time), else null; null while they have no ship
 *     picks,              pieces of equipment they may still choose
 *     equipment,          { item: count } they carry (equipment.js)
 *     spoils: [SPOIL],    the spoils fitted to their ship (config/weapons.js SPOIL: out of a plundered station, or
 *                         out of a pirate battleship's wreck), gone with it
 *     kitted,             true for a pilot dealt into the pirates: they started with a piece of everything, and
 *                         what they chose before the match counted for nothing (BATTLE_ROYALE.pirates)
 *     effects,            { gravityShield, emergencyShield, nanoCoating }: seconds each is still on (0: off);
 *                         { memoryMetal }: seconds until memory metal starts on a hurt hull (0: nothing to
 *                         wait for), { memoryMetalMending }: 1 while it is mending the hull
 *     shielded: [id],     the pilots where they are whose gravity shields are on (themself too): the
 *                         black hole's pull does not show on those ships
 *     respawn,            while they are down: { wait, stations, contested, falling, choose, next } - seconds
 *                         until they may come back (0: now); the planets whose stations their side holds and may
 *                         come back to, the one they would be sent to first; those their side holds but
 *                         another side is docked at, taking them (not to be chosen); those their side holds on
 *                         a planet that will be swallowed before a new ship could jump away (not to be chosen); seconds left to choose
 *                         before they are sent (null: not counting); the wait after their next comeback.
 *                         `reentry` (conquest): the planet they jump back into the system at once the wait
 *                         is over, their side holding no station at all - else null.
 *                         Null while they fly.
 *     out,                whether their side is out of the match (they do not come back)
 *     watching,           while they are down: the player id of the pilot they watch fly, or null
 *     watched: {          while they watch somebody fly: that pilot as the HUD shows them in place of the
 *                         player's own ship (whose instruments come with the snapshots), else null:
 *       id, planet,       who, and where they fly
 *       upgrades,         { rating: levels } installed on their ship
 *       jump,             their jump drive, as `jump` above
 *       dock,             a docking of theirs in progress: { left, seconds }, else null
 *       equipment, effects, spoils,   what they carry and which of it is on, as above
 *     },
 *     team: [{            their comrades (the pirates are comrades too):
 *       id, name, classId, bot,
 *       planet,           where they fly, or null while they are down
 *       alive,
 *       hull, shield,     percent (0 while down)
 *       docking,          clamped on to a station, taking it
 *       wait,             while down: seconds until they may come back (0: they may), null if they cannot
 *     }],
 *   },
 *   planets: [{           innermost first
 *     id, status, changesIn,
 *     fallsAt, goneAt,    when it starts to fall in and when it is swallowed, on the collapse clock
 *                         (null for the last planet, which never does)
 *     known,              whether their side has eyes on the planet (a pilot there, its station, or a
 *                         beacon); if not, the next three are null
 *     owner,              the side that holds its station (in conquest known of every planet: it is what the score comes from)
 *     forces,             { dawn, umbra, pirate }: ships there, players' included
 *     docking,            a side whose ship is docked at the station right now
 *     takenIn,            while that ship is taking a station some side holds: seconds until it has it (else null)
 *     plundered,          whether a pirate battleship has plundered the station: taking it pays nothing any more
 *     raid,               a pirate battleship that has come for its station (raids.js): { faction, stage, in, dock } -
 *                         RAID_STAGE; seconds until it is at the dock (0: it is); seconds until the station is
 *                         plundered while it is clamped on (else null). Null when there is none
 *     loot,               what the wreck of such a battleship has left to be taken: { item, at, left } - which of
 *                         the spoils, the point there ([x, y, z] in that place's axes) and the seconds it stays; else null
 *     beacon,             whether a beacon of theirs watches it
 *     comrades: [name],
 *   }],
 *   players: [{ id, name, classId, bot, faction, alive, score, kills, deaths }],   `bot`: computer-flown
 * }
 */

/** The modes whose match states are this one (modes/index.js GAME_MODES). */
export const MATCH_MODES = GAME_MODE;
const MODE_IDS = Object.values(MATCH_MODES);
/** True for the state (or the announcement: its `mode`) of a conquest match. */
export const isConquest = (match) => match?.mode === MATCH_MODES.CONQUEST;

const PLANET_IDS = new Set(STAR_SYSTEM.planets.map((planet) => planet.id));
const oneOf = (allowed, value, fallback) => (allowed.includes(value) ? value : fallback);
const count = (value) => (Number.isFinite(value) && value > 0 ? Math.floor(value) : 0);
const seconds = (value) => (Number.isFinite(value) ? Math.max(0, value) : null);
const planetId = (value) => (PLANET_IDS.has(value) ? value : null);
const sideOrNull = (value) => (PLAYER_FACTIONS.includes(value) ? value : null);
/** Real planet ids only, each once, in the order sent. */
const planetList = (value) => (Array.isArray(value) ? [...new Set(value.slice(0, 16).map(planetId).filter(Boolean))] : []);

const cleanUpgrades = (raw) => Object.fromEntries(RATING_ORDER.map((rating) => [rating, count(raw?.[rating])]));
const cleanJump = (raw) => ({
    cooldown: seconds(raw?.cooldown) ?? 0,
    to: planetId(raw?.to),
    spool: seconds(raw?.spool),
    trapped: Boolean(raw?.trapped),
    reach: Math.max(1, count(raw?.reach)),
});
const percentOf = (share) => Math.round(share * 100);
/** The numbers the words about each of the spoils quote (`mp.equipment.<spoil>.effect`): one table for all three. */
export const SPOILS_TEXT_PARAMS = Object.freeze({
    beam: SPOILS.beamDamage,
    torpedo: SPOILS.torpedoDamage,
    seconds: SPOILS.erosion.seconds,
    attack: percentOf(SPOILS.erosion.perSecond.attack),
    balanced: percentOf(SPOILS.erosion.perSecond.balanced),
    defense: percentOf(SPOILS.erosion.perSecond.defense),
    boost: SPOILS.boostSpeed,
});

/** The spoils in a list (`you.spoils`): real ones only, each once, in the order they are always listed in. */
const cleanSpoils = (raw) => (Array.isArray(raw) ? SPOIL_ORDER.filter((spoil) => raw.includes(spoil)) : []);
const RAID_STAGES = Object.values(RAID_STAGE);
/** A pirate battleship at a planet (`raid` of a planet), or null. */
function cleanRaid(raw) {
    if (!raw || typeof raw !== 'object' || !sideOrNull(raw.faction) || !RAID_STAGES.includes(raw.stage)) return null;
    return { faction: raw.faction, stage: raw.stage, in: count(raw.in), dock: raw.stage === RAID_STAGE.DOCKING ? count(raw.dock) : null };
}
/** The pirates' vote on a call for reinforcements (`you.raidVote`), or null. */
function cleanRaidVote(raw) {
    if (!raw || typeof raw !== 'object' || !planetId(raw.planet)) return null;
    return {
        by: String(raw.by ?? '').slice(0, 40), planet: raw.planet, left: count(raw.left),
        agreed: count(raw.agreed), voters: Math.max(1, count(raw.voters)), you: raw.you === true,
    };
}
/** What a battleship's wreck has left at a planet (`loot` of a planet), or null. */
function cleanLoot(raw) {
    const point = Array.isArray(raw?.at) && raw.at.length === 3 && raw.at.every(Number.isFinite);
    if (!raw || typeof raw !== 'object' || !SPOIL_ORDER.includes(raw.item) || !point) return null;
    return { item: raw.item, at: [...raw.at], left: count(raw.left) };
}
const cleanEquipment = (raw) => Object.fromEntries(EQUIPMENT_ORDER.map((item) => [item, count(raw?.[item])]));
/** What `effects` holds, in the order a HUD lists them (each is shown as `mp.equipment.effect.<name>`). */
export const EQUIPMENT_EFFECTS = Object.freeze(['gravityShield', 'emergencyShield', 'nanoCoating', 'memoryMetal', 'memoryMetalMending']);
const cleanEffects = (raw) => Object.fromEntries(EQUIPMENT_EFFECTS.map((effect) => [effect, count(raw?.[effect])]));

/** What is happening to the whole system (`events`): a flare, a supply pod and a meteor shower, each null when there is none. */
function cleanEvents(raw) {
    const flare = raw?.flare;
    const drop = raw?.drop;
    const meteors = raw?.meteors;
    const point = Array.isArray(drop?.at) && drop.at.length === 3 && drop.at.every(Number.isFinite);
    return {
        flare: flare && typeof flare === 'object' && seconds(flare.in) !== null ? { in: count(flare.in), left: count(flare.left) } : null,
        drop: drop && typeof drop === 'object' && planetId(drop.planet) && EQUIPMENT_ORDER.includes(drop.item) && point && seconds(drop.in) !== null
            ? { planet: drop.planet, item: drop.item, at: [...drop.at], in: count(drop.in), left: count(drop.left) }
            : null,
        meteors: meteors && typeof meteors === 'object' && planetId(meteors.planet) && seconds(meteors.in) !== null
            ? { planet: meteors.planet, in: count(meteors.in), left: count(meteors.left) }
            : null,
    };
}

/** How a conquest match stands (`conquest`), or null for a state that says nothing of it. */
function cleanConquest(raw) {
    if (!raw || typeof raw !== 'object') return null;
    const bySide = (value) => Object.fromEntries(PLAYER_FACTIONS.map((faction) => [faction, count(value?.[faction])]));
    const { protection } = raw;
    return {
        seconds: Math.max(1, count(raw.seconds)),
        left: count(raw.left),
        tally: bySide(raw.tally),
        ore: bySide(raw.ore),
        protection: protection && typeof protection === 'object' && sideOrNull(protection.faction) && count(protection.left) > 0
            ? { faction: protection.faction, left: count(protection.left) }
            : null,
    };
}

/** The pilot whose ship is clamped on to a station (`you.dock.busy`): { faction, name }, or null. */
function cleanOccupant(raw) {
    if (!raw || typeof raw !== 'object' || !sideOrNull(raw.faction)) return null;
    return { faction: raw.faction, name: String(raw.name ?? '').slice(0, 40) };
}

/** The pilot a player who is down watches (`you.watched`), or null. */
function cleanWatched(raw) {
    if (!raw || typeof raw !== 'object' || typeof raw.id !== 'string') return null;
    const dock = raw.dock && typeof raw.dock === 'object' && seconds(raw.dock.left) !== null
        ? { left: seconds(raw.dock.left), seconds: Math.max(1, seconds(raw.dock.seconds) ?? 1) }
        : null;
    return {
        id: raw.id.slice(0, 64),
        planet: planetId(raw.planet),
        upgrades: cleanUpgrades(raw.upgrades),
        jump: cleanJump(raw.jump),
        dock,
        equipment: cleanEquipment(raw.equipment),
        spent: cleanEquipment(raw.spent),
        spoils: cleanSpoils(raw.spoils),
        effects: cleanEffects(raw.effects),
    };
}

function cleanYou(raw) {
    if (!raw || typeof raw !== 'object') return null;
    const upgrades = cleanUpgrades(raw.upgrades);
    const respawn = raw.respawn && typeof raw.respawn === 'object'
        ? {
            wait: seconds(raw.respawn.wait) ?? 0,
            stations: planetList(raw.respawn.stations),
            contested: planetList(raw.respawn.contested),
            falling: planetList(raw.respawn.falling),
            choose: seconds(raw.respawn.choose),
            next: seconds(raw.respawn.next) ?? 0,
            reentry: planetId(raw.respawn.reentry),
        }
        : null;
    return {
        faction: oneOf(PLAYER_FACTIONS, raw.faction, PLAYER_FACTIONS[0]),
        planet: planetId(raw.planet),
        alive: Boolean(raw.alive),
        points: count(raw.points),
        summons: count(raw.summons),
        raidVote: cleanRaidVote(raw.raidVote),
        upgrades,
        loyalty: oneOf(Object.values(LOYALTY), raw.loyalty, LOYALTY.TRUSTED),
        jump: cleanJump(raw.jump),
        dock: raw.dock && typeof raw.dock === 'object'
            ? { ready: Boolean(raw.dock.ready), left: seconds(raw.dock.left), seconds: Math.max(1, seconds(raw.dock.seconds) ?? 1), busy: cleanOccupant(raw.dock.busy) }
            : null,
        picks: count(raw.picks),
        equipment: cleanEquipment(raw.equipment),
        spent: cleanEquipment(raw.spent),
        kitted: raw.kitted === true,
        spoils: cleanSpoils(raw.spoils),
        effects: cleanEffects(raw.effects),
        shielded: Array.isArray(raw.shielded) ? raw.shielded.slice(0, 16).filter((id) => typeof id === 'string').map((id) => id.slice(0, 64)) : [],
        respawn,
        out: Boolean(raw.out),
        watching: typeof raw.watching === 'string' ? raw.watching.slice(0, 64) : null,
        // Only while they are down, and only the one they watch.
        watched: !raw.alive && typeof raw.watching === 'string' && raw.watched?.id === raw.watching ? cleanWatched(raw.watched) : null,
        team: Array.isArray(raw.team) ? raw.team.slice(0, 16).filter((mate) => mate && typeof mate === 'object').map(cleanTeammate) : [],
    };
}

const percent = (value) => Math.min(100, count(value));

function cleanTeammate(raw) {
    return {
        id: String(raw.id ?? '').slice(0, 64),
        name: String(raw.name ?? '').slice(0, 40),
        classId: String(raw.classId ?? '').slice(0, 40),
        bot: Boolean(raw.bot),
        planet: planetId(raw.planet),
        alive: Boolean(raw.alive),
        hull: percent(raw.hull),
        shield: percent(raw.shield),
        docking: Boolean(raw.docking),
        wait: raw.alive ? null : seconds(raw.wait),
    };
}

/**
 * The match's record (`BattleRoyaleMode.matchRecord`) with every field of the type it should be,
 * or null for none: every pilot's part in a match that is over, as it is reported to the lobby
 * server. Used for what the host sends and for what a checkpoint holds.
 */
export function cleanMatchRecord(raw) {
    if (!Array.isArray(raw) || raw.length === 0) return null;
    return raw.slice(0, 16).map((entry) => ({
        id: String(entry?.id ?? '').slice(0, 64),
        name: String(entry?.name ?? '').slice(0, 40),
        classId: String(entry?.classId ?? ''),
        bot: Boolean(entry?.bot),
        faction: oneOf(PLAYER_FACTIONS, entry?.faction, PLAYER_FACTIONS[0]),
        kills: count(entry?.kills),
        pilotKills: count(entry?.pilotKills),
        deaths: count(entry?.deaths),
        assists: count(entry?.assists),
        score: count(entry?.score),
        left: Boolean(entry?.left),
        early: Boolean(entry?.left) && Boolean(entry?.early),
    }));
}

/**
 * Checks a match state received from the host. Returns a clean copy with every field of
 * the type the UI expects, or null if it is not a battle royale state at all.
 */
export function sanitizeBattleRoyaleState(raw) {
    if (!raw || typeof raw !== 'object' || !MODE_IDS.includes(raw.mode)) return null;
    const conquest = raw.mode === MATCH_MODES.CONQUEST ? cleanConquest(raw.conquest) : null;
    // (A conquest state that does not say how the match stands is no state at all.)
    if (raw.mode === MATCH_MODES.CONQUEST && !conquest) return null;
    if (!Array.isArray(raw.planets) || !Array.isArray(raw.players)) return null;
    if (!Object.values(MATCH_PHASE).includes(raw.phase)) return null;
    return {
        mode: raw.mode,
        matchId: String(raw.matchId ?? ''),
        phase: raw.phase,
        winner: sideOrNull(raw.winner),
        record: cleanMatchRecord(raw.record),
        time: count(raw.time),
        clock: seconds(raw.clock),
        intro: seconds(raw.intro),
        skip: seconds(raw.intro) !== null && raw.skip && typeof raw.skip === 'object'
            ? { voted: count(raw.skip.voted), voters: count(raw.skip.voters), you: Boolean(raw.skip.you) }
            : null,
        finalStand: seconds(raw.finalStand),
        out: Array.isArray(raw.out) ? [...new Set(raw.out.map(sideOrNull).filter(Boolean))] : [],
        events: cleanEvents(raw.events),
        conquest,
        you: cleanYou(raw.you),
        planets: raw.planets.slice(0, 16).filter((planet) => PLANET_IDS.has(planet?.id)).map((planet) => ({
            id: planet.id,
            status: oneOf(Object.values(PLANET_STATUS), planet.status, PLANET_STATUS.SAFE),
            changesIn: seconds(planet.changesIn),
            fallsAt: seconds(planet.goneAt) === null ? null : seconds(planet.fallsAt),
            goneAt: seconds(planet.fallsAt) === null ? null : seconds(planet.goneAt),
            known: Boolean(planet.known),
            beacon: Boolean(planet.beacon),
            owner: planet.known || conquest ? sideOrNull(planet.owner) : null,
            forces: planet.known ? Object.fromEntries(PLAYER_FACTIONS.map((faction) => [faction, count(planet.forces?.[faction])])) : null,
            docking: planet.known ? sideOrNull(planet.docking) : null,
            takenIn: planet.known && sideOrNull(planet.docking) && planet.owner ? seconds(planet.takenIn) : null,
            plundered: Boolean(planet.known) && planet.plundered === true,
            raid: planet.known ? cleanRaid(planet.raid) : null,
            loot: planet.known ? cleanLoot(planet.loot) : null,
            comrades: Array.isArray(planet.comrades) ? planet.comrades.slice(0, 16).map((name) => String(name).slice(0, 40)) : [],
        })),
        players: raw.players.slice(0, 32).map((player) => ({
            id: String(player?.id ?? ''),
            name: String(player?.name ?? '').slice(0, 40),
            classId: String(player?.classId ?? ''),
            bot: Boolean(player?.bot),
            faction: oneOf(PLAYER_FACTIONS, player?.faction, PLAYER_FACTIONS[0]),
            alive: Boolean(player?.alive),
            score: count(player?.score),
            kills: count(player?.kills),
            deaths: count(player?.deaths),
        })),
    };
}

/** The sides with their players, in the order sides are always shown: `[{ faction, players }]`. */
export function rosterBySide(state) {
    return PLAYER_FACTIONS.map((faction) => ({ faction, players: state.players.filter((player) => player.faction === faction) }));
}

/**
 * The headline (an i18n key) for a pilot whose wait is over but who has no station to choose
 * (`you.respawn`, its `stations` empty): every one their side holds is being taken, or about to
 * be swallowed, or some of each.
 */
export function respawnBlockedKey(respawn) {
    if (respawn.falling.length === 0) return 'mp.respawn.allContested';
    return respawn.contested.length === 0 ? 'mp.respawn.allFalling' : 'mp.respawn.allBlocked';
}

/**
 * What a jump to a planet `orbits` away would be for the player (`you` of the match state):
 * null when no jump of theirs reaches it; otherwise `{ overdrive, block }`. `overdrive` when it
 * would burn their overdrive chip: a jump across more than the next orbit, or any jump while
 * the drive is still charging (the chip does not wait for the charge, and leaves it as it was).
 * `block` is why they cannot go right now (an i18n key and its numbers), or null. The host has
 * the last word (BattleRoyaleMode.jumpRefusal); this is what the map shows.
 */
export function jumpChoice(you, orbits) {
    if (orbits < 1 || orbits > you.jump.reach) return null;
    const chip = you.equipment[EQUIPMENT.OVERDRIVE] > 0;
    const charging = you.jump.cooldown > 0;
    let block = null;
    if (!you.alive) block = { key: 'mp.jump.refused.noShip' };
    else if (you.jump.to) block = { key: 'mp.jump.refused.spooling' };
    else if (you.jump.trapped) block = { key: 'mp.hud.jumpTrapped' };
    else if (charging && !chip) block = { key: 'mp.hud.jumpCharging', params: { seconds: you.jump.cooldown } };
    return { overdrive: orbits > 1 || (charging && chip), block };
}

/**
 * How a jump drive reads on the HUD (`jump` and `equipment` of the player's state, or of the
 * pilot they watch), in the words of `t` (i18n): spooling up for a planet, stuck, charging (and
 * whether an overdrive chip could go anyway), or charged.
 */
export function jumpStatusText(t, jump, equipment) {
    if (jump.to) return t('mp.hud.jumpSpooling', { planet: t(`mp.planet.${jump.to}`) });
    if (jump.trapped) return t('mp.hud.jumpTrapped');
    if (jump.cooldown > 0) return t(equipment[EQUIPMENT.OVERDRIVE] > 0 ? 'mp.hud.jumpChargingChip' : 'mp.hud.jumpCharging', { seconds: jump.cooldown });
    return t('mp.hud.jumpReady');
}

/** How a piece of equipment stands on a pilot's ship, as a HUD shows it. */
export const GEAR_STATE = Object.freeze({
    /** Carried, and not doing anything right now. */
    READY: 'ready',
    /** Memory metal on a hurt hull: counting down to the moment it starts mending. */
    WAITING: 'waiting',
    /** On: the seconds it still has, or (memory metal at work) no number at all. */
    ACTIVE: 'active',
    /** Used up or lost, and none left. */
    SPENT: 'spent',
    /** One of the spoils: fitted to the ship and at work for as long as the ship lasts. */
    FITTED: 'fitted',
});

/** The pieces that switch themselves on for a while: the effect's name is the piece's own. */
const TIMED_GEAR = Object.freeze([EQUIPMENT.GRAVITY_SHIELD, EQUIPMENT.EMERGENCY_SHIELD, EQUIPMENT.NANO_COATING]);

/**
 * What a pilot (`you` of the match state, or the pilot they watch) carries, for a HUD's
 * always-on list, in the usual order: `{ item, count, state, seconds }` for every piece they
 * hold, that is on, or that they have used up - a piece they never had is not listed.
 * `count` is what is left in the bag (a piece that is on has already left it); `seconds` is
 * what an ACTIVE piece has left or a WAITING one has to wait, else null. After them the spoils
 * fitted to the ship (`spoils`: config/weapons.js SPOIL), each FITTED - their names and words are
 * the equipment's (`mp.equipment.<item>...`).
 */
export function describeLoadout(pilot) {
    const { equipment, effects } = pilot;
    const spent = pilot.spent ?? {};
    const list = [];
    for (const item of EQUIPMENT_ORDER) {
        const count = equipment[item] ?? 0;
        const entry = (state, seconds = null) => list.push({ item, count, state, seconds });
        if (TIMED_GEAR.includes(item) && effects[item] > 0) entry(GEAR_STATE.ACTIVE, effects[item]);
        else if (item === EQUIPMENT.MEMORY_METAL && count > 0 && effects.memoryMetalMending > 0) entry(GEAR_STATE.ACTIVE);
        else if (item === EQUIPMENT.MEMORY_METAL && count > 0 && effects.memoryMetal > 0) entry(GEAR_STATE.WAITING, effects.memoryMetal);
        else if (count > 0) entry(GEAR_STATE.READY);
        else if (spent[item] > 0) entry(GEAR_STATE.SPENT);
    }
    for (const item of pilot.spoils ?? []) list.push({ item, count: 1, state: GEAR_STATE.FITTED, seconds: null });
    return list;
}

/** What a line of `describeLoadout` is doing, in a word or a number in the words of `t` ('' for a piece that just sits there). */
export function gearStateText(t, { state, seconds }) {
    switch (state) {
        case GEAR_STATE.ACTIVE: return seconds === null ? t('mp.loadout.mending') : t('mp.loadout.seconds', { seconds });
        case GEAR_STATE.WAITING: return t('mp.loadout.waiting', { seconds });
        case GEAR_STATE.SPENT: return t('mp.loadout.spent');
        default: return '';
    }
}

/**
 * The effects worth a line in the middle of the pilot's view (the headset's head-up pane):
 * the ones that run out and change what the pilot dares meanwhile. Memory metal is not one -
 * it is at work most of the time, and the gear list says so.
 */
export const HEAD_UP_EFFECTS = TIMED_GEAR;

/** How a line of `eventAlerts` is to be read: a danger, or something worth going for. */
export const EVENT_TONE = Object.freeze({ FLARE: 'flare', SUPPLY: 'supply', PROTECTION: 'protection', METEORS: 'meteors', RAID: 'raid' });

/**
 * The system's events as lines for a HUD's warnings, in the words of `t`: `[{ text, tone }]`.
 * A flare is everybody's, from its alarm until it has passed. A supply pod is everybody's
 * while it is on its way (which planet); once it has dropped only a pilot at that planet
 * (`planetId`: where the player flies, or the pilot they watch) is told it is there - the
 * others find it on the map. A meteor shower is everybody's from its alarm until its last rock
 * is through - a pilot at its planet is told to get out of its way, the others where it is,
 * before they jump there. Conquest's protection of the side that is behind (`protection`
 * of the match's `conquest`) is everybody's too, as long as it lasts: for the side it helps
 * something to use, for the others something to know.
 */
export function eventAlerts(t, match, planetId) {
    const { flare, drop, meteors } = match.events ?? {};
    const lines = [];
    if (flare) {
        lines.push({ tone: EVENT_TONE.FLARE, text: flare.in > 0 ? t('mp.flare.alert.coming', { seconds: flare.in }) : t('mp.flare.alert.on', { seconds: flare.left }) });
    }
    if (drop && drop.in > 0) lines.push({ tone: EVENT_TONE.SUPPLY, text: t('mp.drop.alert.coming', { planet: t(`mp.planet.${drop.planet}`), seconds: drop.in }) });
    else if (drop && drop.planet === planetId) lines.push({ tone: EVENT_TONE.SUPPLY, text: t('mp.drop.alert.here', { seconds: drop.left }) });
    if (meteors) {
        const here = meteors.planet === planetId ? 'here' : 'there';
        const params = { planet: t(`mp.planet.${meteors.planet}`), seconds: meteors.in > 0 ? meteors.in : meteors.left };
        lines.push({ tone: EVENT_TONE.METEORS, text: t(`mp.meteors.alert.${meteors.in > 0 ? 'coming' : 'on'}.${here}`, params) });
    }
    // (Last: where there is not room for every line, this is the one a pilot can also read off the count - the side marked there.)
    const protection = match.conquest?.protection;
    if (protection) lines.push({ tone: EVENT_TONE.PROTECTION, text: protectionText(t, protection, match.you?.faction) });
    return lines;
}

/**
 * A pirate battleship at a planet (`raid` of the planet) in a line, in the words of `t`, for a
 * pilot of side `faction`: on its way to the dock, clamped on, or - at a station the pirates
 * hold themselves - standing guard. The pirates read it as theirs, everybody else as a thing to
 * stop. `where`: 'here' for the planet the pilot flies at, 'there' (with the planet's name) for
 * another. Null for a battleship that has done what it came for: there is nothing left to say.
 */
export function raidText(t, raid, faction, planetId, where = 'here') {
    if (raid.stage === RAID_STAGE.DONE) return null;
    const whose = isPirate(faction) ? 'yours' : 'theirs';
    const stage = raid.stage === RAID_STAGE.RUN ? 'coming' : raid.stage;
    return t(`mp.raid.alert.${stage}.${whose}.${where}`, { planet: t(`mp.planet.${planetId}`), seconds: raid.stage === RAID_STAGE.DOCKING ? raid.dock : raid.in });
}

/**
 * The pirates' raids as lines for a HUD's warnings, in the words of `t`: `[{ key, text, tone, urgent }]`.
 * The battleship at the planet the pilot flies at (`planetId`; or the pilot they watch), a
 * pirate's own side's wherever they are, and those at stations the pilot's side holds elsewhere (`urgent`: it is their station that is
 * about to be plundered - shown like a station being taken). Then what a battleship's wreck
 * has left here, for a pilot who may take it (not a pirate).
 */
export function raidAlerts(t, match, planetId) {
    const you = match?.you;
    if (!you) return [];
    const lines = [];
    for (const planet of match.planets) {
        const here = planet.id === planetId;
        // (A pirate is told of every battleship of their side's, wherever it is: it is theirs to see to the dock.)
        const ours = Boolean(planet.raid) && planet.raid.faction === you.faction;
        if (planet.raid && (here || ours || (planet.owner === you.faction && !you.out))) {
            const text = raidText(t, planet.raid, you.faction, planet.id, here ? 'here' : 'there');
            const mine = planet.owner === you.faction && !isPirate(you.faction);
            if (text) lines.push({ key: `raid-${planet.id}`, text, tone: EVENT_TONE.RAID, urgent: mine });
        }
        if (here && planet.loot && !isPirate(you.faction)) {
            lines.push({ key: `loot-${planet.id}`, text: t('mp.loot.alert', { item: t(`mp.equipment.${planet.loot.item}.name`), seconds: planet.loot.left }), tone: EVENT_TONE.SUPPLY, urgent: false });
        }
    }
    return lines;
}

/** A pirate battleship as its planet's card on the map says it (`raid` of the planet), in the words of `t`; null once it has done what it came for. */
export function raidMapText(t, raid) {
    if (raid.stage === RAID_STAGE.DONE) return null;
    const stage = raid.stage === RAID_STAGE.RUN ? 'coming' : raid.stage;
    return t(`mp.raid.map.${stage}`, { seconds: raid.stage === RAID_STAGE.DOCKING ? raid.dock : raid.in });
}

/**
 * A meteor shower as its planet's card on the map says it (`meteors` of the match's `events`), in
 * the words of `t`: on its way, or there and for how long.
 */
export function meteorMapText(t, meteors) {
    return meteors.in > 0 ? t('mp.meteors.map.coming', { seconds: meteors.in }) : t('mp.meteors.map.on', { seconds: meteors.left });
}

/**
 * Conquest's protection (`conquest.protection`) in a line, in the words of `t`, for a pilot of
 * side `faction`: that their own side is paid double for taking a station, or which side is -
 * and for how many seconds more.
 */
export function protectionText(t, protection, faction) {
    if (protection.faction === faction) return t('mp.protection.alert.yours', { seconds: protection.left });
    return t('mp.protection.alert.other', { faction: t(`mp.faction.${protection.faction}`), seconds: protection.left });
}

/**
 * The stations the player's side holds that another side's ship is docked at, taking them, as
 * lines for a HUD's warnings in the words of `t`: `[{ planet, text }]`, innermost planet first.
 * The same warning as a ship's own lost shield, for as long as it lasts: it goes once the ship
 * has let go, been shot off the dock or taken the station. With the seconds until it has, where
 * the host says them (`takenIn`). Nothing once the player's side is out: it holds nothing.
 */
export function stationAlarms(t, match) {
    const you = match?.you;
    if (!you || you.out) return [];
    return match.planets
        .filter((planet) => planet.owner === you.faction && planet.docking && planet.docking !== you.faction)
        .map((planet) => {
            const params = { planet: t(`mp.planet.${planet.id}`), faction: t(`mp.faction.${planet.docking}`), seconds: planet.takenIn };
            return { planet: planet.id, text: t(planet.takenIn == null ? 'mp.alert.stationTaking' : 'mp.alert.stationTakingIn', params) };
        });
}

/**
 * A supply pod as a planet's card on the map says it (`drop` of the match's `events`), in the words
 * of `t`: on its way, or there and for how long - with the short name of what is in it: a card is narrow.
 */
export function dropMapText(t, drop) {
    const item = t(`mp.equipment.${drop.item}.short`);
    return drop.in > 0 ? t('mp.drop.map.coming', { item, seconds: drop.in }) : t('mp.drop.map.here', { item, seconds: drop.left });
}

/**
 * A dock that is taken (`busy`: whose ship is clamped on), in the words of `t`, for a pilot of
 * side `faction` who wanted it: a comrade's ship is to be covered, another side's to be shot
 * off. A station's dock holds one ship at a time.
 */
export function dockBusyText(t, busy, faction) {
    return t(busy.faction === faction ? 'mp.dock.busyAlly' : 'mp.dock.busyEnemy', { name: busy.name, faction: t(`mp.faction.${busy.faction}`) });
}

/**
 * The refits on a ship (`{ rating: levels }`) as one short line in the words of `t` ("Speed +2 ·
 * Shields +1"; a rating and its level never split over two lines), or '' when it has none.
 */
export function upgradesText(t, upgrades) {
    return RATING_ORDER.filter((rating) => upgrades[rating] > 0).map((rating) => `${t(`ui.rating.${rating}`)}\u00a0+${upgrades[rating]}`).join(' · ');
}

/**
 * The pilot the player watches fly while they are down, with their name, ship, side and score
 * from the roster: what the HUD shows in place of the player's own ship. Null while the player
 * flies or watches nobody - or before the host has said anything about the one they watch.
 */
export function watchedPilot(state) {
    const watched = state?.you?.watched;
    if (!watched || state.you.alive) return null;
    const player = state.players.find((entry) => entry.id === watched.id);
    if (!player) return null;
    const { name, classId, faction, bot, score, kills } = player;
    return { ...watched, name, classId, faction, bot, score, kills };
}

/** True when ships of more than one side are at a planet (`forces` of a planet in the match state). */
export function isBattle(forces) {
    return Boolean(forces) && Object.values(forces).filter((ships) => ships > 0).length > 1;
}

/** The winning side's players, best score first: the order of the result screen. */
export function rankWinners(state) {
    return state.players.filter((player) => player.faction === state.winner)
        .sort((a, b) => b.score - a.score || b.kills - a.kills || a.name.localeCompare(b.name));
}

/** Everybody, grouped for the scoreboard: winners first, then by score. */
export function rankPlayers(state) {
    const won = (player) => (state.winner && player.faction === state.winner ? 1 : 0);
    return [...state.players].sort((a, b) => won(b) - won(a) || b.score - a.score || b.kills - a.kills || a.name.localeCompare(b.name));
}

/** Seconds as a clock reads them: "12:05". */
export function clockText(seconds) {
    const whole = Math.max(0, Math.ceil(seconds));
    return `${Math.floor(whole / 60)}:${String(whole % 60).padStart(2, '0')}`;
}

/**
 * How a conquest match stands, side by side in the order sides are always shown:
 * `[{ faction, ore, planets, rate, leading }]` - the ore a side has mined (the score), the
 * stations it holds and so the ore it mines every CONQUEST.ore.seconds (`rate`); `leading` for
 * the side that would win if the clock ran out now (none while that would be nobody).
 */
export function conquestStandings(match) {
    const { tally, ore } = match.conquest;
    let lead = null;
    let tied = false;
    for (const faction of PLAYER_FACTIONS) {
        const order = lead ? ore[faction] - ore[lead] || tally[faction] - tally[lead] : 1;
        if (order > 0) {
            lead = faction;
            tied = false;
        } else if (order === 0) {
            tied = true;
        }
    }
    return PLAYER_FACTIONS.map((faction) => ({
        faction, ore: ore[faction], planets: tally[faction], rate: tally[faction] * CONQUEST.ore.amount, leading: !tied && faction === lead,
    }));
}

/**
 * How a match ended, in words, for the screen that says so (the page's and the headset's):
 * `{ titleKey, title, text, tone }` - `tone`: 'victory', 'failure' or (nobody won a conquest
 * match) 'draw'. A conquest match also says with how much ore, or that the sides were level
 * and the stations held at the end decided it.
 */
export function matchOutcome(t, match) {
    const say = (titleKey, text, tone) => ({ titleKey, title: t(titleKey), text, tone });
    if (match.phase === MATCH_PHASE.DISCONNECTED) return say('mp.result.disconnected', t('mp.result.disconnectedText'), 'failure');
    const won = Boolean(match.winner) && match.you?.faction === match.winner;
    const headline = won ? 'mp.result.victory' : 'mp.result.defeat';
    const tone = won ? 'victory' : 'failure';
    if (isConquest(match)) {
        if (!match.winner) return say('mp.conquest.result.draw', t('mp.conquest.result.noWinner'), 'draw');
        const { ore, tally } = match.conquest;
        const count = ore[match.winner];
        const level = PLAYER_FACTIONS.some((faction) => faction !== match.winner && ore[faction] === count);
        const params = { faction: t(`mp.faction.${match.winner}`), count, stations: tally[match.winner] };
        return say(headline, t(level ? 'mp.conquest.result.winnerHeld' : 'mp.conquest.result.winner', params), tone);
    }
    if (!match.winner) return say('mp.result.draw', t('mp.result.noWinner'), 'failure');
    return say(headline, t('mp.result.winner', { faction: t(`mp.faction.${match.winner}`) }), tone);
}

/** A conquest match's score in one line - the ore each side has mined: "Federation 212 · Umbra 180 · Pirates 36". */
export function conquestScoreText(t, match) {
    return conquestStandings(match).map(({ faction, ore }) => `${t(`mp.faction.${faction}`)} ${ore}`).join(' · ');
}

/** What a side is mining right now, as a HUD says it beside its ore: "+2" (every CONQUEST.ore.seconds), or '' for a side that holds no station. */
export function oreRateText(rate) {
    return rate > 0 ? `+${rate}` : '';
}

/**
 * The words of the story before a match, by mode (i18n keys): its `title`, the `brief` and
 * `goal` on the board a player who skipped it waits at, the caption for each `line` of it, and
 * `goalFrom`: the first line that says what to do (from it on the words stand out).
 */
export function introWords(match) {
    if (isConquest(match)) {
        return {
            title: 'mp.conquest.intro.title', brief: 'mp.conquest.intro.brief', goal: 'mp.conquest.intro.goal',
            line: (index) => `mp.conquest.intro.line${index + 1}`, goalFrom: CONQUEST.intro.goalFrom,
        };
    }
    return { title: 'mp.intro.title', brief: 'mp.intro.line3', goal: 'mp.intro.goal', line: (index) => `mp.intro.line${index + 1}`, goalFrom: BATTLE_ROYALE.intro.goalFrom };
}

/**
 * What there is to say of a planet in a word or two: how the collapse stands at it - or, in a
 * conquest match, where no planet ever falls in, whose its station is.
 */
export function planetStateText(t, match, planet) {
    if (!isConquest(match)) return t(`mp.hud.status.${planet.status}`);
    return planet.owner ? t('mp.conquest.hud.heldBy', { faction: t(`mp.faction.${planet.owner}`) }) : t('mp.conquest.hud.neutral');
}

/**
 * Conquest: how the comeback stands of a pilot whose side holds no station (`you.respawn` with
 * its `reentry`), in a line: they jump back in at the planet their side entered the system at.
 */
export function reentryText(t, respawn) {
    const planet = t(`mp.planet.${respawn.reentry}`);
    return respawn.wait > 0 ? t('mp.conquest.respawn.reentry', { seconds: respawn.wait, planet }) : t('mp.conquest.respawn.reentering', { planet });
}
