import assert from 'node:assert/strict';
import { test } from 'node:test';
import { translate } from '../../src/game/i18n/index.js';
import { EQUIPMENT_EFFECTS, GEAR_STATE, HEAD_UP_EFFECTS, describeLoadout, gearStateText } from '../../src/game/modes/battleRoyale/battleRoyaleState.js';
import { EQUIPMENT, EQUIPMENT_ORDER } from '../../src/game/modes/battleRoyale/equipment.js';
import { fitGearChips, gearChipText } from '../../src/game/xr/vrLoadout.js';

/*
 * The always-on list of what a pilot carries (the desktop's ship status panel, the headset's
 * instrument panel): which pieces are listed, and how each one stands.
 */

const zh = (key, params) => translate('zh', key, params);
const none = (names) => Object.fromEntries(names.map((name) => [name, 0]));
const pilot = ({ equipment = {}, spent = {}, effects = {} } = {}) => ({
    equipment: { ...none(EQUIPMENT_ORDER), ...equipment },
    spent: { ...none(EQUIPMENT_ORDER), ...spent },
    effects: { ...none(EQUIPMENT_EFFECTS), ...effects },
});
const states = (who) => describeLoadout(who).map(({ item, count, state, seconds }) => `${item}:${count}:${state}:${seconds}`);

test('a piece never carried is not listed; one that waits its turn is ready, in the usual order', () => {
    assert.deepEqual(describeLoadout(pilot()), []);
    assert.deepEqual(states(pilot({ equipment: { nanoCoating: 1, beacon: 2, overdrive: 1 } })), ['beacon:2:ready:null', 'overdrive:1:ready:null', 'nanoCoating:1:ready:null']);
});

test('a piece that is on shows its seconds - it has left the bag already', () => {
    const who = pilot({ equipment: { gravityShield: 1 }, spent: { gravityShield: 1, nanoCoating: 1 }, effects: { gravityShield: 12, nanoCoating: 7 } });
    assert.deepEqual(states(who), ['gravityShield:1:active:12', 'nanoCoating:0:active:7']);
    assert.equal(gearStateText(zh, describeLoadout(who)[1]), '7 秒');
});

test('a piece used up, with none left, is spent - until another is taken', () => {
    const gone = pilot({ spent: { beacon: 2, emergencyShield: 1, overdrive: 1 } });
    assert.deepEqual(states(gone), ['beacon:0:spent:null', 'emergencyShield:0:spent:null', 'overdrive:0:spent:null']);
    assert.equal(gearStateText(zh, describeLoadout(gone)[0]), '已用');
    assert.deepEqual(states(pilot({ equipment: { beacon: 1 }, spent: { beacon: 2 } })), ['beacon:1:ready:null']);
    // A host that says nothing about what is gone (an older build): what is carried still shows.
    assert.deepEqual(states({ equipment: { ...none(EQUIPMENT_ORDER), beacon: 1 }, effects: none(EQUIPMENT_EFFECTS) }), ['beacon:1:ready:null']);
});

test('memory metal: ready on a whole hull, counting down on a hurt one, at work, gone with the ship', () => {
    const metal = (effects, equipment = { memoryMetal: 1 }, spent = {}) => describeLoadout(pilot({ equipment, effects, spent }))[0];
    assert.deepEqual([metal({}).state, gearStateText(zh, metal({}))], [GEAR_STATE.READY, '']);
    assert.deepEqual([metal({ memoryMetal: 6 }).state, metal({ memoryMetal: 6 }).seconds, gearStateText(zh, metal({ memoryMetal: 6 }))], [GEAR_STATE.WAITING, 6, '6 秒后']);
    assert.deepEqual([metal({ memoryMetalMending: 1 }).state, metal({ memoryMetalMending: 1 }).seconds, gearStateText(zh, metal({ memoryMetalMending: 1 }))], [GEAR_STATE.ACTIVE, null, '修复中']);
    assert.equal(metal({}, {}, { memoryMetal: 1 }).state, GEAR_STATE.SPENT);
});

test('the headset shows in the middle of the view only what runs out: never the memory metal', () => {
    assert.deepEqual([...HEAD_UP_EFFECTS], [EQUIPMENT.GRAVITY_SHIELD, EQUIPMENT.EMERGENCY_SHIELD, EQUIPMENT.NANO_COATING]);
    assert.ok(HEAD_UP_EFFECTS.every((effect) => EQUIPMENT_EFFECTS.includes(effect)));
});

test('the headset\'s chips: short name, how many, what it is doing - and when the row is short, what is on stays', () => {
    const who = pilot({
        equipment: { beacon: 2, memoryMetal: 1, overdrive: 1 }, spent: { emergencyShield: 1, nanoCoating: 1 }, effects: { nanoCoating: 8, memoryMetal: 4 },
    });
    const loadout = describeLoadout(who);
    assert.deepEqual(loadout.map((entry) => gearChipText(zh, entry)), ['信标 ×2', '应急盾', '超载芯片', '记忆金属 4 秒后', '隐身涂层 8 秒']);

    const measure = (text) => text.length * 10;
    const wide = fitGearChips(loadout, zh, [1000], measure);
    assert.deepEqual(wide.map((chip) => chip.entry.item), ['nanoCoating', 'memoryMetal', 'beacon', 'overdrive', 'emergencyShield'], 'on, about to be, waiting, gone');
    assert.ok(wide.every((chip) => chip.row === 0 && chip.width > measure(chip.text)));
    assert.ok(wide.every((chip, index) => index === 0 || chip.left >= wide[index - 1].left + wide[index - 1].width + 4), 'side by side, apart');

    // Two rows: what does not fit the first goes on in the second.
    const two = fitGearChips(loadout, zh, [210, 400], measure);
    assert.deepEqual(two.map((chip) => `${chip.entry.item}:${chip.row}`), ['nanoCoating:0', 'memoryMetal:0', 'beacon:1', 'overdrive:1', 'emergencyShield:1']);
    assert.equal(two[2].left, 0, 'a new row starts at its left edge');
    for (const [row, width] of [[0, 210], [1, 400]]) assert.ok(two.filter((chip) => chip.row === row).every((chip) => chip.left + chip.width <= width));

    // No room for everything: what is gone gives way first, what is on stays.
    const narrow = fitGearChips(loadout, zh, [210, 130], measure);
    assert.deepEqual(narrow.map((chip) => chip.entry.item).slice(0, 2), ['nanoCoating', 'memoryMetal']);
    assert.ok(!narrow.some((chip) => chip.entry.item === 'emergencyShield'));
    assert.ok(narrow.every((chip) => chip.left + chip.width <= [210, 130][chip.row]));
    assert.deepEqual(fitGearChips(loadout, zh, [10], measure), [], 'and a row too narrow for anything shows nothing');
});

test('every piece has a short name in both languages', () => {
    for (const locale of ['zh', 'en']) {
        for (const item of EQUIPMENT_ORDER) {
            const key = `mp.equipment.${item}.short`;
            assert.notEqual(translate(locale, key), key, `${locale}: ${item}`);
        }
    }
});
