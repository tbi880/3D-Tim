import { BattleRoyaleMode } from './battleRoyale/BattleRoyaleMode.js';
import { BattleRoyalePresenter } from './battleRoyale/BattleRoyalePresenter.js';
import { DEFAULT_GAME_MODE, GAME_MODE_ORDER, knownGameMode } from '../config/gameModes.js';
import { CONQUEST_MODE, ConquestMode } from './conquest/ConquestMode.js';

/**
 * Game modes: what a multiplayer match is about. The match machinery (net/) moves ships
 * and packets and knows nothing of sides, objectives or winners; a mode supplies those, in
 * two halves.
 *
 * The RULES run inside the MatchServer, on the host's device only:
 *
 *   setup(server)                       build the zones, place everyone (server.addZone, server.spawnPilotShip)
 *   update(dt)                          the rules' own clock, once per server frame
 *   onShipDestroyed(zone, ship, killer, weapon)   any ship, a player's or not; `weapon`: the definition of
 *                                       the weapon that did it, if one did. (To put it on every
 *                                       device's message feed: server.announce, net/match/feed.js.)
 *   onDamage?(zone, target, source, amount)   every bit of damage a ship deals
 *   onRequest(pilot, name, data)        a player asks for something only this mode offers; `data`
 *                                       comes straight from their device: check every field
 *   onPlayerLeft?(pilot)
 *   sideOf?(pilot)                      the side that player is on now, or null: who hears what they
 *                                       say on their side's channel (net/match/chat.js)
 *   mayTalk?(pilot)                     false while that player may not speak aloud to the others
 *                                       (net/match/voice.js): asked when they start, and every frame
 *                                       while they speak
 *   cutOff?(pilot)                      true while nothing that player sends reaches anybody - what they
 *                                       write is dropped, what they say aloud is stopped (they still
 *                                       read and hear the others)
 *   describeState(pilot)                the match state for that player (net/match/matchState.js);
 *                                       it may differ per player - only put in it what they may know
 *   watchedPilot?(pilot)                the pilot whose flight a player without a ship is watching, or
 *                                       null: their device is sent that ship's instruments (fuel, lock,
 *                                       ammunition...) with each snapshot, as if it were its own
 *   saveState?()                        everything the rules know, as plain data...
 *   restoreState?(server, checkpoint)   ...and going on from it on another device instead of `setup`
 *                                       (the server rebuilds the zones: server.restoreZone). A mode
 *                                       with both survives the loss of the device hosting the match.
 *   dispose?()
 *
 * The PRESENTER runs on every device, beside its ClientMatch, and turns what the rules send
 * into what the player sees and hears:
 *
 *   sanitizeState(raw)                  check a match state from the host; return a clean copy or null
 *   begin(client, session)
 *   onEvent(name, data)                 a WORLD_EVENT.MODE entry from the rules
 *   onZoneEntered?(zoneId)              the player has arrived somewhere (a whole new picture)
 *   onMatchOver?(state, showResults)    the match is decided: return true to play an ending first
 *                                       and call `showResults` when it is done
 *   handleAction?(action, params)       a key or button of the mode's own; return true if it was
 *   holdsAttention?()                   true while a window of the mode's has the pilot's eyes off the helm
 *   helm?(ship, controls, dt)           the controls the player's ship is flown with this frame: the pilot's
 *                                       (`controls`: idle while a window has their eyes), or the mode's own
 *                                       while it holds the stick itself for a moment
 *   canChat?()                          false while the mode has the screen to itself (a story being
 *                                       told): the window to talk in stays shut meanwhile
 *   cutOff?()                           true while nothing the player sends would reach anybody (the
 *                                       rules' `cutOff`): their device tells them so instead of sending
 *   applyRefit?(added)                  the refit window was confirmed
 *   missionHud?()                       the objective line (see GameSession.missionHud)
 *   update(dt)
 *   dispose()
 *
 * `createPresenter(loadout)` is given what the player chose in the lobby before the match
 * (LanMultiplayer's `loadout`): a mode takes from it what it knows.
 *
 * To add a mode: write the two classes, add an entry here, and offer it in the lobby.
 */
export const GAME_MODES = Object.freeze({
    battleRoyale: {
        id: 'battleRoyale',
        createRules: (info) => new BattleRoyaleMode(info),
        createPresenter: (loadout) => new BattleRoyalePresenter({ startingEquipment: loadout?.equipment ?? null }),
    },
    /**
     * Conquest: the evacuation's system and sides with no collapse, fought for a quarter of an
     * hour over the ore its stations yield to whoever holds them (modes/conquest/). Its rules are the evacuation's
     * with a few of them changed, and so is what a device shows of it: one presenter, told
     * which of the two it is presenting.
     */
    [CONQUEST_MODE]: {
        id: CONQUEST_MODE,
        createRules: (info) => new ConquestMode(info),
        createPresenter: (loadout) => new BattleRoyalePresenter({ startingEquipment: loadout?.equipment ?? null, mode: CONQUEST_MODE }),
    },
});

export { DEFAULT_GAME_MODE, GAME_MODE_ORDER, knownGameMode };

/** The mode a match is played in; an id this build does not know falls back to the default. */
export function gameModeOf(info) {
    return GAME_MODES[info.mode] ?? GAME_MODES[DEFAULT_GAME_MODE];
}
