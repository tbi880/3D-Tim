import { useEffect, useMemo } from 'react';
import { useFrame } from '@react-three/fiber';
import { ABILITIES, ABILITY_PHASE } from '../config/abilities.js';
import { BATTLE_ROYALE } from '../config/battleRoyale.js';
import { SHIP_EFFECT } from '../config/shipEffects.js';
import { GAME_EVENTS } from '../core/EventBus.js';
import { areHostile } from '../core/systems/damage.js';
import { EquipmentEffects } from './effects/EquipmentEffects.js';
import { seenFromInside } from './effects/impactPoint.js';
import { viewPose } from './viewPose.js';

/**
 * A pilot's equipment at work, seen by everybody who has their ship in view - its own pilot,
 * their side, and whoever is shooting at it (effects/EquipmentEffects.js): the emergency
 * shield's shell of amber plates, a jump drive spooling up and the wake of the leap, a gravity
 * shield's violet shell, memory metal's band of light along the hull, a nano coating washing
 * over it, a beacon probe leaving. The same on every device: what is on is told with each
 * ship's position, the moments by the same events everywhere.
 *
 * Nothing is drawn round a ship this device's pilot is not to see (a hostile one under a
 * coating), and the shells of the ship this device looks out of are drawn from inside.
 */
export default function EquipmentEffectsLayer({ session }) {
    const effects = useMemo(() => new EquipmentEffects({ guardSeconds: BATTLE_ROYALE.equipment.emergencyShieldSeconds }), []);
    const looks = useMemo(() => ({
        hidden: (ship) => Boolean(ship.cloaked && session.world.player && areHostile(session.world.player, ship)),
        inside: (ship) => seenFromInside(session, ship),
    }), [session]);

    useEffect(() => {
        const { world } = session;
        const unsubscribe = [
            // A ship an emergency shield holds is hit: the plates there light up.
            world.events.on(GAME_EVENTS.HIT, ({ target, position }) => {
                if (target?.lastStand) effects.hit(target, position);
            }),
            world.events.on(GAME_EVENTS.MENDING, ({ ship }) => {
                if (ship?.alive && !looks.hidden(ship)) effects.sweep(ship, 'mend');
            }),
            // A coating goes on or comes off (announced as the cloak ability: core/systems/stealth.js).
            // One going on over a hostile hull is not shown: that is the moment it hides.
            world.events.on(GAME_EVENTS.ABILITY, ({ ship, ability, phase }) => {
                if (ABILITIES[ability]?.kind !== 'cloak' || !ship?.alive) return;
                if (phase === ABILITY_PHASE.START && !(world.player && areHostile(world.player, ship))) effects.sweep(ship, 'coat');
                else if (phase === ABILITY_PHASE.END) effects.sweep(ship, 'uncoat');
            }),
            world.events.on(GAME_EVENTS.SHIP_EFFECT, ({ ship, effect }) => {
                if (effect === SHIP_EFFECT.BEACON && ship?.alive && !looks.hidden(ship)) effects.beacon(ship);
            }),
            // (Not the leap of the ship this device looks out of: its pilot is in the warp tunnel by then.)
            world.events.on(GAME_EVENTS.WARP_OUT, (leap) => {
                if (leap.ship !== world.player && !looks.hidden(leap.ship)) effects.leap(leap);
            }),
            // After a jump nothing from the old sector should hang in the new sky.
            world.events.on(GAME_EVENTS.SECTOR_CHANGED, () => effects.clear()),
        ];
        return () => {
            unsubscribe.forEach((off) => off());
            effects.clear();
        };
    }, [session, effects, looks]);

    useEffect(() => () => effects.dispose(), [effects]);

    useFrame(() => {
        effects.update(session.effectsDelta, session.world, viewPose, looks);
    });

    return <primitive object={effects.group} />;
}
