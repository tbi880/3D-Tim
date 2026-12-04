/**
 * What the battle royale's rules (BattleRoyaleMode, on the host) and its presenter
 * (BattleRoyalePresenter, on every device) say to each other, beyond the match state.
 */

/** Requests a player's device may make (`client.request(name, data)`). */
export const BR_REQUEST = Object.freeze({
    /** { to: planetId } */
    JUMP: 'jump',
    /** { added: { rating: levels } } - spend refit points */
    REFIT: 'refit',
    /**
     * {} - call reinforcements. A pirate's are a raiding party - fighters, and a battleship that goes for the station (raids.js) -
     * and the call is the whole side's: asking for it puts it to the vote of every pirate pilot (or, while a vote is on, says yes to it)
     */
    SUMMON: 'summon',
    /** { agree: boolean } - a pirate's answer to the vote on a call for reinforcements that another pirate has put */
    SUMMON_VOTE: 'summonVote',
    /** { at: planetId } - come back, after being shot down, at the station of a planet the player's side holds */
    RESPAWN: 'respawn',
    /** { id: playerId | null } - shot down: watch that pilot fly (a comrade; anybody, once one's side is out), or stop */
    WATCH: 'watch',
    /** {} - clamp on to the station's dock (the ship must be at its mouth), and let go again */
    DOCK: 'dock',
    UNDOCK: 'undock',
    /** { item: EQUIPMENT } - spend a choice of equipment */
    PICK: 'pick',
    /** { to: planetId } - launch a beacon at a neighbouring planet */
    BEACON: 'beacon',
    /** {} - before the ships enter the system: this player would rather not watch the story (it ends early once every player has asked) */
    SKIP_INTRO: 'skipIntro',
});

/** Things the rules announce (WORLD_EVENT.MODE entries). */
export const BR_EVENT = Object.freeze({
    /** { to, seconds } - the player's jump drive is spooling up */
    JUMP_SPOOL: 'jumpSpool',
    /** { reason: JUMP_REFUSAL } */
    JUMP_REFUSED: 'jumpRefused',
    /** { to } - the player has arrived */
    JUMPED: 'jumped',
    /** { planet, status } - a planet started falling in, or was swallowed */
    COLLAPSE: 'collapse',
    /** { planet, faction } - a side took the planet the player is at */
    CAPTURED: 'captured',
    /**
     * { points, summons, share, plundered } - `share`: how many times the usual pay this was (2 while the player's side is protected in conquest,
     * else 1); `plundered`: nothing was paid at all - a pirate battleship had emptied the station's stores before it was taken
     */
    REWARD: 'reward',
    /** { planet } - the player's side took a planet and brought them back there */
    REVIVED: 'revived',
    /** { planet } - the player came back at a station of their side's */
    RESPAWNED: 'respawned',
    /** { reason: RESPAWN_REFUSAL } */
    RESPAWN_REFUSED: 'respawnRefused',
    /** { faction } - every pilot of a side was down at once: the side is out, its stations nobody's */
    SIDE_OUT: 'sideOut',
    /** { faction } - the player has been firing on their own side */
    WARNING: 'warning',
    /** { former } - the player is a pirate now */
    BRANDED: 'branded',
    /** { seconds } - the player's ship has clamped on to the station */
    DOCKED: 'docked',
    /** { reason: DOCK_END } - and has let go, or was made to */
    UNDOCKED: 'undocked',
    /** { reason: DOCK_REFUSAL } */
    DOCK_REFUSED: 'dockRefused',
    /** { planet, faction } - somebody is docked at a station the player's side holds */
    STATION_ALARM: 'stationAlarm',
    /** { planet, faction } - a station the player's side held has been taken */
    STATION_LOST: 'stationLost',
    /** { picks } - the player may choose equipment */
    PICKS: 'picks',
    /**
     * { pieces, cooldown, seconds, heldSeconds } - the player was dealt into the pirates, told as the ships enter the system: they have
     * `pieces` of everything the stores offer aboard, a drive that charges in `cooldown` seconds, and take a station nobody
     * holds in `seconds` and one another side holds in `heldSeconds` (BATTLE_ROYALE.pirates)
     */
    KIT: 'kit',
    /** { item } - a piece of the player's equipment has come on by itself */
    EQUIPMENT_USED: 'equipmentUsed',
    /** { item } - a piece that lasts only as long as the ship it is on (memory metal) went with the player's ship */
    EQUIPMENT_LOST: 'equipmentLost',
    /** { planet } - the player's beacon has reached a planet */
    BEACON_SET: 'beaconSet',
    // The system's events (events.js), told to every pilot wherever they are:
    /** { seconds } - a solar flare will be here in so many seconds */
    FLARE_WARNING: 'flareWarning',
    /** { seconds } - it is here, for so many seconds */
    FLARE_START: 'flareStart',
    /** {} - and has passed */
    FLARE_END: 'flareEnd',
    /** { planet, item, seconds } - a supply pod with that piece of equipment in it will drop at a planet in so many seconds */
    DROP_WARNING: 'dropWarning',
    /** { planet, item, seconds } - it has dropped, and waits so many seconds */
    DROP_LANDED: 'dropLanded',
    /** { planet, item, faction, name, you, picked } - a pilot has it (`you`: the receiving player; `picked`: they could carry no more of that piece, and choose one instead) */
    DROP_TAKEN: 'dropTaken',
    /** { planet, reason: DROP_END } - nobody took it */
    DROP_LOST: 'dropLost',
    /** { planet, seconds } - a meteor shower will cross the sky by that planet's station in so many seconds */
    METEOR_WARNING: 'meteorWarning',
    /** { planet, seconds } - its first rocks are there; the last will be through in so many seconds */
    METEOR_START: 'meteorStart',
    /** { planet } - and it has passed */
    METEOR_END: 'meteorEnd',
    // The pirates' raids (raids.js; config/battleRoyale.js `raid`) and their spoils (config/weapons.js SPOIL):
    /** { added, summons, fighters } - the clock has given the pirates `added` more calls for reinforcements (the side has `summons` now, shared by its pilots; a call brings `fighters` fighters and a battleship) */
    SUMMONS: 'summons',
    /** { reason: SUMMON_REFUSAL } - the player's call was not answered (and is not spent) */
    SUMMON_REFUSED: 'summonRefused',
    /** { name, planet, seconds, you } - a pirate (`name`) has put a call for reinforcements at a planet to the vote: every pirate pilot has so many seconds to agree (`you`: the receiving player put it, and has agreed by that) */
    RAID_VOTE: 'raidVote',
    /** { result: RAID_VOTE_RESULT, name } - the vote is over; `name`: who said no, where somebody did */
    RAID_VOTE_ENDED: 'raidVoteEnded',
    /** { planet, faction, name, seconds, owner, you } - a battleship has dropped out of warp at a planet and will be at its station's dock in so many seconds: told to everybody there, and to the side that holds the station (`owner`, or null) wherever its pilots are. `name`: who called it; `you`: the receiving player did */
    RAID: 'raid',
    /** { planet, faction, seconds, owner } - it has clamped on to the station: plundered in so many seconds */
    RAID_DOCKING: 'raidDocking',
    /** { planet, faction, owner } - it has taken the station for its side and plundered it (told to those there and to the side that held it; the pirates hear `plunder`) */
    RAIDED: 'raided',
    /** { planet, points, pieces, spoils: [SPOIL], called } - the receiving player, a pirate, has their share of a plundered station: refit points, so many of every piece of equipment, and the spoils. `called`: it was their battleship */
    PLUNDER: 'plunder',
    /** { planet, faction, by, name, loot } - a raid's battleship was destroyed, by a ship of side `by` (null: by nobody) flown by `name` (null: not a pilot's); `loot`: its wreck will give up one of the spoils */
    RAID_LOST: 'raidLost',
    /** { planet, item, seconds } - one of the spoils (`item`: SPOIL) lies in the wreck of a battleship at the planet the player is at, for so many seconds */
    LOOT: 'loot',
    /** { planet, item, faction, name, you } - a pilot has it (`you`: the receiving player, and it is fitted to their ship) */
    LOOT_TAKEN: 'lootTaken',
    /** { planet } - nobody took it */
    LOOT_GONE: 'lootGone',
    /** { spoils: [SPOIL] } - the spoils on the player's ship went with it */
    SPOILS_LOST: 'spoilsLost',
    // Conquest only (modes/conquest/ConquestMode.js):
    /** { planet, faction, former } - a side took a planet somewhere else in the system (those at the planet hear `captured`, the side that lost it `stationLost`) */
    PLANET_TAKEN: 'planetTaken',
    /** { seconds } - so much of the match is left */
    TIME_LEFT: 'timeLeft',
    /** { planet } - shot down with no station to come back to: the player has jumped back into the system at that planet */
    REENTERED: 'reentered',
    /** { faction, seconds } - the side that is behind is protected for so many seconds: taking a station pays its pilots double (modes/conquest/protection.js) */
    PROTECTION_START: 'protectionStart',
    /** { faction } - and no longer is */
    PROTECTION_END: 'protectionEnd',
});

/** Why a supply pod is gone with nobody having taken it. */
export const DROP_END = Object.freeze({
    /** Its time ran out. */
    EXPIRED: 'expired',
    /** The planet it was at was swallowed, and the pod with it. */
    SWALLOWED: 'swallowed',
});

/** Why a pirate's call for reinforcements is not answered. */
export const SUMMON_REFUSAL = Object.freeze({
    /** There is no station left here for the battleship to go for. */
    NO_STATION: 'noStation',
    /** The planet is falling in, or will be before the battleship could reach the dock. */
    FALLING: 'falling',
    /** A battleship of the pirates' is here already: one at a planet at a time. */
    BUSY: 'busy',
    /** The pirates hold this planet's station themselves: there is nothing here for a battleship to take. */
    OWN: 'own',
    /** The side has no call left to spend. */
    NONE: 'none',
    /** A vote on a call was lost a moment ago: the next can be put when the others have had a breath. */
    VOTED: 'voted',
});

/** How a vote of the pirates on a call for reinforcements ended. */
export const RAID_VOTE_RESULT = Object.freeze({
    /** Every pirate pilot agreed: the call is made. */
    PASSED: 'passed',
    /** One of them said no. */
    REFUSED: 'refused',
    /** Not all of them had agreed when the time was up. */
    TIMEOUT: 'timeout',
    /** The call could no longer be made where it was asked for: its caller shot down or gone, the planet falling in... */
    VOID: 'void',
});

export const JUMP_REFUSAL = Object.freeze({
    NO_SHIP: 'noShip',
    SPOOLING: 'spooling',
    NOT_ADJACENT: 'notAdjacent',
    CHARGING: 'charging',
    TRAPPED: 'trapped',
});

export const DOCK_REFUSAL = Object.freeze({
    NO_SHIP: 'noShip',
    /** Not at the mouth of the dock. */
    TOO_FAR: 'tooFar',
    /** The player's own side holds the station already. */
    HELD: 'held',
    /** The jump drive is spooling up. */
    JUMPING: 'jumping',
    /** The planet has been swallowed, and its station with it. */
    SWALLOWED: 'swallowed',
    /** Another ship is clamped on already: a station's dock holds one ship at a time. */
    OCCUPIED: 'occupied',
});

/** Why a docking ended before the station was taken. */
export const DOCK_END = Object.freeze({
    /** The pilot let go. */
    RELEASED: 'released',
    /** The planet was swallowed, and its station with it. */
    SWALLOWED: 'swallowed',
});

/** Why a pilot cannot come back where they asked to. */
export const RESPAWN_REFUSAL = Object.freeze({
    /** Their ship is still flying (or they are out of the match). */
    FLYING: 'flying',
    /** Their wait is not over yet. */
    WAITING: 'waiting',
    /** Their side does not hold that planet's station (any more). */
    NOT_HELD: 'notHeld',
    /** Another side is docked at it, taking it: nobody comes back there until that is settled. */
    CONTESTED: 'contested',
    /** Its planet will be swallowed before a new ship's jump drive could get it away. */
    FALLING: 'falling',
    /** The player's side is out of the match: nobody of it comes back any more. */
    OUT: 'out',
});
