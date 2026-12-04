import { DIFFICULTY, FACTION, METEORS } from './gameConfig.js';
import { SPOILS } from './weapons.js';

/**
 * Tuning for the battle royale (multiplayer): three sides fight their way outwards through
 * a star system whose sun is collapsing into a black hole, towards the stargate at its edge.
 * The rules that play these tables are in modes/battleRoyale/.
 *
 * Times are seconds, distances metres.
 */

/**
 * The star system, innermost orbit first. A jump only reaches the next orbit in or out.
 * Each planet is fought over in one of the story's sectors (config/sectors.js supplies its
 * sky and start point); the last one holds the stargate.
 */
export const STAR_SYSTEM = Object.freeze({
    id: 'helion',
    planets: Object.freeze([
        { id: 'ember', sectorId: 'cinder' },
        { id: 'rust', sectorId: 'forge' },
        { id: 'haven', sectorId: 'home' },
        { id: 'veil', sectorId: 'veil' },
        { id: 'colossus', sectorId: 'graveyard' },
        { id: 'threshold', sectorId: 'lantern', gate: true },
    ]),
});

/**
 * The sides players are dealt into. The pirates are a side like the other two - they start
 * together, share what they know and win together - with no computer-flown ships, and with
 * nothing to stop one pirate shooting another (core/systems/damage.js `mayAttack`).
 */
export const PLAYER_FACTIONS = Object.freeze([FACTION.DAWN, FACTION.UMBRA, FACTION.PIRATE]);
/** The colour each side's light has in the world: the stargate's field when the side holds it, the ring round a station it takes or holds. */
export const SIDE_COLORS = Object.freeze({ [FACTION.DAWN]: '#4fc3ff', [FACTION.UMBRA]: '#c45cff', [FACTION.PIRATE]: '#ffae42' });
/**
 * Seats in a full match, by side: ten players, four Federation, four Umbra, two pirates. A
 * match with fewer players is dealt in the same proportions (allegiance.js dealSides), and
 * the computer-flown players fill it up to this (`bots.fillTo`).
 */
export const SIDE_SEATS = Object.freeze({ [FACTION.DAWN]: 4, [FACTION.UMBRA]: 4, [FACTION.PIRATE]: 2 });
/**
 * How seldom a person is a pirate. Each match is rolled once (allegiance.js dealSides): this
 * often it is a pirates' match for people, and people take the pirates' seats before any
 * computer-flown player does; in every other match the computer-flown players take them, and
 * the people are all Federation or Umbra. So a room of one or two people is a pirate crew in
 * about one match of five, and in a bigger room it is two of them, in one match of five.
 * (Seats still count: with no computer-flown player to be a pirate, people are pirates only
 * once the other two sides are full.)
 */
export const PEOPLE_AS_PIRATES = Object.freeze({ faction: FACTION.PIRATE, chance: 1 / 5 });
/** Most players in a match (and in a room: the lobby server's LanRoomOptions.MaxPlayersLimit is the same). */
export const MAX_PLAYERS = Object.values(SIDE_SEATS).reduce((sum, seats) => sum + seats, 0);
/**
 * The single-player level every computer-flown ship of a match fights at (`difficulty`, below):
 * as tough, as quick on the trigger and as painful to a player as the story's Umbra are there.
 */
const NPC_LEVEL = DIFFICULTY.admiral;

/** The sides that garrison planets. */
export const NPC_FACTIONS = Object.freeze([FACTION.DAWN, FACTION.UMBRA]);

export const BATTLE_ROYALE = Object.freeze({
    /** Players can hurt their own side's computer-flown ships (and be branded pirates for it). */
    friendlyFire: true,

    /**
     * Before anybody flies: the story so far and what there is to do about it, told as the
     * ending is - a show in four acts that each device stages for itself
     * (modes/battleRoyale/introShow.js), with a line of words under it. For these seconds the
     * players are not in the system at all - nothing can touch them - and look on from outside.
     * The host counts the seconds, so when they are up every ship drops out of warp at the same
     * moment, whatever a device was showing; and they are up at once when every player has asked
     * to skip the story (the computer-flown ones are not asked).
     *
     * The first two acts are the story (the dying sun; the one way out and who is trapped with
     * it), the last two what a side has to do: take the stations on the way out, then take the
     * stargate's and hold it until the last countdown ends. `seconds` is the sum of the acts'.
     *
     * `lines` are the seconds at which each line of the story comes up ('mp.intro.line1'...);
     * from line `goalFrom` (0 the first) on they say what to do, and are written as such. The
     * sides and their pilots stand under the story from `sides` on. It ends in `warp` seconds
     * of the streaks of the jump that brings every ship into the system.
     */
    intro: Object.freeze({
        seconds: 20,
        lines: Object.freeze([0, 3, 5.5, 8.5, 11.7, 15, 17.4]),
        goalFrom: 3,
        sides: 5,
        warp: 1.3,
        /**
         * How a station being taken, and a station held, show in the acts that say what to do
         * (scene/CaptureMarksLayer.jsx): a ring round the station, `radius` metres across the
         * middle of it, that fills in the side's colour (SIDE_COLORS) while the station is being
         * taken and is whole once it is, with the word for it ('mp.intro.taken') under it.
         */
        mark: Object.freeze({ radius: 3700 }),
        /**
         * Act one, the dying sun (`sectorId`'s sky: the black hole stands in `hole`'s direction):
         * seen from `seat` (the sector's own axes), drifting towards the hole at `drift` metres a
         * second while ships of every side run from it, past the eye and away. One did not get away:
         * the `straggler` hangs far ahead, engines burning, falling in all the same, and is lost.
         */
        fall: Object.freeze({
            seconds: 5,
            sectorId: 'collapse',
            hole: Object.freeze([-0.25, 0.14, -1]),
            seat: Object.freeze([120, 40, 700]),
            drift: 22,
            /** The ships that run: [class, side], in the order they pass the eye. */
            cast: Object.freeze([
                ['dart', FACTION.DAWN], ['raider', FACTION.UMBRA], ['kestrel', FACTION.PIRATE], ['corvette', FACTION.UMBRA], ['dart', FACTION.DAWN],
                ['drone', FACTION.UMBRA], ['shrike', FACTION.PIRATE], ['dart', FACTION.DAWN], ['corvette', FACTION.UMBRA], ['raider', FACTION.UMBRA],
            ]),
            /**
             * How fast they come (m/s), how far from the line of sight they pass ([nearest, farthest], a
             * hull's own radius more for a big one), the shares of `seconds` at which the first and
             * the last pass the eye, and how far behind it they are let go of.
             */
            speed: 330,
            clear: Object.freeze([45, 230]),
            passes: Object.freeze([0.16, 1.04]),
            behind: 500,
            /**
             * The one that did not get away: where it starts ([sideways, above, ahead] of the seat, along
             * the line of sight), how hard it is dragged in (m/s2), the share of `seconds` at which it
             * is `lost` - destroyed like any ship shot down - and the seconds its hull then takes to
             * break up (burning, starting to tumble) before the blast: less than in a battle, so that
             * the blast is seen before the act goes dark.
             */
            straggler: Object.freeze({ classId: 'harrier', faction: FACTION.DAWN, from: Object.freeze([-360, 150, 800]), pull: 40, lost: 0.3, breakup: 2.6 }),
            /** Seconds the picture takes to come up, and to go dark before the next act. */
            cut: 0.7,
            dark: 0.5,
        }),
        /**
         * Act two, the way out: the stargate at the last planet, asleep, and the two fleets that
         * guard it facing each other across the road to it, with the pirates lying low beside
         * them. Places are in the gate's axes, [sideways, above, back down the approach] in metres.
         */
        gate: Object.freeze({
            seconds: 3.5,
            seat: Object.freeze([120, -200, 3900]),
            /** Metres per second the eye closes on the gate. */
            drift: 35,
            /** Each side's ships ([class, count] lists, biggest first) and where its fleet waits; `spread` is the box they are scattered in. */
            fleets: Object.freeze({
                [FACTION.DAWN]: Object.freeze({ ships: Object.freeze([['harrier', 1], ['dart', 4]]), at: Object.freeze([-520, -100, 2900]), spread: Object.freeze([260, 150, 400]) }),
                [FACTION.UMBRA]: Object.freeze({ ships: Object.freeze([['warden', 1], ['corvette', 2], ['raider', 3]]), at: Object.freeze([600, 60, 2700]), spread: Object.freeze([280, 160, 420]) }),
                [FACTION.PIRATE]: Object.freeze({ ships: Object.freeze([['kestrel', 1], ['shrike', 1]]), at: Object.freeze([-40, -330, 3300]), spread: Object.freeze([150, 30, 80]) }),
            }),
            /** How far each fleet's noses are turned from the gate towards the road between them (radians). */
            inward: 0.5,
            /** The gate stirs in its sleep as the story comes to it: the share of `seconds` at which it flickers, and how strongly. */
            stir: Object.freeze({ at: 0.28, charge: 0.4, seconds: 1.4 }),
            /** The black hole, a long way off still, back the way everybody will come (the gate's axes), and how much of the sky it has. */
            hole: Object.freeze([-0.18, 0.1, -1]),
            holeSize: 0.02,
            /** Seconds the picture takes to come up, and to go dark before the next act. */
            cut: 0.6,
            dark: 0.4,
        }),
        /**
         * Act three, the road out: the eye leaves the black hole and crosses the whole system,
         * from the innermost planet to the last, flying straight along `heading` (the axes of
         * `sectorId`, whose sky has the planets in a row beside that line) and looking along `look`
         * - half ahead, half at the planets - so each planet comes into the picture small, crosses
         * it and is left behind. The eye hurries between planets and slows right down by each:
         * `passes` are the seconds at which each planet is in the middle of the picture, and for
         * `linger` seconds round each the eye covers only `slow` of the planet's distance a second;
         * it starts at `start` kilometres a second. (Only the sky moves - World `skyTravel` - the eye stays where it is.)
         *
         * By each planet hangs its station, and round the station a ring fills in the colour of the
         * player's own side as the eye comes up to it (`taking` seconds), and is whole, with the
         * word for it, as the planet reaches the middle: taken (`mark`, above). Every one is worth taking.
         */
        road: Object.freeze({
            seconds: 6.5,
            sectorId: 'helion',
            heading: Object.freeze([0, 0, -1]),
            look: Object.freeze([0.669, -0.02, -0.743]),
            passes: Object.freeze([0.9, 1.9, 2.9, 3.9, 4.95, 6]),
            slow: 0.5,
            linger: 0.45,
            start: 5000,
            taking: 0.6,
            /**
             * A planet's station is drawn by the planet, though no station is that big: `offset` from the
             * planet's middle in the planet's own radii (the sector's axes), `shown` of the planet's
             * width across, its ring tipped `tilt` towards the eye. Most stations there are at once
             * (`hulls`: one whose planet is behind the eye becomes one further down the road).
             */
            station: Object.freeze({ offset: Object.freeze([-0.7, 1.45, 0.2]), shown: 0.4, tilt: 0.6 }),
            hulls: 3,
            /** The stargate, by the last planet (and drawn as big as its station): `offset` like the station's. */
            gate: Object.freeze({ offset: Object.freeze([-1.5, 0.35, -1.35]) }),
            /** The black hole the eye starts beside: where it is (kilometres, the sector's axes), and how much of the sky it has at the start. */
            hole: Object.freeze({ at: Object.freeze([30_000, 3_000, -30_000]), size: 0.13 }),
            /** Seconds the picture takes to come up, and to go dark before the next act. */
            cut: 0.4,
            dark: 0.35,
        }),
        /**
         * Act four, the last stand: how a match is won. Seen from beyond the stargate, looking back
         * through its ring at the last station - which the player's own side holds (its ring is
         * whole round it: `mark`, above) - and at the black hole in the sky behind. The other sides come up at the gate and are shot
         * down; then the countdown is out: the gate opens for the side that holds the station, and
         * its ships come through it, past the eye and away, as the hole takes the sky.
         * Places are in the gate's axes, [sideways, above, back down the approach] in metres
         * (`back` below zero is beyond the gate); times are shares of `seconds`.
         */
        stand: Object.freeze({
            seconds: 5,
            seat: Object.freeze([300, 150, -1900]),
            lookAt: Object.freeze([0, -900, 3000]),
            /** The holder's ring at the station: over its tower (`at`, the station's own axes), `radius` metres. */
            mark: Object.freeze({ at: Object.freeze([0, 2500, 2200]), radius: 950 }),
            /** Metres per second the eye backs away from the gate. */
            drift: 30,
            /** The ships of whichever side holds the station ([class, count], biggest first), in front of the gate; `spread` is the box they are scattered in. */
            guard: Object.freeze({
                at: Object.freeze([0, -320, 600]),
                spread: Object.freeze([600, 260, 250]),
                ships: Object.freeze({
                    [FACTION.DAWN]: Object.freeze([['harrier', 1], ['dart', 3]]),
                    [FACTION.UMBRA]: Object.freeze([['warden', 1], ['corvette', 1], ['raider', 2]]),
                    [FACTION.PIRATE]: Object.freeze([['bulwark', 1], ['kestrel', 2], ['shrike', 1]]),
                }),
            }),
            /**
             * The ships of each other side, coming up from the station at the gate: from `from` to
             * `to`, the first side on the left and the second on the right (`aside` metres off the
             * road), shot down one after another between the shares `falls`.
             */
            raid: Object.freeze({
                from: Object.freeze([0, -1900, 4300]),
                to: Object.freeze([0, -500, 1300]),
                aside: 1000,
                spread: Object.freeze([320, 220, 500]),
                ships: Object.freeze({
                    [FACTION.DAWN]: Object.freeze([['harrier', 1], ['dart', 2]]),
                    [FACTION.UMBRA]: Object.freeze([['warden', 1], ['corvette', 1]]),
                    [FACTION.PIRATE]: Object.freeze([['kestrel', 2], ['shrike', 1]]),
                }),
                falls: Object.freeze([0.22, 0.56]),
            }),
            /** The fire between them: when it starts, how thick a beam is (metres), and bursts a second. */
            fire: Object.freeze({ from: 0.07, width: 14, rate: 2.2 }),
            /** When the gate starts to open and is open; when the first and the last of the side's ships are past the eye. */
            opens: Object.freeze([0.56, 0.68]),
            leaves: Object.freeze([0.8, 0.97]),
            /** How hard they accelerate (1 = steady speed), how far from the eye they pass ([nearest, farthest], a hull's own radius more), and how far behind it they are let go of. */
            acceleration: 2.4,
            clear: Object.freeze([40, 150]),
            behind: 900,
            /** The black hole behind the station (the gate's axes), and how much of the sky it has as the act starts and ends. */
            hole: Object.freeze([0.1, 0.16, -1]),
            holeSize: Object.freeze([0.03, 0.34]),
            /** Seconds the picture takes to come up. */
            cut: 0.4,
        }),
    }),
    /**
     * After the match is decided: the ending, played at the stargate before the result screen
     * (modes/battleRoyale/gateCeremony.js). Whoever won flies through the gate; everybody
     * else watches it open for them, and close. Distances are metres from the gate, back
     * down its approach; `open`, `close` and `fade` are shares of `seconds`.
     */
    outro: Object.freeze({
        seconds: 8,
        /** Where the winners' run at the gate starts, and how hard it accelerates (1 = steady speed). */
        approach: 4400,
        acceleration: 2.1,
        /** Winners fly in a loose wedge: metres between ships sideways, and each one's head start in seconds. */
        spacing: 70,
        stagger: 0.45,
        /** Where everybody else sits and watches: back, to the side and below the gate's axis. */
        gallery: Object.freeze([1500, -420, 4600]),
        /** Metres per second the watchers drift towards the gate that is no longer theirs. */
        drift: 35,
        /** When the gate's field has opened; when, for the watchers, the winners are through and it starts to close, and has. */
        open: 0.22,
        close: Object.freeze([0.6, 0.86]),
        /** From when the watchers' view darkens, and how dark it gets. */
        fade: Object.freeze([0.68, 0.85]),
        /** Seconds the picture takes to come up on the gate. */
        cut: 0.5,

        /**
         * And then what the winners left behind (modes/battleRoyale/systemFall.js): the black
         * hole takes the system. Seen from beside the dead gate, looking back down the approach:
         * the fleets of every side that did not get through - computer-flown and players'
         * alike - are dragged in and destroyed one after another, the station breaks up, and the dark
         * fills the sky. The winners watch it from outside; everybody else from their own
         * cockpit, until their ship goes too. Only then does the result come up.
         */
        fall: Object.freeze({
            seconds: 8,
            /** Where it is seen from, in the gate's axes: [sideways, above, back down the approach] in metres. */
            seat: Object.freeze([1300, -250, 700]),
            /** Where the black hole comes from, in the gate's axes: back down the approach, a little to one side and high. */
            from: Object.freeze([-0.18, 0.1, -1]),
            /** Most computer-flown ships of each losing side shown, and most players' ships. */
            fleet: 7,
            pilots: 8,
            /** How deep in front of the view the ships are spread: nearest and farthest (metres). */
            depth: Object.freeze([300, 2400]),
            /** None of them waits closer than this to the gate's axis: that is the winners' road (metres). */
            road: 350,
            /** Shares of `seconds` between which they are lost - destroyed like any ship shot down: the farthest first, the nearest last. */
            losing: Object.freeze([0.15, 0.8]),
            /** Seconds a big one's hull then takes to break up before its blast (less than in a battle: it must be seen), and how hard everything is dragged in (m/s2). */
            breakup: 2.5,
            pull: 240,
            /** Shares of `seconds` at which the station starts to break up, and a watcher's own ship is destroyed. */
            station: 0.1,
            own: 0.9,
            /** Seconds the picture takes to come up, and to go black at the end. */
            cut: 0.5,
            dark: 0.8,
        }),
    }),

    jump: Object.freeze({
        /**
         * Seconds the drive needs after an ordinary jump (or entering the system) before it can
         * jump again - after coming back from being shot down, `respawn.jumpCooldown` instead.
         * An overdrive chip is not held by it, and its jump leaves it as it was.
         */
        cooldown: 60,
        /** Seconds from choosing a destination to leaving; the ship can still be shot down. */
        spool: 3,
        /** Ships that arrive together are scattered this far around the spot they drop out of warp at (metres). */
        scatter: 450,
        /**
         * Where a ship arriving at a planet drops out of warp (modes/battleRoyale/arrival.js):
         * never at one known spot - somebody would be waiting at it - but somewhere in a field
         * round the station, picked by the host's device as the ship arrives. The field, in
         * the station's own axes: `distance` metres from the station's middle ([nearest,
         * furthest]: outside its ring), up to `arc` radians either side of the far end of its
         * approach lane (so never behind its tower), `height` metres over the plane of its
         * ring ([lowest, highest]). Of `tries` spots the first is taken that has `clearance`
         * metres of open space round it (no hull, no rock), lies `edge` metres inside the
         * sector's soft edge, has no hostile hull within `standoff` metres - further than
         * a garrison on guard looks (`garrisons.guardRange`), than a mothership's alarm
         * (`carrier.alertRange`) and than any pilot's guns reach, with `scatter` to spare -
         * and has a clear way in: a straight run to the dock's doorstep (`doorstep` metres
         * down the approach lane from its mouth) that keeps `runClearance` metres from the
         * station and every other big hull, so a ship that comes out beside the ring comes
         * out above it, and one that flies straight on does not fly into it (rocks are for
         * the pilot to steer round, as everywhere - but where a field of them lies round the
         * station, of the first `picks` such spots the one whose run keeps furthest from them
         * is taken). The ship's nose is to the dock.
         * Where no spot is all that - a place full of enemies - the one furthest from them.
         * Ships of one side arriving within `together` seconds of each other (a side entering
         * the system, a squad, comrades jumping as one) come out at the same spot, `scatter`
         * apart, each with `shipClearance` metres to itself.
         */
        arrival: Object.freeze({
            distance: Object.freeze([3600, 5000]),
            arc: (2 * Math.PI) / 3,
            height: Object.freeze([0, 1500]),
            clearance: 250,
            shipClearance: 120,
            standoff: 3500,
            doorstep: 550,
            runClearance: 200,
            edge: 1500,
            picks: 3,
            tries: 32,
            together: 10,
        }),
    }),

    collapse: Object.freeze({
        /** Seconds from the start of the match to the first planet starting to fall in: [least, most]. */
        firstAfter: Object.freeze([180, 300]),
        /** Seconds from one planet being swallowed to the next one starting to fall in. */
        interval: Object.freeze([180, 300]),
        /** Seconds a planet takes to fall in: ships there bleed, but can still jump away. */
        collapsing: 30,
        /** Share of a ship's shield + hull lost per second while its planet is falling in. */
        collapsingDrain: 0.022,
        /**
         * Seconds an undamaged ship lasts at a planet that has been swallowed: the black hole takes
         * shield and hull at a steady rate that nothing softens - holding the planet's station
         * included (it goes down with the planet: nobody holds or docks at it any more) - and
         * nothing jumps out, but a pilot whose gravity shield is on (equipment.js) while it lasts.
         */
        swallowedSeconds: 20,
        /**
         * How a planet's fall looks, on the map and at the planet itself
         * (modes/battleRoyale/planetFall.js): every device works it out from the host's clock, so
         * all of them show the same moment, and one that comes late shows what is left of it.
         * While the planet is falling in nothing but the picture changes. Once it is swallowed
         * the station and every computer-flown ship there are dragged towards the black hole in
         * earnest - pilots' ships are not: they fly as before, and die as before - and the
         * station breaks up.
         */
        show: Object.freeze({
            /** How much of the sky the black hole has (0..1): as the planet starts to fall in, as it is swallowed, and `fills` seconds after that. */
            size: Object.freeze([0.02, 0.2, 1]),
            fills: 20,
            /** How hard the pull shows on hulls (0..1) the moment the planet is swallowed; it is at 1 `grip` seconds later. */
            strain: 0.55,
            grip: 4,
            /**
             * The planet breaks up (scene/effects/planetBreakup.js). Cracks open across it from
             * `cracks` of the way through falling in; at `breaks` of the way its crust starts to come
             * apart, piece from piece - it is `loose` of the way apart at the moment the planet is
             * swallowed, and wholly so `apart` seconds later.
             */
            crust: Object.freeze({ cracks: 0.2, breaks: 0.8, loose: 0.3, apart: 3 }),
            /**
             * Seconds the planet in the sky - by then its pieces - takes to go once it is swallowed,
             * drawn out along the stream to the hole, and seconds the flash of that moment lasts.
             */
            rip: 5.5,
            flash: 1.4,
            /**
             * The stream of air, cloud and dust the hole draws off the planet, across the sky to the
             * hole (scene/TidalPlume.jsx): its head is at the hole when the planet is `reaches` of
             * the way through falling in. Once the planet is swallowed the stream is fed for
             * `lingers` of `rip` more, and `drains` seconds after that the last of it is in the hole.
             */
            stream: Object.freeze({ reaches: 0.5, lingers: 0.55, drains: 5 }),
            /** Metres per second per second each kind of hull is dragged at once the planet is swallowed (pilots' ships: not at all). */
            drag: Object.freeze({ station: 16, capital: 30, other: 48 }),
            /** Seconds after the planet is swallowed at which its station breaks up. */
            stationBreaks: 9,
        }),
        /**
         * Seconds the last planet stands once every other one is gone. Taking the stargate's
         * station does not end the match: the side that holds it when this runs out goes
         * through (if nobody does, the side with the most ships at it). Only the death of
         * every other side ends it sooner.
         */
        finalStand: 300,
    }),

    /**
     * Every planet has a station, and whoever holds the station holds the planet. It is taken
     * by docking: fly into the mouth of its dock, clamp on, and stay clamped until the locks
     * give. A docked ship cannot fly or fire - but can let go at any moment.
     * Positions are in the station's own axes (the model of config/shipClasses.js
     * `lanternStation`: its dock opens towards -z, and ships fly into it along +z).
     */
    station: Object.freeze({
        classId: 'lanternStation',
        /**
         * Metres from the middle of the station back down its approach lane to the sector's start
         * point: the far end of the lane, and the middle of the field ships drop out of warp in (`jump.arrival`).
         */
        arrival: 3400,
        /** The mouth of the dock: a ship within `range` metres of it can clamp on. */
        mouth: Object.freeze([0, -120, 1643]),
        range: 320,
        /** Where a docked ship is held, nose to the door, and how fast it is drawn there (1/s). */
        berth: Object.freeze([0, -120, 1560]),
        pull: 2.5,
        /** Seconds docked to take a station nobody holds, and one another side holds. */
        seconds: 10,
        heldSeconds: 15,
        /** Rocks closer than this to the hull or the approach lane are cleared away (metres). */
        clearance: 160,
        /**
         * A ship is held nose to the door, so one the station lets go of - the station taken, or
         * the pilot letting go - faces the tower. Its own device then turns it about by itself,
         * nose out along the lane it came in by, flying it by its stick: no faster than that ship
         * turns (core/systems/autoHelm.js). The pilot takes the helm back by steering.
         *   quickness - how briskly the turn is slowed into its heading (1/s): the stick is hard
         *               over until the angle left is the ship's turn rate divided by this
         *   within, still - on its heading once the nose is within `within` radians of it and
         *               the hull turns slower than `still` radians a second
         *   nudge     - how far the mouse must move (as stick deflection, 0..1) to take the helm
         *               back: a hand resting on it does not
         *   patience  - the turn is given up after this many times what half a circle takes the
         *               ship, plus `grace` seconds (a helm that a black hole has does not answer)
         */
        noseOut: Object.freeze({ quickness: 1.8, within: 0.026, still: 0.06, nudge: 0.06, patience: 2, grace: 4 }),
    }),

    /**
     * The stargate itself: a ring ships can fly through (config/shipClasses.js `stargate`),
     * standing off the last planet's station - `offset` is in that station's axes: beyond it
     * and above, facing back down the approach lane, so it hangs over the station as ships
     * arrive. It is scenery while the match is fought (the station is what is taken), and the
     * way out once it is decided. `charge` is how strongly its field shows: asleep, when the
     * last stand begins, and when the last stand runs out.
     */
    gate: Object.freeze({
        classId: 'stargate',
        offset: Object.freeze([0, 2600, 6400]),
        /** Rocks closer than this to the ring are cleared away (metres). */
        clearance: 200,
        charge: Object.freeze({ asleep: 0.1, lastStand: 0.35, ready: 0.85 }),
    }),

    /**
     * Taking a planet pays every pilot of the side who is there, and brings every pilot of the
     * side who is down back to that planet at once: no choosing between the two.
     */
    capture: Object.freeze({
        /** Refit points for every player of the side who is at the planet when it is taken. */
        points: 3,
        piratePoints: 9,
        /** Calls for reinforcements earned with it (never by pirates: theirs come by the clock, `raid`). */
        summons: 1,
        /** Pieces of equipment each of them may choose (config `equipment`). */
        picks: 1,
        score: 400,
    }),

    /**
     * Coming back after being shot down: once the wait is over, a pilot chooses a station their
     * side holds, and a new ship (with their refits, score and equipment) comes out of its
     * departure hangar - as the Kestrel leaves Lantern in the story, but with no traffic control:
     * the throttle is open all the way and the helm is the pilot's from the first moment.
     * The wait is `wait` seconds the first time and `waitStep` more after every such comeback:
     * 10, 20, 30 ... Being brought back by a capture (above) does not lengthen it. A side whose
     * pilots are all down is still in the match while it holds a station to come back to.
     */
    respawn: Object.freeze({
        wait: 10,
        waitStep: 10,
        /** Seconds a pilot has to choose, once they can, before they are sent to the first station offered. */
        choose: 20,
        /**
         * Seconds a ship that has just come back (at a station of the pilot's choice, or brought
         * back by taking one) needs before its jump drive can go: shorter than `jump.cooldown`.
         */
        jumpCooldown: 15,
        /**
         * Where the new ship starts, in the station's own axes: in front of the departure
         * hangar's door (the upper of its two, at z 1653), nose out along the departure lane
         * (-z). Ships coming back together are spread up to `spread` metres across the door
         * ([sideways, up and down]); the door is 280 x 124 m.
         */
        exit: Object.freeze([0, 300, 1535]),
        spread: Object.freeze([100, 40]),
    }),

    /**
     * Equipment (the quartermaster's stores): single-use pieces a pilot carries. Everybody may
     * choose `startingPicks` before the match, and one more for every station their side takes
     * while they are there. The pieces themselves are in modes/battleRoyale/equipment.js.
     */
    equipment: Object.freeze({
        startingPicks: 1,
        /** Most of one piece a pilot can carry. */
        stack: 9,
        /** Seconds the gravity shield keeps the black hole off once it has come on. */
        gravityShieldSeconds: 30,
        /** Seconds the emergency shield holds the hull, and the share of the hull it holds it at. */
        emergencyShieldSeconds: 10,
        emergencyHull: 0.01,
        /** Orbits an overdrive chip lets one jump cross (an ordinary jump crosses 1). */
        overdriveReach: 2,
        /**
         * Memory metal: once the ship has gone `memoryMetalDelay` seconds without being hurt (by
         * anything: a shot on its shield, a rock, the black hole's pull), its hull mends by
         * `memoryMetalRepair` of its full strength every second until it is whole or hurt again
         * - from nothing to whole in 50 s, where a shield comes back in under ten. A flicker
         * round the hull every `memoryMetalFlicker` seconds shows it at work.
         */
        memoryMetalDelay: 10,
        memoryMetalRepair: 0.02,
        memoryMetalFlicker: 2.5,
        /** Seconds the nano coating hides a ship once it has come on, and the power mode (config/gameConfig.js POWER_MODES) that brings it on. */
        nanoCoatingSeconds: 10,
        nanoCoatingMode: 'defense',
    }),

    /**
     * What the pirates have for being few, with no fleet and nobody to call (modes/battleRoyale/allegiance.js
     * `jumpCooldownOf`, `dockTimesOf`; BattleRoyaleMode `issueKit`). The other sides fly by the tables above.
     *   kit           pieces of every kind the quartermaster offers in the match's mode that a
     *                 pilot dealt into the pirates has aboard from the first moment. In exchange
     *                 the choice everybody else makes before the match (`equipment.startingPicks`)
     *                 is not theirs: whatever they chose in the lobby counts for nothing. (A pilot
     *                 who turns pirate during a match was dealt no such thing.)
     *   jumpCooldown  in place of `jump.cooldown`, for whoever flies as a pirate at that moment
     *   station       in place of `station.seconds` and `station.heldSeconds`, likewise: a
     *                 pirate's ship takes a station in half the time, or less
     *   bots          how the computer flies a pirate's ship, where that differs from the rest
     */
    pirates: Object.freeze({
        kit: 1,
        jumpCooldown: 45,
        station: Object.freeze({ seconds: 5, heldSeconds: 10 }),
        /**
         * How a computer-flown pirate flies, in place of the same entries of `bots` (below): with
         * an emergency shield aboard it takes a station under a whole garrison's guns too - every
         * garrison is hostile to a pirate, none of them is ever cleared by two ships for long,
         * and a pirate's docking is over before the shield is. `callRaids`: it spends its calls for
         * reinforcements (`raid`, below) wherever there is a station to plunder, and stays with the
         * battleship until that is done.
         */
        bots: Object.freeze({ brazenDock: Object.freeze({ slack: 5, shield: 0.3, garrison: Infinity }), callRaids: true }),
    }),

    /**
     * Things that happen to the whole system while a match is fought (modes/battleRoyale/events.js):
     * rare - `count` of them in a whole match, and that is one. The host draws which kind (a
     * flare, a pod or a meteor shower, by chance) and when, warns every device of it, and plays it - the same
     * moment for everybody, whichever side they are on. Its warning sounds `at` seconds
     * ([least, most]) after the ships enter the system: somewhere in the middle of a match, never
     * while new pilots are still finding their feet - and a match that is over sooner has none.
     * Were `count` more than one, it would be `interval` seconds from the end of one event to
     * the warning of the next, the kinds in turns. The match's pace scales the times. A room
     * set to `events: 'none'` has none.
     */
    events: Object.freeze({
        count: 1,
        at: Object.freeze([180, 540]),
        interval: Object.freeze([240, 360]),
        /**
         * A solar flare: the dying sun throws off a storm that sweeps every planet at once.
         * `warning` seconds after the alarm it is there, and for `seconds` every shield in the
         * system - pilots', the fleets', friend and foe - recharges at `shieldRegen` of its rate,
         * and nothing sees further than `sensorRange` metres: no lock is taken or kept beyond it,
         * the fleets' gunners pick nothing beyond it (whoever is shooting at them they still
         * find), and a HUD shows no hostile contact beyond it.
         */
        flare: Object.freeze({ warning: 8, seconds: 15, shieldRegen: 0.25, sensorRange: 1500 }),
        /**
         * A supply pod: the quartermaster's last stores, thrown clear of the collapse. It is
         * announced `warning` seconds before it drops out of warp - which planet, and what is in
         * it - and waits there `seconds`; the first pilot within `range` metres of it has it: the
         * piece of equipment it holds (one of `cargo`, by chance; a pilot who can carry no more
         * of that piece chooses one instead) and `score` points. It drops at a planet that is
         * not falling in and will not start to for `safeFor` seconds after it lands - of those,
         * the one whose distance in jumps differs least between the sides still flying, so no
         * side is handed it - high over the far end of the station's approach lane (`at`, the
         * station's own axes, give or take `scatter`), as far from one garrison as from the other
         * and out of reach of both, at a spot with no rock within `clearance` metres if one is found.
         */
        drop: Object.freeze({
            warning: 25,
            seconds: 75,
            range: 150,
            score: 300,
            safeFor: 30,
            cargo: Object.freeze(['nanoCoating', 'memoryMetal', 'emergencyShield', 'gravityShield', 'overdrive']),
            at: Object.freeze([0, 2400, -3200]),
            scatter: Object.freeze([900, 500, 900]),
            clearance: 140,
            /** How big the pod is drawn (metres across), and the light that stands over it so it is found from across the place (metres tall). */
            size: 46,
            beam: 1400,
        }),
        /**
         * A meteor shower: what is left of a moon the black hole pulled apart comes through one
         * planet's sky - hundreds of rocks of every size, all the same way, each on a straight
         * line (config/gameConfig.js METEORS: how many, how big, how fast, what one does to a
         * ship; core/systems/meteors.js). The alarm names the planet `warning` seconds before the
         * first rocks cross the station's approach - they are seen coming from the moment it
         * sounds - and `seconds` later the last is through. Any ship in the way is hit, whoever
         * flies it: a fighter on its shield and then its hull, a great hull on its shield only.
         * It comes to a planet that is not falling in and will not start to until `safeFor`
         * seconds after the last rock - one where a person is flying, if there is such a one -
         * and its stream crosses the lane to the station's dock: `at` is the middle of that
         * stretch in the station's own axes, give or take `scatter`.
         */
        meteors: Object.freeze({
            warning: METEORS.warning,
            seconds: Math.ceil(METEORS.seconds + METEORS.runOut / METEORS.speed[0]),
            safeFor: 20,
            at: Object.freeze([0, -120, -300]),
            scatter: Object.freeze([700, 300, 1000]),
            /** How far up the stream from that middle a HUD marks where the rocks come from (metres). */
            radiant: 5000,
        }),
    }),

    /**
     * Ships that answer a call for reinforcements, and where they drop out of warp: in front of
     * the caller, where its pilot sees them streak in (garrisons.js reinforcementSpots: `ahead`
     * metres along its nose, on an arc of `arc` radians above its line of sight `ring` metres out,
     * give or take `scatter`; a spot less than `clearance` metres from a hull or a rock is used
     * behind the caller instead). They stay with the fight they were called into for a while
     * (`strategy.summonCommit`), then go where their side needs them, jumping as a squad by a
     * pilot's rules (squads.js).
     */
    summon: Object.freeze({
        count: 3,
        ahead: 700,
        ring: 260,
        // Wide and low at the ends: a desktop's corner panels never cover the outer ones.
        arc: (5 * Math.PI) / 6,
        scatter: 50,
        clearance: 120,
        ships: Object.freeze({ [FACTION.DAWN]: 'dart', [FACTION.UMBRA]: 'raider' }),
    }),

    /**
     * The pirates' reinforcements (modes/battleRoyale/raids.js): they take no station's pay in
     * calls (`capture.summons`) - theirs come by the clock, and what answers is no flight of three
     * but a raiding party: a squadron of fighters and a battleship that goes for the station.
     *   marks      seconds after the ships enter the system (a room's pace scales them) at which
     *              the pirates are given one call - the side, not each pilot: its pilots share
     *              them. A call not used is kept.
     *   vote       a call is the whole side's to spend, so the pilot who asks for it puts it to
     *              the vote: every pirate pilot in the match has `seconds` to agree (the one who
     *              asked has; the computer-flown ones agree at once). All of them agree: the call
     *              is made where it was asked for. One says no, or the time runs out: it is not,
     *              the call is kept, and no pirate can put another for `cooldown` seconds.
     *   fighters   the squadron: `count` of `classId`, dropping out of warp in front of the caller
     *              as any side's reinforcements do (`layout`: `summon`'s, on a wider arc), and
     *              from then on a squad like any other (squads.js)
     *   flagship   the battleship (`classId`). It drops out of warp on the lane to the station's
     *              dock and flies straight down it - nobody steers it, nothing turns it aside -
     *              to stop `run` seconds later with its bow `standoff` metres short of the dock's
     *              mouth (so the dock itself stays free for a pilot's ship). There it clamps on
     *              by its boarding tubes, and `dock` seconds later the station is plundered. It
     *              takes the station for the pirates and plunders it, once. No call is answered at
     *              a planet whose station the pirates hold already. `clearance`: rocks this near
     *              its way are cleared. One battleship at a planet at a time. Once it has taken
     *              its station it stays at that planet for good, on guard by the dock.
     *   safeFor    a call is refused at a planet due to start falling in sooner than this (seconds):
     *              the battleship would not get there
     *   plunder    what a plundered station yields: to every pilot flying as a pirate, wherever
     *              they are - `points` refit points, `pieces` of every piece of equipment the
     *              stores offer, and all of the spoils (spoils.js) - and `score` to the caller
     *   loot       a battleship shot down before it has taken its station, by anybody but a
     *              pirate, leaves one of the spoils, by chance, in its wreck (one that has taken
     *              its station leaves nothing): there once the hull's end has played out (config/gameConfig.js
     *              EFFECTS `breakupSeconds`: after the great explosion), for `seconds`, and the first
     *              pilot to come within `range` metres of it has it - of any side, a pirate too. `beam`,
     *              `size`: how it is drawn (as a supply pod is, `events.drop`).
     */
    raid: Object.freeze({
        marks: Object.freeze([180, 420, 720]),
        vote: Object.freeze({ seconds: 20, cooldown: 15 }),
        fighters: Object.freeze({ classId: 'jackal', count: 9, layout: Object.freeze({ ahead: 780, ring: 300, arc: (7 * Math.PI) / 6, scatter: 150, clearance: 120 }) }),
        flagship: Object.freeze({ classId: 'marauder', run: 60, standoff: 230, dock: 5, clearance: 190 }),
        safeFor: 75,
        plunder: Object.freeze({ points: 9, pieces: 1, score: 600 }),
        loot: Object.freeze({ seconds: 90, range: 170, score: 300, size: 46, beam: 1400 }),
    }),

    /**
     * The spoils (modes/battleRoyale/spoils.js): three fittings no store sells. They come out of
     * a plundered station, or out of the wreck of the battleship that came to plunder it, and
     * are gone with the ship they are fitted to.
     *   hyperBeam        a pilot's beams do `beamDamage` times their damage
     *   erosionTorpedo   a pilot's ordinary torpedoes carry `torpedoDamage` times the warhead and
     *                    leave the hull they hit being eaten for `seconds`: each second it loses
     *                    a share of all it is (shield and hull together, shield first) - by the
     *                    power its pilot has set at that moment (`perSecond`; a small craft the
     *                    computer flies has no such switch: `other`; a great hull loses far less: `great`)
     *   overburner       a pilot's afterburner is `boostSpeed` times as fast
     * (The numbers are config/weapons.js SPOILS: the weapons and the flight model read them there.)
     */
    spoils: SPOILS,

    betrayal: Object.freeze({
        /** Damage to one's own side that brings a warning, and that makes a pilot a pirate. */
        warnDamage: 45,
        treasonDamage: 130,
        /** Damage forgiven per second without further offence. */
        forgivePerSecond: 3,
    }),

    score: Object.freeze({
        playerKill: 500,
        /** Points for destroying a computer-flown ship, by class; classes not listed score nothing. */
        ships: Object.freeze({
            drone: 100, raider: 150, lancer: 250, corvette: 600, warden: 1000, penumbra: 2500, eclipseCannon: 300, dart: 120, harrier: 900, jackal: 110, marauder: 2000,
        }),
    }),

    /**
     * What stands at a planet when the match starts: one side's garrison, or both (a battle).
     * `[classId, count]` lists; the stargate's planet always has both sides, in strength.
     */
    garrisons: Object.freeze({
        [FACTION.DAWN]: Object.freeze([['harrier', 1], ['dart', 3]]),
        [FACTION.UMBRA]: Object.freeze([['penumbra', 1], ['corvette', 2], ['raider', 4], ['drone', 2]]),
        gate: Object.freeze({
            [FACTION.DAWN]: Object.freeze([['harrier', 1], ['dart', 5]]),
            [FACTION.UMBRA]: Object.freeze([['penumbra', 1], ['warden', 1], ['corvette', 2], ['raider', 5], ['drone', 2]]),
        }),
        /**
         * Where each side holds station - inside the station's ring, either side of the lane to
         * its dock (the station's own axes) - and how spread out.
         */
        offsets: Object.freeze({ [FACTION.DAWN]: [-1100, 300, 400], [FACTION.UMBRA]: [1100, -200, 250] }),
        spacing: 200,
        /**
         * A garrison with nobody to fight stays on guard: it only goes for ships that come
         * this close (or that shoot at it). Arriving ships drop out of warp further away than
         * that (`jump.arrival.standoff`), so a pilot can look before they leap. Two garrisons at war hunt freely.
         */
        guardRange: 2800,
    }),

    /**
     * The Umbra's motherships: a 'penumbra' in a garrison list above (one at most per side and
     * planet) does not go in the ring with the rest - it is far too big - but holds station
     * outside it at `berth` (the station's own axes: off to the Umbra's side of the approach
     * lane, beyond the ring), facing the station, and never moves from there. Its two gun
     * batteries (`cannonClassId`) are bolted on; neither they nor its beam reach the dock, the
     * lane's far end, or a ship of another side as it arrives (`jump.arrival.standoff`). Its hangar (modes/battleRoyale/carriers.js) puts out a flight while an
     * enemy is within `alertRange` metres of its hull or `dockRange` of the station's dock: the
     * first `scramble` seconds after one comes, then one every `launchSeconds`, as long as fewer than
     * `wingMax` of its fighters fly - `flights` in all. A flight is `drones` drones, or (by a
     * chance of `lancerChance`, when an enemy ship of the line is there) `lancers` torpedo bombers.
     */
    carrier: Object.freeze({
        classId: 'penumbra',
        cannonClassId: 'eclipseCannon',
        berth: Object.freeze([5600, 500, -900]),
        /** Rocks closer than this to its hull are cleared away (metres). */
        clearance: 200,
        alertRange: 3000,
        dockRange: 2800,
        scramble: 6,
        launchSeconds: 30,
        flights: 5,
        wingMax: 4,
        drones: 3,
        lancers: 2,
        lancerChance: 0.35,
    }),

    /**
     * Computer-flown players ("bots"). When a match starts with fewer than `fillTo` players (every seat: MAX_PLAYERS) the
     * empty seats are taken by bots, unless the room's `bots` setting says "none". A bot is a
     * player in everything the rules know: it is dealt a side, flies one of the players' ships
     * with the players' own flight model and weapons, scores, docks, comes back and wins or loses
     * with its side. Only its decisions are a program's (modes/battleRoyale/bots.js), and they
     * run on the host's device.
     */
    bots: Object.freeze({
        fillTo: MAX_PLAYERS,
        defaultSetting: 'fill',
        /** Shown as "AI·Vega": everybody can tell who is not a person. */
        namePrefix: 'AI·',
        names: Object.freeze(['Vega', 'Orion', 'Lyra', 'Altair', 'Rigel', 'Deneb', 'Sirius', 'Castor', 'Polaris', 'Capella', 'Antares', 'Mira']),
        /** Seconds between a bot's decisions (what to do); it steers every frame. */
        thinkInterval: 0.4,
        /** A bot goes for hostiles within this many metres - or for whoever shot it last. */
        engageRange: 3200,
        /** Closer than this to its target it breaks away, for [least, most] seconds, and comes round again. */
        breakDistance: 240,
        breakSeconds: Object.freeze([1.4, 2.8]),
        /** Beams are fired in bursts: [seconds firing, seconds holding fire]. */
        burst: Object.freeze([2.4, 1.2]),
        /** Seconds between torpedoes: [least, most]. */
        torpedoPause: Object.freeze([2, 4]),
        /** A bot docks at a station only with no hostile ship this near it (metres)... */
        dockClearRange: 2400,
        /** ...and lets go if it is shot down to this share of its shield while docked. */
        undockShield: 0.35,
        /**
         * Whatever its orders (strategy, below), it jumps outwards this many seconds before its
         * planet starts to fall in, if the drive is charged - whoever holds the station there.
         * (Reinforcements do the same.)
         */
        fleeAhead: 45,
        /**
         * A supply pod (events, above) at the planet a bot is at: it starts for the pod's mark
         * `podAhead` seconds before the pod drops, and goes for it before anything but running
         * for its life - unless something hostile is in reach, when it leaves the fight only for
         * a pod within `podReach` metres. A bot with nothing to do where it is - its side's
         * station, nobody about - jumps to a pod one orbit away, `podJumpChance` of the time.
         */
        podAhead: 12,
        podReach: 1500,
        podJumpChance: 0.5,
        /** With its shield down to this share a bot runs - afterburner, away from whoever is nearest - until it is back to `recoverShield`. */
        retreatShield: 0.2,
        recoverShield: 0.6,
        /** A bot that is running with a nano coating aboard (equipment, above) hides under it once its shield is down to this share. */
        coatingShield: 0.5,
        /** Big ships are only attacked when no small one is within this many metres. */
        fighterFirstRange: 2000,
        /**
         * When a bot presses its ship's ability button (config/abilities.js), if it is charged:
         *   dashShield      the Swift's dash (and a cloak), when breaking away or running
         *                   with its shield down to this share
         *   repairHull      the Peregrine's repair wave, once its own hull - or that of a comrade
         *                   pilot within the wave's reach - is down to this share: what the first
         *                   wave gives back is then not wasted
         *   torpedoShield   the Kestrel's breach torpedo, at a locked target with at least this
         *                   share of its shield still up, within `torpedoRange` of the warhead's
         *                   reach and `torpedoOffAxis` radians off the nose
         *   detonateWithin  that warhead is set off by hand once it is this near its target (metres)
         *                   and no longer closing on it
         *   lanceRange      the Shrike's lance, at a target within this many metres and
         *                   `lanceOffAxis` radians off the nose
         */
        ability: Object.freeze({
            dashShield: 0.6,
            repairHull: 0.65,
            torpedoShield: 0.3,
            torpedoRange: 0.8,
            torpedoOffAxis: 0.35,
            detonateWithin: 320,
            lanceRange: 5000,
            lanceOffAxis: 0.4,
        }),
        /**
         * Seconds with nothing hostile in reach before a bot leaves a planet for work that is not
         * urgent (strategy, below). None: it goes as soon as its drive is charged, fight or no
         * fight - where it is wanted is its side's war council's to say, and a dogfight between
         * pilots can go on for minutes and settle nothing.
         */
        leaveQuiet: 0,
        /**
         * A bot counts the odds before it starts a fight. With less than `engageOdds` times the
         * enemy's strength at the planet on its own side (strategy `strength`, below: its
         * comrades, its side's garrison, itself) it does not go in: it waits out of reach -
         * `standoffRange` metres from the nearest hostile hull - until its comrades have come,
         * or its side's war council sends it somewhere better. It fights back all the same once
         * it is `pressed`: hit within the last `pressedSeconds`, or something hostile within
         * `standoffNear` metres - and a fight it is in already it sees through. A ship of another
         * side clamped on to a station is shot at whatever the odds: it cannot fire back. A
         * station nobody is near enough to watch (`dockClearRange`) is docked at under the
         * enemy's nose, odds or no odds. (0: it never waits. Conquest's bots do not: there a
         * ship lost is back in seconds, and one that waits holds nothing.)
         */
        engageOdds: 0.5,
        pressedSeconds: 4,
        standoffNear: 1800,
        standoffRange: 3400,
        /**
         * Which of several hostile ships a bot goes for: the nearest, as ever - but a ship one of
         * its comrades (a person's lock counts as much as another bot's) is already on counts as
         * `comrade` metres nearer for each of them, a pilot's ship as up to `weak` metres nearer
         * the less shield and hull it has left, and the one it is on already as `stick` metres
         * nearer, so it does not flit from one to the next. A side's ships at one planet end up
         * firing at the same mark, and at the one nearest its end.
         */
        focus: Object.freeze({ comrade: 700, weak: 900, stick: 300 }),
        /** Once clamped on to a station, a bot does not let go under fire (`undockShield`) with this many seconds or fewer to go. */
        finishDock: 4,
        /**
         * A bot that carries an emergency shield (equipment, above) takes a station under fire:
         * the shield holds its hull for longer than the docking takes, less `slack` seconds (what
         * its own shield and hull last before that), so it clamps on whoever is watching the
         * dock and does not let go. It starts its run with at least `shield` of its shield left
         * (or from the dock's mouth, if it is there already) - and only past pilots: with more
         * than `garrison` of a computer-flown garrison's strength still standing there it clears
         * that first, as ever (a station taken under a garrison's guns is no place to come back at).
         */
        brazenDock: Object.freeze({ slack: 5, shield: 0.3, garrison: 0.5 }),
        /**
         * Equipment: `gearChance` of the time a bot takes the first piece of `gear` it does not
         * carry yet (what holds its hull on a dock first, then the chip that gets it to the next
         * one, then what mends it); otherwise any piece, by chance.
         */
        gear: Object.freeze(['emergencyShield', 'overdrive', 'memoryMetal', 'nanoCoating']),
        gearChance: 0.7,
        /**
         * A pirate battleship on its way to plunder a station (`raid`, above) is gone for from
         * anywhere at the planet, and counts as this many metres nearer than it is: before its
         * escorts, before any other fight but a ship docked at the bot's own station. (Not in a
         * training match, where the computer-flown pirates call none.) And what its wreck leaves
         * is fetched as a supply pod is.
         */
        raidFocus: 1500,
    }),

    /**
     * Where each side's computer-flown units go: its bots, and the reinforcements its pilots
     * have called (modes/battleRoyale/strategy.js, on the host's device). Every `planInterval`
     * seconds a side looks at the system as its pilots can see it and lists what needs doing,
     * most pressing first - a station of its being taken, enemies at a station it holds, a
     * comrade outnumbered, a station to take, one ship on watch at each station it holds - and
     * hands each unit the job worth most to it, less `hopCost` for every jump on the way. A job
     * asks for `need` strength (a player's ship is 1); once that is met the next unit goes to
     * the next job, so a side does not pile everything into one place and leave the rest bare.
     *
     * A side also knows how it stands (`stance`): behind, it keeps out of fights it has no clear
     * edge in and goes for the stations nobody is minding; ahead, it presses - bigger groups,
     * braver fights, two on watch where the enemy is next door. It remembers what it last saw at
     * a planet it has lost sight of (`memory`), sends nobody to a fight it has not gathered
     * enough for (`commit`), and covers a comrade who is docked (`escort`).
     */
    strategy: Object.freeze({
        planInterval: 2,
        /** Worth of each job before the way there is paid for. */
        priority: Object.freeze({
            /** Another side is docked at a station the side holds. */
            dockAlarm: 100,
            /** Hostile ships at a station the side holds. */
            defend: 75,
            /** A pilot of the side was shot down at a station it holds a moment ago. */
            avenge: 70,
            /** A pilot of the side is outnumbered somewhere the side holds nothing. */
            rescue: 65,
            /** A station to take while the side holds none and has pilots down (taking it brings them back). */
            revive: 80,
            /** A station the side does not hold: `take`, plus `takePerOrbit` for every orbit out, plus `reviveEach` for every pilot of the side who is down. */
            take: 40,
            takePerOrbit: 4,
            reviveEach: 3,
            /**
             * One ship on watch at a station the side holds, plus `guardPerOrbit` for every orbit
             * out: at the most valuable one (the outermost) `guardFirst`, at the next `guardSecond`
             * - so a side with more than one unit never leaves its best stations bare - at the rest `guard`.
             */
            guardFirst: 50,
            guardSecond: 32,
            guard: 12,
            guardPerOrbit: 3,
            /** Added for the stargate's station, once it is within reach (`maxAhead`). */
            gate: 15,
            /**
             * A comrade - a person or a bot - is clamped on to a station that is not the side's,
             * taking it, with an enemy there or the station another side's (whose alarm is
             * sounding): the side's units cover them until it is theirs.
             */
            escort: 85,
            /**
             * Added to a station to take: `takeHeld` when another side holds it (taking it is its
             * loss as well as the side's gain), `takeLeader` more when that side is the one doing
             * best, `lastStation` more when the side is ahead and it is the only station that side
             * has left (its fallen have nowhere else to come back to), `withPeople` when a person
             * of the side is there already (the bots go along with what their people are doing),
             * and `protected` while taking a station pays the side double (conquest).
             */
            takeHeld: 8,
            takeLeader: 6,
            lastStation: 15,
            withPeople: 8,
            protected: 10,
        }),
        /**
         * What a fight costs: a station to take is worth `enemyCost` less for every 1 of enemy
         * strength in the way (counted up to `costCap`), so of two stations the one with fewer
         * defenders is taken first; and one with less than `stealMax` in the way is there for the
         * taking - one unit is sent, however the side stands. A planet the side has never seen
         * costs a flat `unknownCost`: not enough to keep anybody from going to look.
         */
        enemyCost: 10,
        costCap: 3,
        unknownCost: 4,
        stealMax: 0.3,
        /**
         * A fight is only gone to with enough gathered for it: the units sent to a station to
         * take, to defend or to help a comrade at, with the side's people and garrison there,
         * must come to `commit` times the enemy's strength, or nobody is sent (and whoever is
         * there with no other reason to be gets out). A station of the side's being taken is
         * answered all the same - a docked ship cannot fire back - and so is a comrade who is docked.
         */
        commit: 0.9,
        /**
         * What a side remembers of a planet it no longer has eyes on: the garrison it saw there
         * stays as it was, and the pilots it saw count for less and less over `pilots` seconds
         * (they will have moved on). A planet it has never seen is `unknownEnemy`, as before.
         * A ship hidden under a coating is not seen at all.
         */
        memory: Object.freeze({ pilots: 45 }),
        /** A station is watched by its own garrison while that still comes to all but this much of a ship's strength. */
        guardSlack: 0.3,
        /**
         * How a side stands: its standing (BattleRoyaleMode `standing`: its pilots in the match
         * and `station` for every station it holds; conquest counts ore) against the best of the
         * others'. Under `behindBelow` of that it is behind, over `aheadAbove` ahead (and
         * `slack` past the line again before it changes its mind back). What changes with it:
         *   boldness    times `boldness`, below: the fights it will look for
         *   commit      in place of `commit`, above
         *   enemyCost   times `enemyCost`, above: how much a defended station puts it off
         *   overmatch   times `overmatch`, below: how much it gathers for an attack
         *   thinGuard   only its best station keeps a watch before stations are taken
         *   chip        an overdrive chip may be burned to jump past a planet to a station nobody is minding
         *   guards      ships on watch at a station with enemy pilots at the next planet
         */
        stance: Object.freeze({
            behindBelow: 0.75,
            aheadAbove: 1.3,
            slack: 0.05,
            station: 0.5,
            behind: Object.freeze({ boldness: 0.8, commit: 1.1, enemyCost: 1.6, overmatch: 1, thinGuard: true, chip: true }),
            ahead: Object.freeze({ boldness: 1.2, commit: 0.8, enemyCost: 0.5, overmatch: 1.25, guards: 2 }),
        }),
        /**
         * Stations further out than this many orbits past the innermost planet still standing
         * are not taken yet: a side fights over the planets the collapse is coming for, and
         * reaches the gate when it does. (Guarding and defending what it holds know no such limit.)
         */
        maxAhead: 2,
        /** Worth lost per jump on the way (a jump costs a minute of the drive's charge). */
        hopCost: 10,
        /** Worth added to staying with the job a unit already has: it does not dither between two. */
        stickiness: 12,
        /** Worth lost by a job whose `need` is already met (a unit with nothing better still goes somewhere useful). */
        overflow: 25,
        /** Reinforcements cannot dock: a station to take is worth less to them, and keeping watch more - a pilot's ship is freed to take stations. */
        squadTake: 20,
        squadGuard: 10,
        /** Strength wanted against the enemy at a place (times theirs, plus a margin), and the most any one job asks for. */
        overmatch: 1.2,
        margin: 0.5,
        maxNeed: 4,
        /** Strength wanted at a station being taken, at least. */
        dockAlarmNeed: 1.5,
        /** The ship that is taking it is clamped on and cannot fire back: this much of the enemy's strength there is not counted when a side asks whether it can answer the alarm. */
        dockerDiscount: 1,
        /**
         * A side only takes on a fight where the enemy is at most this many times what it can
         * bring there (all its units, and its people and garrison there) - for a station of its
         * own being taken, `dockAlarmBoldness` times bolder still.
         */
        boldness: 1.3,
        dockAlarmBoldness: 1.5,
        /** Ships at the stargate's station kept on watch once the last stand is near. */
        gateGuards: 2,
        /** Enemy strength assumed where the side has no eyes. */
        unknownEnemy: 1,
        /**
         * Strength of a ship: a player's (bots included) is 1; a computer-flown one's is its
         * class's (`classes`), or for a class not listed a capital ship's or any other's. The
         * classes' numbers are measured, not guessed: computer-flown pilots sent against whole
         * garrisons in headless battles (2026-12): one alone takes the Umbra's planet garrison
         * nine times in ten and the Federation's four times in ten; two together always take
         * either, and lose nobody. So a garrison is about one pilot's worth, the Federation's a
         * little more and the Umbra's a little less; a mothership that never leaves its berth is
         * next to nothing. `hull`: the share of a pilot's strength that goes with its hull - a
         * ship with half its hull left counts for three quarters.
         */
        strength: Object.freeze({
            player: 1,
            capital: 1.5,
            other: 0.4,
            classes: Object.freeze({ harrier: 0.75, dart: 0.15, penumbra: 0.1, warden: 0.3, corvette: 0.15, raider: 0.08, drone: 0.04, lancer: 0.1, jackal: 0.07, marauder: 0.7 }),
            hull: 0.5,
        }),
        /** Seconds a pilot's loss at a place counts as a sign of trouble there, and since a hit that a pilot is under fire. */
        lossMemory: 30,
        underFireSeconds: 4,
        /**
         * A planet due to start falling in sooner than this is not worth guarding or taking (nor
         * taking to bring the fallen back: they would come out where the collapse is coming)...
         */
        doomSeconds: 90,
        /** ...and a route must leave each planet on the way this long before its collapse begins. */
        routeMargin: 15,
        /** Reinforcements stay with the fight they were called into this long before they take other orders. */
        summonCommit: 45,
    }),

    /**
     * A training match: a pilot's first match, played alone on their own device with every
     * other seat flown by the computer (net/match/SoloSeat.js hosts it; state/MatchCoach.js
     * teaches it as it goes). The rules are a match's own. What differs: the pilot is on the
     * side they asked for (`settings.training` is that side), and everybody else is gentler.
     *   fleet        both fleets, as shares of the ordinary match's numbers (`difficulty`, below):
     *                what they do to a pilot's ship, how much they soak up, how often their guns
     *                fire, what their beams do
     *   damageTaken  what reaches the trainee's own ship of any damage at all, on top of that:
     *                the fleets', and the computer-flown players' of the other sides
     *   bots         the computer-flown players of all three sides (in place of the same entries
     *                of `bots`, above): slower to make up their minds, shorter on the trigger,
     *                fewer torpedoes, not looking as far for a fight - and none of them takes a
     *                station under fire on an emergency shield (a pirate's no more than another's):
     *                a trainee is shown the dock being cleared first
     */
    training: Object.freeze({
        fleet: Object.freeze({ damageTaken: 0.6, enemyToughness: 0.6, enemyFireRate: 0.75, enemyBeamDamage: 0.75 }),
        damageTaken: 0.6,
        bots: Object.freeze({
            thinkInterval: 0.9,
            burst: Object.freeze([1.3, 2.3]),
            torpedoPause: Object.freeze([6, 10]),
            engageRange: 2600,
            brazenDock: null,
        }),
        /**
         * How it is taught (modes/battleRoyale/TrainingCoach.js): by cards that stop the game at
         * the moment each is of use (config/tutorial.js TRAINING_CARDS), every one once in a match,
         * and never one hard on the heels of another:
         *   gap           seconds of play between one card being put away and the next coming up
         *   urgentGap     the same before a card that will not keep: the planet about to fall
         *                 in, the hull going, reinforcements to call
         *   promptGap     and before one that answers what the pilot has just done: in the dock's
         *                 mouth, a station taken, shot down
         *   settle        seconds a ship has been at a place (or a pilot down) before a card about that
         *   fleeAhead     a planet due to start falling in within this many seconds: time to go
         *   dangerShield, dangerHull   the shield down to this share and the hull under that one:
         *                 the pilot is told how to get away
         *   hostileFew    a place counts as defended with this many hostile ships at it
         *   pressedShield  outnumbered there, and the shield under this share: time to call for help
         *   alarmSeconds  seconds an alarm from a station of the side's stays worth a card
         *   dockWatch     a hostile ship within this many metres of a dock's mouth is one to deal
         *                 with before docking (what the line under the objective then says)
         */
        coach: Object.freeze({
            gap: 25,
            urgentGap: 6,
            promptGap: 3,
            settle: 2,
            fleeAhead: 40,
            dangerShield: 0.05,
            dangerHull: 0.7,
            hostileFew: 3,
            pressedShield: 0.6,
            alarmSeconds: 15,
            dockWatch: 2400,
        }),
        /**
         * The pieces of equipment a pilot of each side does well to take first (modes/battleRoyale/equipment.js):
         * the stores mark them and say why (`mp.training.gear.<side>`) in a training match and before one.
         */
        gear: Object.freeze({
            [FACTION.DAWN]: Object.freeze(['emergencyShield', 'memoryMetal']),
            [FACTION.UMBRA]: Object.freeze(['memoryMetal', 'overdrive']),
            [FACTION.PIRATE]: Object.freeze(['beacon', 'overdrive']),
        }),
    }),

    /**
     * Match lengths a host can choose. `timeScale` multiplies every waiting time above (the
     * collapse schedule and the jump cooldown); "quick" is for a short game or a test.
     */
    paces: Object.freeze({
        standard: Object.freeze({ timeScale: 1 }),
        quick: Object.freeze({ timeScale: 0.3 }),
    }),
    defaultPace: 'standard',

    /**
     * Damage scaling for every zone (see DIFFICULTY and its `versus` in config/gameConfig.js).
     * Nothing is tilted towards any side: the computer-flown ships of both fleets fight at
     * `NPC_LEVEL` - against players of every side, and against each other, where the same
     * numbers on both sides cancel out evenly. A player's ship takes from them what it would
     * from the story's Umbra at that level (`damageTaken`), whichever fleet is shooting.
     * The two fleets are not built alike, so a few classes carry a share of their own
     * (`classes`), tuned in headless battles and whole matches of bots (the battles are kept
     * in tests/game/fleetBalance.test.js): the Federation's frigate was the story's ally, whose
     * beams never miss a fighter, so they do far less to a player's ship than to anything else;
     * the Umbra's cruiser soaks up more. On top of that both fleets were made gentler on pilots
     * after play: the Umbra's raiders and drones do 0.7 of their damage to one, every Federation
     * ship 0.75 (the frigate's 0.4 with it: 0.3).
     * With those (and the garrisons and the mothership's hangar below) a planet's garrisons
     * fight each other about evenly and bots win about as often for either side. Both fleets
     * go for players first (`pilotsFirst`): they are there to keep the station.
     * Between players the guns are turned down (`playerDamage`): beams and torpedoes - a breach
     * torpedo's own impact included - do a quarter of what they do to anything else, so a duel
     * is not over in the flight time of two torpedoes and the abilities, which are not turned
     * down, decide it. Shields recharge at their ordinary rate.
     */
    difficulty: Object.freeze({
        id: 'versus', versus: true,
        damageTaken: NPC_LEVEL.damageTaken,
        enemyToughness: NPC_LEVEL.enemyToughness,
        enemyFireRate: NPC_LEVEL.enemyFireRate,
        enemyBeamDamage: NPC_LEVEL.enemyBeamDamage,
        playerDamage: 0.25,
        shieldRegen: 1,
        pilotsFirst: true,
        classes: Object.freeze({
            harrier: Object.freeze({ toughness: 1, pilotDamage: 0.4 * 0.75 }),
            warden: Object.freeze({ toughness: 1.8 }),
            // Both fleets a little gentler on pilots than their numbers alone would be (asked for after play, 2026-11-19).
            raider: Object.freeze({ pilotDamage: 0.7 }),
            drone: Object.freeze({ pilotDamage: 0.7 }),
            dart: Object.freeze({ pilotDamage: 0.75 }),
            // The pirates' raiding party: nine fighters at once are three flights' worth of guns, so each does less to a pilot.
            jackal: Object.freeze({ pilotDamage: 0.5 }),
            marauder: Object.freeze({ pilotDamage: 0.7 }),
        }),
    }),
});
