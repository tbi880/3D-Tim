import { CONQUEST } from '../../config/conquest.js';
import { LOYALTY } from '../../modes/battleRoyale/allegiance.js';
import { MATCH_ACTION } from '../../modes/battleRoyale/BattleRoyalePresenter.js';
import { GEAR_STATE, SPOILS_TEXT_PARAMS, clockText, conquestStandings, describeLoadout, dockBusyText, eventAlerts, gearStateText, raidAlerts, stationAlarms, isConquest, jumpStatusText, oreRateText, protectionText, reentryText, respawnBlockedKey, upgradesText, watchedPilot } from '../../modes/battleRoyale/battleRoyaleState.js';
import { PLANET_STATUS } from '../../modes/battleRoyale/collapse.js';
import { EQUIPMENT_ORDER } from '../../modes/battleRoyale/equipment.js';
import { useGameStore, useT } from '../../state/gameStore.js';
import { ChatButton } from './ChatPanel.jsx';
import { EQUIPMENT_ICONS } from './EquipmentPanel.jsx';
import { TalkButton } from './VoicePanel.jsx';

/**
 * The battle royale's part of the in-flight HUD: which side the pilot is on, where they
 * are and how long that will last, the jump drive, what they carry and have to spend, the
 * station's dock when the ship is in it, the comrades, where to come back after being shot
 * down, the replay of how that came about and whom to watch meanwhile - and the buttons for the map, the refit window,
 * reinforcements, docking, the equipment and the replay (keys G, U, B, E, I and K), and for talking to the
 * other players, in writing (Enter; the window itself is ChatPanel.jsx) and aloud (kept
 * down; VoicePanel.jsx).
 *
 * While the player is down and watches a comrade fly, the panels that are about a pilot in
 * flight - planet, jump drive, refits, equipment, a docking in progress, the collapse's warnings
 * - are about that comrade (`watchedPilot`), and say whose they are.
 *
 * In a conquest match (modes/conquest/) the same parts say what that mode is about: the clock
 * and the ore each side has mined (ConquestScore), who holds the planet the pilot is at,
 * and a comeback that nobody is ever shut out of.
 *
 * Each part is placed by ui/GameHud.jsx in one of its docks, so that it stacks with the
 * panels it shows up with instead of covering them. GameHud shows none of them during a
 * match's introduction or ending. Each one draws nothing outside a match.
 */

/** What a pilot carries (the player, or the one they watch), and which of it is on right now: a row of the match status (phones). */
function EquipmentRow({ pilot }) {
    const t = useT();
    const carried = EQUIPMENT_ORDER.filter((item) => pilot.equipment[item] > 0);
    const effects = Object.entries(pilot.effects).filter(([, seconds]) => seconds > 0);
    // The spoils fitted to the ship (config/weapons.js SPOIL), after what is carried: lit, in the pirates' colour.
    const spoils = pilot.spoils ?? [];
    if (carried.length === 0 && effects.length === 0 && spoils.length === 0) return null;
    return (
        <div className="eod-match-row eod-match-gear">
            {carried.map((item) => (
                <span key={item} title={t(`mp.equipment.${item}.name`)}>{EQUIPMENT_ICONS[item]}{pilot.equipment[item] > 1 && <b>×{pilot.equipment[item]}</b>}</span>
            ))}
            {spoils.map((item) => <span key={item} className="eod-match-spoil" title={t(`mp.equipment.${item}.name`)}>{EQUIPMENT_ICONS[item]}</span>)}
            {effects.map(([item, seconds]) => <strong key={item} className="eod-match-effect">{t(`mp.equipment.effect.${item}`, { seconds })}</strong>)}
        </div>
    );
}

/**
 * What the pilot carries (or the one they watch fly), on the desktop's ship status panel, where
 * it is always on show: a chip for each piece - lit, with the seconds it has left, while it is
 * on; counting down while memory metal waits to mend; struck out once it is used up or lost and
 * none is left. Nothing outside a match.
 */
export function GearStrip() {
    const match = useGameStore((state) => state.match);
    const t = useT();
    if (!match?.you) return null;
    const loadout = describeLoadout(watchedPilot(match) ?? match.you);
    return (
        <div className="eod-kit">
            <span className="eod-meter-label">{t('mp.hud.equipment')}</span>
            {loadout.length === 0 && <span className="eod-kit-none">{t('mp.loadout.none')}</span>}
            {loadout.map((entry) => {
                const text = gearStateText(t, entry);
                // (One of the spoils says what it does where a piece of equipment says what it is doing.)
                const name = entry.state === GEAR_STATE.FITTED ? `${t(`mp.equipment.${entry.item}.name`)} · ${t(`mp.equipment.${entry.item}.effect`, SPOILS_TEXT_PARAMS)}` : t(`mp.equipment.${entry.item}.name`);
                return (
                    <span key={entry.item} className={`eod-kit-chip eod-kit-chip--${entry.state}`} title={text ? `${name} · ${text}` : name}>
                        <i aria-hidden="true">{EQUIPMENT_ICONS[entry.item]}</i>
                        {entry.count > 1 && <b>×{entry.count}</b>}
                        {/* (A piece that is gone is struck out: it needs no word.) */}
                        {text && entry.state !== GEAR_STATE.SPENT && <em>{text}</em>}
                    </span>
                );
            })}
        </div>
    );
}

/**
 * Whose instruments the ship panels show while the player watches somebody fly (`pilotId`, the
 * HUD's `watching`): their name in their side's colour, and their ship. In the replay of the
 * player's own last flight they are their own, as they read then, and it says that instead.
 */
export function WatchTag({ pilotId }) {
    const match = useGameStore((state) => state.match);
    const replaying = useGameStore((state) => Boolean(state.matchReplay?.playing));
    const t = useT();
    const pilot = match?.players.find((player) => player.id === pilotId);
    if (!pilot) return null;
    return (
        <div className={`eod-watch-tag ${replaying ? 'eod-watch-tag--replay' : ''}`}>
            <span className="eod-meter-label">{t(replaying ? 'mp.replay.title' : 'mp.watch.label')}</span>
            <strong className={`eod-side--${pilot.faction}`}>{pilot.name}</strong>
            <span>{t(`ship.${pilot.classId}`)}</span>
        </div>
    );
}

/**
 * Conquest: the clock, and the ore each side has mined - the score - with what it is mining
 * now beside it ("+2": two stations, so two more every CONQUEST.ore.seconds); the pilot's own
 * side marked, the side that would win if the clock ran out now lit, the side that is protected
 * for being behind (modes/conquest/protection.js) with a mark by its count. Nothing in any
 * other match. From `CONQUEST.closing` seconds left the clock reads as urgent.
 */
export function ConquestScore() {
    const match = useGameStore((state) => state.match);
    const t = useT();
    if (!match?.you || !isConquest(match)) return null;
    const { left, protection } = match.conquest;
    const sides = conquestStandings(match);
    const side = ({ faction, ore, planets, rate, leading }) => (
        <span
            key={faction}
            className={`eod-conquest-side eod-side--${faction} ${leading ? 'eod-conquest-side--leading' : ''} ${faction === match.you.faction ? 'eod-conquest-side--mine' : ''}`}
            title={t('mp.conquest.hud.holds', { faction: t(`mp.faction.${faction}`), ore, count: planets, rate, seconds: CONQUEST.ore.seconds })}
        >
            <small>{t(`mp.faction.${faction}`)}</small>
            <b>{ore}</b>
            {/* (What its stations are yielding: nothing by a side that holds none.) */}
            <em className="eod-conquest-rate">{oreRateText(rate)}</em>
            {/* (The side that is behind and protected: what it takes now pays double. The alert stack says for how long.) */}
            {protection?.faction === faction && <i className="eod-conquest-protected" title={protectionText(t, protection, match.you.faction)}>{t('mp.protection.mark')}</i>}
        </span>
    );
    // (The clock between the first side and the others: a scoreboard, read at a glance.)
    return (
        <div className="eod-panel eod-conquest-score" role="status" aria-label={t('mp.conquest.hud.label')}>
            <small className="eod-conquest-label">{t('mp.conquest.hud.ore')}</small>
            {side(sides[0])}
            <strong className={`eod-conquest-clock ${left <= CONQUEST.closing ? 'eod-conquest-clock--closing' : ''}`}>{clockText(left)}</strong>
            {sides.slice(1).map(side)}
        </div>
    );
}

/**
 * Side, planet and jump drive, and (`gear`) what the pilot carries. While the player watches
 * somebody fly: whom (and their ship), and that pilot's planet, drive, refits and equipment.
 */
function MatchRows({ match, gear }) {
    const t = useT();
    const watched = watchedPilot(match);
    const pilot = watched ?? match.you;
    const here = match.planets.find((planet) => planet.id === pilot.planet);
    const timer = here && here.changesIn !== null
        ? t(here.status === PLANET_STATUS.SAFE ? 'mp.hud.fallsIn' : 'mp.hud.goneIn', { seconds: here.changesIn })
        : null;
    // Conquest: no planet ever falls in, and what there is to say of one is whose it is.
    const holder = isConquest(match) && here
        ? (here.owner ? <small className={`eod-side--${here.owner}`}>{t('mp.conquest.hud.heldBy', { faction: t(`mp.faction.${here.owner}`) })}</small> : <small>{t('mp.conquest.hud.neutral')}</small>)
        : null;
    const ping = Number.isFinite(match.rtt) && <small className="eod-match-ping">{t('mp.hud.ping', { ms: match.rtt })}</small>;
    const refits = watched ? upgradesText(t, watched.upgrades) : '';

    return (
        <>
            {watched ? (
                <div className="eod-match-row eod-match-row--watched">
                    <span className="eod-meter-label">{t('mp.watch.label')}</span>
                    <strong className={`eod-side--${watched.faction}`}>{watched.name}</strong>
                    <span className="eod-match-watched-ship">{t(`ship.${watched.classId}`)}</span>
                    {ping}
                </div>
            ) : (
                <div className="eod-match-row eod-match-row--side">
                    <span className="eod-meter-label">{t('mp.hud.side')}</span>
                    <strong className={`eod-side--${pilot.faction}`}>{t(`mp.faction.${pilot.faction}`)}</strong>
                    {ping}
                </div>
            )}
            {here && (
                <div className="eod-match-row eod-match-row--planet">
                    <span className="eod-meter-label">{t('mp.hud.planet')}</span>
                    <strong className={`eod-match-planet--${here.status}`}>{t(`mp.planet.${here.id}`)}</strong>
                    {holder ?? <small>{timer ?? t(`mp.hud.status.${here.status}`)}</small>}
                </div>
            )}
            <div className="eod-match-row eod-match-row--jump">
                <span className="eod-meter-label">{t('mp.hud.jump')}</span>
                <strong className={pilot.jump.cooldown === 0 && !pilot.jump.trapped ? 'eod-match-ready' : ''}>{jumpStatusText(t, pilot.jump, pilot.equipment)}</strong>
            </div>
            {refits && (
                <div className="eod-match-row eod-match-row--refits">
                    <span className="eod-meter-label">{t('mp.hud.refit')}</span>
                    <small>{refits}</small>
                </div>
            )}
            {gear && <EquipmentRow pilot={pilot} />}
        </>
    );
}

/** The mode's buttons: map, equipment, refit and reinforcements. */
export function MatchButtons({ session }) {
    const match = useGameStore((state) => state.match);
    const t = useT();
    const you = match?.you;
    if (!you) return null;
    const act = (action) => () => session.handleAction(action);
    return (
        <div className="eod-match-buttons">
            <button type="button" className="eod-match-button" onClick={act(MATCH_ACTION.MAP)}>
                <kbd>{t('mp.hud.keyMap')}</kbd>{t('mp.hud.map')}
            </button>
            <button type="button" className={`eod-match-button ${you.picks > 0 ? 'eod-match-button--calling' : ''}`} onClick={act(MATCH_ACTION.EQUIPMENT)}>
                <kbd>{t('mp.hud.keyEquipment')}</kbd>{t('mp.hud.equipment')}{you.picks > 0 && <b>{you.picks}</b>}
            </button>
            <button type="button" className="eod-match-button" disabled={!you.alive || you.points === 0} onClick={act(MATCH_ACTION.REFIT)}>
                <kbd>{t('mp.hud.keyRefit')}</kbd>{t('mp.hud.refit')}<b>{you.points}</b>
            </button>
            {/* (While the pirates vote on a call the same button says yes to it: RaidVotePrompt.) */}
            <button
                type="button" className={`eod-match-button ${you.raidVote && !you.raidVote.you ? 'eod-match-button--calling' : ''}`}
                disabled={you.raidVote ? you.raidVote.you : !you.alive || you.summons === 0} onClick={act(MATCH_ACTION.SUMMON)}
            >
                <kbd>{t('mp.hud.keySummon')}</kbd>{t(you.raidVote ? 'mp.raid.vote.agree' : 'mp.hud.summon')}<b>{you.raidVote ? `${you.raidVote.agreed}/${you.raidVote.voters}` : you.summons}</b>
            </button>
            <ChatButton session={session} />
            <TalkButton session={session} />
        </div>
    );
}

/**
 * Side, planet, jump drive and rewards in one panel - with the mode's buttons under them, or
 * (`buttons={false}`, phones) without: there the buttons sit between the thumbs (MatchButtons).
 * `gear={false}` (the desktop) leaves out what the pilot carries: there it is on the ship
 * status panel (GearStrip).
 */
export function MatchStatus({ session, buttons = true, gear = true }) {
    const match = useGameStore((state) => state.match);
    if (!match?.you) return null;
    return (
        <div className={`eod-panel eod-match-status ${buttons ? '' : 'eod-match-status--strip'}`}>
            <MatchRows match={match} gear={gear} />
            {buttons && <MatchButtons session={session} />}
        </div>
    );
}

/** A docking of the pilot the player watches fly: whose, how long is left, and the bar - nothing to press. */
function WatchedDocking({ match }) {
    const t = useT();
    const watched = watchedPilot(match);
    if (!watched?.dock) return null;
    const done = Math.min(1, Math.max(0, 1 - watched.dock.left / watched.dock.seconds));
    return (
        <div className="eod-panel eod-match-dock eod-match-dock--on eod-match-dock--watched">
            <strong>{t('mp.watch.docking', { name: watched.name, seconds: Math.ceil(watched.dock.left) })}</strong>
            <div className="eod-match-dock-bar"><i style={{ width: `${done * 100}%` }} /></div>
        </div>
    );
}

/**
 * The station's dock. In its mouth: the button that clamps the ship on - or, while another
 * ship is clamped on (a dock holds one at a time), whose it is. Clamped on: how long is left,
 * and the button that lets go. Shot down and watching a comrade: their docking.
 */
export function DockPrompt({ session }) {
    const match = useGameStore((state) => state.match);
    const t = useT();
    const you = match?.you;
    const dock = you?.dock;
    if (you && !you.alive) return <WatchedDocking match={match} />;
    if (!you?.alive || !dock) return null;
    if (dock.busy && dock.left === null) {
        return (
            <div className="eod-panel eod-match-dock eod-match-dock--busy">
                <strong>{t('mp.dock.busy')}</strong>
                <span>{dockBusyText(t, dock.busy, you.faction)}</span>
            </div>
        );
    }
    if (!dock.ready && dock.left === null) return null;
    const toggle = () => session.handleAction(MATCH_ACTION.DOCK);
    if (dock.left === null) {
        const holder = match.planets.find((planet) => planet.id === you.planet)?.owner;
        return (
            <div className="eod-panel eod-match-dock">
                <span>{holder ? t('mp.dock.promptHeld', { seconds: dock.seconds, faction: t(`mp.faction.${holder}`) }) : t('mp.dock.prompt', { seconds: dock.seconds })}</span>
                <button type="button" className="eod-button eod-button--primary" onClick={toggle}><kbd>{t('mp.hud.keyDock')}</kbd>{t('mp.hud.dock')}</button>
            </div>
        );
    }
    const done = Math.min(1, Math.max(0, 1 - dock.left / dock.seconds));
    return (
        <div className="eod-panel eod-match-dock eod-match-dock--on">
            <strong>{t('mp.dock.progress', { seconds: Math.ceil(dock.left) })}</strong>
            <div className="eod-match-dock-bar"><i style={{ width: `${done * 100}%` }} /></div>
            <span>{t('mp.dock.locked')}</span>
            <button type="button" className="eod-button" onClick={toggle}><kbd>{t('mp.hud.keyDock')}</kbd>{t('mp.hud.undock')}</button>
        </div>
    );
}

/**
 * A station of the pilot's side being taken (battleRoyaleState.js stationAlarms), the collapse
 * and the pilot's own side shouting at them, and what is happening to the whole system - a solar
 * flare, a supply pod (eventAlerts), each in a colour of its own: lines for GameHud's alert stack.
 */
export function MatchAlerts() {
    const match = useGameStore((state) => state.match);
    const t = useT();
    const you = match?.you;
    if (!you) return null;
    // Shot down and watching a comrade: the warnings of the planet they fly at.
    const flying = you.alive ? you : watchedPilot(match);
    const here = flying && match.planets.find((planet) => planet.id === flying.planet);
    const alerts = [];
    // (Holding the planet's station is no shelter: the collapse is everybody's.)
    if (here) {
        if (here.status === PLANET_STATUS.COLLAPSING) alerts.push(t('mp.alert.collapsing', { seconds: here.changesIn ?? 0 }));
        if (here.status === PLANET_STATUS.SWALLOWED) alerts.push(t('mp.alert.swallowed'));
    }
    if (you.loyalty === LOYALTY.WARNED) alerts.push(t('mp.alert.warned'));
    // (Shot down, the choice of where to come back says so: RespawnPrompt.)
    if (!you.alive && !you.respawn) alerts.push(t('mp.hud.dead'));
    const events = eventAlerts(t, match, flying?.planet ?? null);
    // A station of the side's is being taken - wherever the pilot is, alive or down: first, and like a lost shield.
    const stations = stationAlarms(t, match);
    // A pirate battleship coming for a station - the one here, or one of the side's own anywhere - and what its wreck has left.
    const raids = raidAlerts(t, match, flying?.planet ?? null);
    if (alerts.length === 0 && events.length === 0 && stations.length === 0 && raids.length === 0) return null;
    return [
        // (Keyed by the planet: the seconds in the line count down, and it is the same line.)
        ...stations.map(({ planet, text }) => <span key={`station-${planet}`} className="eod-alert">{text}</span>),
        ...raids.map(({ key, text, tone, urgent }) => <span key={key} className={urgent ? 'eod-alert' : `eod-alert eod-alert--${tone}`}>{text}</span>),
        ...alerts.map((text) => <span key={text} className="eod-alert">{text}</span>),
        // (Keyed by its kind, not its words: the seconds in it count down, and the line is the same line.)
        ...events.map(({ text, tone }) => <span key={tone} className={`eod-alert eod-alert--${tone}`}>{text}</span>),
    ];
}

/**
 * The pirates' vote on a call for reinforcements (`you.raidVote`: the call is their side's, and
 * every pirate pilot must agree to it): who put it and where, how many have agreed, the seconds
 * left - and, for a pilot who has not answered yet, the two buttons. Shown to a pilot who is down
 * as well: their word counts.
 */
export function RaidVotePrompt({ session }) {
    const match = useGameStore((state) => state.match);
    const t = useT();
    const vote = match?.you?.raidVote;
    if (!vote) return null;
    const params = { name: vote.by, planet: t(`mp.planet.${vote.planet}`), agreed: vote.agreed, voters: vote.voters, seconds: vote.left };
    return (
        <div className="eod-panel eod-match-dock eod-match-vote">
            <strong>{t('mp.raid.vote.title')}</strong>
            <span>{t(vote.you ? 'mp.raid.vote.waiting' : 'mp.raid.vote.question', params)}</span>
            {!vote.you && (
                <div className="eod-match-vote-buttons">
                    <button type="button" className="eod-button eod-button--primary" onClick={() => session.handleAction(MATCH_ACTION.SUMMON)}>
                        <kbd>{t('mp.hud.keySummon')}</kbd>{t('mp.raid.vote.agree')}
                    </button>
                    <button type="button" className="eod-button" onClick={() => session.handleAction(MATCH_ACTION.SUMMON_NO)}>
                        <kbd>{t('mp.raid.vote.keyRefuse')}</kbd>{t('mp.raid.vote.refuse')}
                    </button>
                </div>
            )}
        </div>
    );
}

/**
 * Spoils the pilot has just been given (the UI's `spoilsNote`: BattleRoyalePresenter `noteSpoils`):
 * a note with the warnings for a few seconds - which, what each does, and that they go with
 * the ship - on every kind of screen. It takes no click and stands in nobody's way; what the pilot has fitted stays on
 * show with their equipment after it is gone.
 */
export function SpoilsNote() {
    const note = useGameStore((state) => state.spoilsNote);
    const t = useT();
    if (!note) return null;
    return (
        <div className="eod-spoils-note" key={`${note.reason}-${note.spoils.join('-')}`}>
            <strong>{t(`mp.spoils.note.${note.reason}`)}</strong>
            {note.spoils.map((item) => (
                <span key={item}><i aria-hidden="true">{EQUIPMENT_ICONS[item]}</i><b>{t(`mp.equipment.${item}.name`)}</b>{t(`mp.equipment.${item}.effect`, SPOILS_TEXT_PARAMS)}</span>
            ))}
        </div>
    );
}

/**
 * Shot down: how long until the pilot may come back, then a button for each station their
 * side holds - the first one (key E) is where they are sent if they let the clock run out.
 * During the wait the buttons are there but not yet live, so the choice can be made ahead. A
 * station another side is docked at, taking it, is shown greyed out until that is settled.
 * Once the pilot's side is out, it says so instead. Either way, under it: a button (key K)
 * that shows the end of their flight again, and whom they watch fly.
 *
 * While that replay is on screen all of this makes way for one short bar (ReplayBar), so the
 * picture can be seen: the wait and the clock to choose run on, and the bar still says how they stand.
 */
export function RespawnPrompt({ session }) {
    const match = useGameStore((state) => state.match);
    const replay = useGameStore((state) => state.matchReplay);
    const t = useT();
    const you = match?.you;
    const presenter = session.match?.presenter;
    if (!you || you.alive || !presenter || (!you.respawn && !you.out)) return null;
    if (you.out) {
        if (replay?.playing) return <ReplayBar replay={replay} status={t('mp.out.title')} presenter={presenter} />;
        return (
            <div className="eod-panel eod-match-respawn">
                <strong>{t('mp.out.title')}</strong>
                <p>{t('mp.out.text')}</p>
                <ReplayButton replay={replay} presenter={presenter} />
                <WatchBar match={match} presenter={presenter} />
            </div>
        );
    }
    const { respawn } = you;
    const ready = respawn.wait === 0;
    // Conquest, and the pilot's side holds no station: nothing to choose, they jump back in where it entered the system.
    if (respawn.reentry) {
        const planet = t(`mp.planet.${respawn.reentry}`);
        const status = reentryText(t, respawn);
        if (replay?.playing) return <ReplayBar replay={replay} status={status} presenter={presenter} />;
        return (
            <div className="eod-panel eod-match-respawn">
                <strong>{status}</strong>
                <p>{t('mp.conquest.respawn.reentryText', { planet, next: respawn.next })}</p>
                <ReplayButton replay={replay} presenter={presenter} />
                <WatchBar match={match} presenter={presenter} />
            </div>
        );
    }
    const open = respawn.stations.length > 0;
    const none = !open && respawn.contested.length === 0 && respawn.falling.length === 0;
    const headline = !ready ? t('mp.respawn.waiting', { seconds: respawn.wait })
        : none ? t('mp.respawn.noStation')
            : !open ? t(respawnBlockedKey(respawn)) : t('mp.respawn.choose', { seconds: respawn.choose ?? 0 });
    if (replay?.playing) return <ReplayBar replay={replay} status={headline} ready={ready && open} presenter={presenter} />;
    const statusOf = (planetId) => match.planets.find((planet) => planet.id === planetId)?.status ?? PLANET_STATUS.SAFE;
    return (
        <div className={`eod-panel eod-match-respawn ${ready && open ? 'eod-match-respawn--ready' : ''}`}>
            <strong>{headline}</strong>
            <p>{none ? t('mp.respawn.noStationText') : t(isConquest(match) ? 'mp.conquest.respawn.text' : 'mp.respawn.text', { next: respawn.next })}</p>
            {!none && (
                <div className="eod-match-respawn-stations">
                    {respawn.stations.map((planetId, index) => (
                        <button
                            key={planetId}
                            type="button"
                            className={`eod-button ${index === 0 ? 'eod-button--primary' : ''}`}
                            disabled={!ready}
                            onClick={() => presenter.respawnAt(planetId)}
                        >
                            <span>
                                {index === 0 && <kbd>{t('mp.hud.keyDock')}</kbd>}
                                {t('mp.respawn.station', { planet: t(`mp.planet.${planetId}`) })}
                            </span>
                            {/* (Conquest: no planet falls in, so there is nothing to say of one but that it is the default.) */}
                            <small className={`eod-match-planet--${statusOf(planetId)}`}>
                                {[!isConquest(match) && t(`mp.hud.status.${statusOf(planetId)}`), index === 0 && t('mp.respawn.default')].filter(Boolean).join(' · ')}
                            </small>
                        </button>
                    ))}
                    {respawn.contested.map((planetId) => (
                        <button key={planetId} type="button" className="eod-button eod-match-respawn-contested" disabled>
                            <span>{t('mp.respawn.station', { planet: t(`mp.planet.${planetId}`) })}</span>
                            <small>{t('mp.respawn.contested')}</small>
                        </button>
                    ))}
                    {respawn.falling.map((planetId) => (
                        <button key={planetId} type="button" className="eod-button eod-match-respawn-contested" disabled>
                            <span>{t('mp.respawn.station', { planet: t(`mp.planet.${planetId}`) })}</span>
                            <small>{t('mp.respawn.falling')}</small>
                        </button>
                    ))}
                </div>
            )}
            <ReplayButton replay={replay} presenter={presenter} />
            <WatchBar match={match} presenter={presenter} />
        </div>
    );
}

/** Shot down, and the end of the flight is there to be seen again (the store's `matchReplay`): the button that shows it (key K). */
function ReplayButton({ replay, presenter }) {
    const t = useT();
    if (!replay) return null;
    return (
        <button type="button" className="eod-match-button eod-match-replay-button" onClick={() => presenter.startReplay()}>
            <span>▶ {t('mp.replay.watch')}</span>
            <small>{t('mp.replay.length', { seconds: replay.seconds })}</small>
            <kbd>{t('mp.replay.key')}</kbd>
        </button>
    );
}

/**
 * The replay is on screen: that it is one, how much of it is left (in seconds, and as a line
 * that runs out), the button that ends it (key K) - and, since the match has not stopped for
 * it, how the pilot's comeback stands (`status`; `ready`: a station can be chosen now).
 */
function ReplayBar({ replay, status, ready = false, presenter }) {
    const t = useT();
    return (
        <div className="eod-panel eod-match-replay">
            <div className="eod-match-replay-head">
                <strong>{t('mp.replay.title')}</strong>
                <span>{t('mp.replay.left', { seconds: replay.left })}</span>
                <button type="button" className="eod-match-button" onClick={() => presenter.stopReplay()}>
                    {t('mp.replay.stop')}<kbd>{t('mp.replay.key')}</kbd>
                </button>
            </div>
            {/* (Keyed by the showing: a second one starts the line again.) */}
            <div className="eod-match-replay-track"><i key={replay.run} style={{ animationDuration: `${replay.seconds}s` }} /></div>
            <span className={`eod-match-replay-status ${ready ? 'eod-match-replay-status--ready' : ''}`}>{status}</span>
        </div>
    );
}

/**
 * Whom a pilot who is down watches fly: the name, the previous and next pilot they may watch
 * (key T steps on too) and a button that stops watching - the view goes back to where they are.
 */
function WatchBar({ match, presenter }) {
    const t = useT();
    const candidates = presenter.watchCandidates();
    const { watching } = match.you;
    const name = watching ? match.players.find((player) => player.id === watching)?.name : null;
    if (candidates.length === 0 && !watching) return <div className="eod-match-watch"><span>{t('mp.watch.nobody')}</span></div>;
    return (
        <div className="eod-match-watch">
            <span>{t('mp.watch.label')}</span>
            <button type="button" className="eod-match-button" disabled={candidates.length === 0} onClick={() => presenter.watchNext(-1)}>◀</button>
            <strong>{name ?? t('mp.watch.none')}</strong>
            <button type="button" className="eod-match-button" disabled={candidates.length === 0} onClick={() => presenter.watchNext(1)}>
                ▶<kbd>{t('mp.watch.key')}</kbd>
            </button>
            {watching && <button type="button" className="eod-match-button" onClick={() => presenter.watch(null)}>{t('mp.watch.stop')}</button>}
        </div>
    );
}

/**
 * The player's comrades, wherever they are: each one's ship, planet, hull and shield - or how
 * long until they may come back. While the player's own ship is lost, a comrade in the air can
 * be clicked (tapped) to watch them fly. On a phone (`onlyWhenDown`) it comes up only then:
 * in flight the screen has no room for it.
 */
export function TeamPanel({ session, onlyWhenDown = false }) {
    const match = useGameStore((state) => state.match);
    const t = useT();
    const you = match?.you;
    const presenter = session.match?.presenter;
    if (!you || you.team.length === 0 || (onlyWhenDown && you.alive)) return null;
    const down = !you.alive;
    const state = (mate) => {
        if (mate.alive) return mate.docking ? t('mp.team.docking') : mate.planet ? t(`mp.planet.${mate.planet}`) : '';
        if (you.out || mate.wait === null) return t('mp.team.out');
        return mate.wait > 0 ? t('mp.team.waiting', { seconds: mate.wait }) : t('mp.team.ready');
    };
    return (
        <div className={`eod-panel eod-match-team ${down && you.watching ? 'eod-match-team--watching' : ''}`}>
            <span className="eod-meter-label">{t('mp.team.title')}{down && <span className="eod-match-team-hint"> · {t('mp.team.watchHint')}</span>}</span>
            {you.team.map((mate) => {
                const watchable = down && mate.alive;
                const watched = you.watching === mate.id;
                return (
                    <button
                        key={mate.id}
                        type="button"
                        className={`eod-match-mate ${mate.alive ? '' : 'eod-match-mate--down'} ${watched ? 'eod-match-mate--watched' : ''}`}
                        disabled={!watchable}
                        onClick={() => presenter?.watch(mate.id)}
                    >
                        <span className="eod-match-mate-name">{watched ? '◉ ' : ''}{mate.name}</span>
                        <small>{state(mate)}</small>
                        {mate.alive && (
                            <span className="eod-match-mate-bars">
                                <i className="eod-match-mate-shield" style={{ width: `${mate.shield}%` }} />
                                <i className="eod-match-mate-hull" style={{ width: `${mate.hull}%` }} />
                            </span>
                        )}
                    </button>
                );
            })}
        </div>
    );
}
