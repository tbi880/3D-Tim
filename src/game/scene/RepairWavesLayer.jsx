import { useEffect, useMemo } from 'react';
import { useFrame } from '@react-three/fiber';
import { ABILITIES, ABILITY_PHASE } from '../config/abilities.js';
import { GAME_EVENTS } from '../core/EventBus.js';
import { shipsInRepairReach } from '../core/systems/abilities.js';
import { RepairWaves } from './effects/RepairWaves.js';
import { viewPose } from './viewPose.js';

/** At most this many mended ships get a shell of their own from one wave (the nearest ones are no likelier than the rest). */
const MAX_MENDED = 6;

/**
 * The repair wave (the 'repair' ability, config/abilities.js): a bright green shock wave from
 * the ship the moment its pilot presses the button, a flicker round every ship it mends, and
 * a fainter wave for every round of repairs that follows (effects/RepairWaves.js). Seen by
 * everybody, friend or foe, on every device: the waves are told by the same event everywhere.
 * (Memory metal mending a hull has a picture of its own: EquipmentEffectsLayer.)
 */
export default function RepairWavesLayer({ session }) {
    const waves = useMemo(() => new RepairWaves(), []);

    useEffect(() => {
        const { world } = session;
        const unsubscribe = [
            world.events.on(GAME_EVENTS.ABILITY, ({ ship, ability, phase }) => {
                const def = ABILITIES[ability];
                if (def?.kind !== 'repair' || !ship?.alive) return;
                if (phase === ABILITY_PHASE.PULSE) {
                    waves.wave(ship, def.radius, false);
                } else if (phase === ABILITY_PHASE.START) {
                    waves.wave(ship, def.radius, true);
                    shipsInRepairReach(world, ship, def).filter((other) => other !== ship && !other.parent).slice(0, MAX_MENDED).forEach((other) => waves.mend(other));
                }
            }),
            // After a jump nothing from the old sector should hang in the new sky.
            world.events.on(GAME_EVENTS.SECTOR_CHANGED, () => waves.clear()),
        ];
        return () => {
            unsubscribe.forEach((off) => off());
            waves.clear();
        };
    }, [session, waves]);

    useEffect(() => () => waves.dispose(), [waves]);

    useFrame(() => {
        waves.update(session.effectsDelta, viewPose);
    });

    return <primitive object={waves.group} />;
}
