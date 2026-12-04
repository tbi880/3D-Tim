"""
The pirates' ships of "Echoes of Dawn": the raiding party a pirate pilot calls in a multiplayer
match (src/game/config/battleRoyale.js `raid`) - the Jackal cutter and the Marauder battleship.
build_models.py lists them in its MODELS table and builds them like every other model:

    blender -b -P tools/game-models/build_models.py -- jackal marauder

Nothing here was drawn to be handsome. The pirates build nothing: a Jackal is a racing frame
with a gun pod and a tank strapped to it, and the Marauder is a bulk ore hauler - a spine, a hold
of container racks, a block of engines - with armour hung on its bow, guns bolted wherever
there was deck to bolt them to, and a boarding collar where a hauler has its mooring ring.
Dark iron and rust, lit in the pirates' amber.

Axes are the game's, as in build_models.py: +X starboard, +Y up, nose towards -Z.
"""
import math

import shipforge as sf
from shipforge import ACCENT, DARK, GLOW, HULL, PANEL, SPINE_STARBOARD, SPINE_UP


def pirate_palette():
    """Pirates: old iron and rust-red primer, hazard orange, lit in amber."""
    return sf.palette(
        hull="#6a5d52", panel="#33302f", accent="#b5551c", glow="#ffae42", window="#ffd9a0",
        hull_metallic=0.55, hull_roughness=1.3,
    )


def _strut(b, x_start, x_end, z, y_start, y_end, chord, thickness, mat=HULL, steps=2, mirror=True):
    """A flat pylon running sideways from x_start to x_end. Returns its faces."""
    return b.loft([
        dict(z=x_start, x=-z, y=y_start, w=chord, h=thickness, p=3.0),
        dict(z=x_end, x=-z, y=y_end, w=chord * 0.8, h=thickness * 0.8, p=3.0),
    ], segments=6, steps=steps, mat=mat, mirror=mirror, matrix=SPINE_STARBOARD)


def _tower(b, x, y_base, z, height, half_width, half_depth, taper=0.7, mat=HULL, steps=3, segments=8):
    """A block rising from (x, y_base, z); `taper` is the top size relative to the base. Returns its faces."""
    return b.loft([
        dict(z=y_base, x=x, y=-z, w=half_width, h=half_depth, p=5.0),
        dict(z=y_base + height, x=x, y=-z, w=half_width * taper, h=half_depth * taper, p=5.0),
    ], segments=segments, steps=steps, mat=mat, matrix=SPINE_UP)


def build_jackal(b):
    """
    Pirate cutter (17 m): a narrow racing frame between two gun booms that reach past its nose,
    a drop tank slung under it, one big engine and two small ones that do not match.
    """
    body = b.loft([
        dict(z=-6.2, w=0.22, h=0.18, y=0.1),
        dict(z=-3.6, w=0.85, h=0.62, y=0.12, p=2.4),
        dict(z=0.5, w=1.15, h=0.9, y=0.15, p=3.0),
        dict(z=4.6, w=1.0, h=0.95, y=0.2, p=3.2),
        dict(z=6.6, w=0.8, h=0.8, y=0.2, p=3.0),
    ], segments=8, steps=3)
    # The gun booms: square beams outboard, each ending in a cannon.
    booms = b.loft([
        dict(z=-7.2, x=2.7, w=0.16, h=0.16, y=-0.25, p=4.0),
        dict(z=-3.0, x=2.75, w=0.34, h=0.3, y=-0.25, p=4.0),
        dict(z=3.2, x=2.6, w=0.42, h=0.36, y=-0.2, p=4.0),
        dict(z=5.2, x=2.4, w=0.3, h=0.3, y=-0.15, p=3.5),
    ], segments=6, steps=2, mat=PANEL, mirror=True)
    pylons = _strut(b, 0.9, 2.5, 1.2, 0.0, -0.2, 1.3, 0.13, mat=HULL)
    fin = b.loft([dict(z=2.6, y=1.0, w=0.09, h=0.2), dict(z=6.4, y=2.0, w=0.07, h=0.95, p=3.0)], segments=4, mat=PANEL)
    b.detail(body + booms + pylons, plate_height=0.055, machinery=0.1, windows=0.0, recess=0.12, panels=0.35)
    b.paint(booms, ACCENT, lambda x, y, z: z > 2.6)
    b.paint(fin, ACCENT, lambda x, y, z: y > 1.9)
    b.tube((2.7, -0.25, -7.2), (2.7, -0.25, -8.9), 0.11, 0.09, 6, DARK, mirror=True)
    # The drop tank, strapped on under the keel.
    b.tube((0, -1.25, -2.4), (0, -1.25, 3.0), 0.52, 0.52, 8, HULL, (PANEL, PANEL))
    b.ball((0, -1.25, -2.4), 0.52, HULL, 1)
    for z in (-1.2, 1.8):
        b.box((0, -0.82, z), (1.1, 0.5, 0.16), ACCENT, bevel=0.02)
    b.light_strip((0.55, 0.92, -2.2), (0.75, 1.0, 0.4), 0.06, mirror=True)
    b.engine((0, 0.25, 7.6), 0.82)
    b.engine((2.45, -0.15, 5.9), 0.36, mirror=True)


def build_marauder(b):
    """
    Pirate battleship (1200 m: more than twice a cruiser's length, a little short of the Federation's
    flagship). From the bow: the boarding collar on a ram of hung armour; the
    fore hull with its gun decks; the hold - a bare spine carrying three bays of containers a
    side, fuel spheres under it, gantries over it; the engine block with the bridge tower on
    its back, four main engines and two radiators that stand out from its flanks.
    One unit is 18.75 metres.
    """
    # ---- The ram and the fore hull -------------------------------------------------------
    fore = b.loft([
        dict(z=-31.0, w=2.6, h=2.2, y=-0.2, p=5.0),
        dict(z=-28.5, w=4.3, h=3.5, y=-0.3, p=5.0),
        dict(z=-22.0, w=5.1, h=4.2, y=-0.4, p=4.6),
        dict(z=-14.0, w=4.9, h=4.1, y=-0.4, p=4.4),
        dict(z=-9.5, w=3.4, h=3.3, y=-0.4, p=4.0),
    ], segments=18, steps=5, cap_mat=PANEL)
    # Armour hung on the bow: two slabs a side, standing off the hull on their brackets.
    for y, tilt in ((1.5, 0.12), (-2.3, -0.12)):
        b.box((4.9, y, -24.5), (0.5, 3.0, 8.5), PANEL, rot=(0.0, 0.07, tilt), mirror=True, bevel=0.12)
        for z in (-27.5, -24.5, -21.5):
            b.box((4.55, y, z), (0.5, 0.4, 0.4), DARK, mirror=True, bevel=0.04)
    # The boarding collar: a mooring ring with its tube, and the grapple arms round it.
    b.tube((0, -0.2, -31.0), (0, -0.2, -32.0), 1.5, 1.35, 12, PANEL, (DARK, DARK))
    b.ring((0, -0.2, -32.0), 1.45, 0.2, HULL, 28, axis="z")
    b.ring((0, -0.2, -31.3), 1.75, 0.14, ACCENT, 28, axis="z")
    for angle in (0.6, 2.2, 3.75, 5.3):
        x, y = 2.1 * math.cos(angle), -0.2 + 1.75 * math.sin(angle)
        b.tube((x, y, -30.6), (x * 0.92, -0.2 + (y + 0.2) * 0.92, -32.0), 0.16, 0.1, 6, DARK)

    # ---- The hold: a spine, and what hangs on it -----------------------------------------
    spine = b.loft([
        dict(z=-9.5, w=2.3, h=2.7, y=-0.4, p=5.0),
        dict(z=12.5, w=2.3, h=2.7, y=-0.4, p=5.0),
    ], segments=12, steps=6, mat=PANEL)
    # Three bays of containers a side: no two the same height, some repainted, one bay half empty.
    bays = []
    for index, z in enumerate((-6.0, 1.2, 8.4)):
        tall = (4.0, 4.6, 3.6)[index]
        bays += b.box((5.35, -0.5, z), (5.6, tall, 6.2), (HULL, ACCENT, HULL)[index], mirror=True, bevel=0.14)
        # The racks they stand in: uprights at the corners, a beam over them.
        for dz in (-3.25, 3.25):
            b.box((8.2, -0.5, z + dz), (0.3, 5.6, 0.3), DARK, mirror=True, bevel=0.03)
            b.box((2.6, -0.5, z + dz), (0.3, 5.6, 0.3), DARK, mirror=True, bevel=0.03)
        b.box((5.4, 2.45, z), (6.0, 0.28, 0.5), DARK, mirror=True, bevel=0.03)
        # Container doors: a row of lit seams on the outboard face.
        for dy in (-1.0, 0.6):
            b.light_strip((8.18, -0.5 + dy, z - 2.4), (8.18, -0.5 + dy, z + 2.4), 0.035, mirror=True)
    # The gantries that run the length of the hold, over and under the racks.
    for y in (2.75, -3.6):
        b.tube((7.9, y, -9.4), (7.9, y, 12.4), 0.2, 0.2, 6, DARK, mirror=True)
        b.tube((2.9, y, -9.4), (2.9, y, 12.4), 0.2, 0.2, 6, DARK, mirror=True)
    # Fuel spheres slung under the spine.
    for z in (-6.5, -2.9, 0.7, 4.3, 7.9):
        b.ball((0, -4.3, z), 1.55, HULL, 2)
        b.ring((0, -4.3, z), 1.57, 0.09, DARK, 20, axis="z")
    b.tube((0, -4.3, -8.4), (0, -4.3, 10.2), 0.3, 0.3, 6, DARK)

    # ---- The engine block and the bridge -------------------------------------------------
    aft = b.loft([
        dict(z=12.5, w=3.6, h=3.6, y=-0.2, p=4.4),
        dict(z=15.5, w=6.2, h=5.2, y=0.0, p=4.8),
        dict(z=26.0, w=6.7, h=5.7, y=0.0, p=4.8),
        dict(z=30.0, w=5.9, h=5.0, y=0.0, p=4.4),
    ], segments=18, steps=5, cap_mat=PANEL)
    bridge = _tower(b, 0, 5.3, 17.0, 5.2, 2.3, 4.6, taper=0.72, steps=3, segments=10)
    mast = _tower(b, 0, 10.4, 18.6, 2.4, 0.42, 0.6, taper=0.35, mat=PANEL, steps=2)
    # A second, lower deckhouse forward of it: where the guns' crews live.
    deckhouse = _tower(b, 0, 3.6, -17.5, 1.9, 2.6, 4.2, taper=0.8, mat=PANEL, steps=2, segments=10)
    b.detail(fore + aft, plate_height=0.36, machinery=0.2, windows=0.07, recess=0.14, panels=0.4)
    b.detail(bridge + deckhouse, plate_height=0.3, machinery=0.16, windows=0.16, recess=0.08, panels=0.25)
    b.detail(spine + mast, plate_height=0.3, machinery=0.26, windows=0.0, recess=0.2, panels=0.2)
    b.detail(bays, plate_height=0.3, machinery=0.05, windows=0.0, recess=0.06, panels=0.3)
    # Hazard paint: the ram's edge, a band round the fore hull, the engine block's rim.
    b.paint(fore, ACCENT, lambda x, y, z: z < -29.4)
    b.paint(fore, ACCENT, lambda x, y, z: -13.2 < z < -11.6)
    b.paint(aft, ACCENT, lambda x, y, z: z > 28.6)
    # Radiators: two great panels a side, standing off the engine block on booms: dark plate, with
    # the heat pipes that feed them showing as dull lines of light.
    for y, tilt in ((2.4, 0.5), (-2.4, -0.5)):
        b.box((10.4, y * 1.7, 21.5), (6.4, 0.16, 8.6), PANEL, rot=(0.0, 0.0, tilt), mirror=True, bevel=0.03)
        lift = 0.13 if y > 0 else -0.13
        for along in (-0.36, -0.12, 0.12, 0.36):
            # (A pipe runs the panel's length; the panel is tilted about the ship's long axis.)
            dx, dy = along * 6.4 * math.cos(tilt), along * 6.4 * math.sin(tilt)
            b.light_strip((10.4 + dx, y * 1.7 + dy + lift, 17.6), (10.4 + dx, y * 1.7 + dy + lift, 25.4), 0.045, mirror=True)
        b.tube((6.4, y * 0.9, 21.5), (8.0, y * 1.3, 21.5), 0.24, 0.2, 6, DARK, mirror=True)
    # Antennae and a dish on the bridge.
    b.tube((1.4, 10.5, 15.0), (2.6, 13.4, 14.2), 0.08, 0.03, 5, DARK)
    b.tube((-1.2, 10.5, 19.5), (-1.6, 12.6, 20.4), 0.07, 0.03, 5, DARK)
    b.tube((0, 9.2, 13.4), (0, 9.9, 12.4), 0.9, 0.12, 10, PANEL, (DARK, DARK))
    # Running lights down the flanks of the fore hull and the engine block.
    b.light_strip((5.12, 0.9, -27.0), (5.02, 0.9, -15.0), 0.07, mirror=True)
    b.light_strip((6.55, 2.2, 16.5), (6.8, 2.3, 25.5), 0.08, mirror=True)
    b.light_strip((2.05, 8.4, 14.2), (2.05, 8.4, 19.6), 0.06, mirror=True)

    # ---- Guns: wherever there was deck to bolt them to -----------------------------------
    for z in (-25.5, -20.5):
        b.turret((2.6, 3.72, z), 0.78, mirror=True)
    b.turret((0, 5.5, -17.0), 0.9)
    b.turret((0, -4.65, -20.0), 0.85, up=-1)
    for z in (-3.0, 5.0):
        b.turret((0, 2.3, z), 0.7)
    b.turret((3.4, 5.25, 24.5), 0.8, mirror=True)
    b.turret((0, -5.75, 22.0), 0.9, up=-1)
    # One more on each flank of the hold, on a sponson between the racks: a ball mount with twin barrels
    # looking straight out (the game fires the hull's gun turrets from these: shipClasses.js `gunMounts`).
    for side in (1, -1):
        b.ball((side * 8.75, -0.5, 1.2), 0.8, PANEL, 1)
        b.box((side * 8.3, -0.5, 1.2), (0.9, 1.5, 1.5), DARK, bevel=0.08)
    for dz in (-0.28, 0.28):
        b.tube((9.2, -0.5, 1.2 + dz), (10.5, -0.5, 1.2 + dz), 0.13, 0.11, 6, DARK, mirror=True)
    # The beam projector on the ram's upper lip, and the torpedo tubes in its chin.
    b.tube((0, 2.95, -28.6), (0, 3.1, -31.2), 0.5, 0.36, 8, PANEL, (GLOW, DARK))
    for x in (1.1, 2.3):
        b.tube((x, -2.9, -28.8), (x, -2.9, -30.2), 0.34, 0.34, 8, DARK, (DARK, DARK), mirror=True)

    # ---- Engines: four mains, two wing engines on the radiator booms ---------------------
    for x, y in ((2.7, 2.2), (2.7, -2.2)):
        b.engine((x, y, 32.0), 2.05, mirror=True)
    b.engine((0, 0, 31.6), 1.2)
    b.mark("dock", (0, -0.2, -32.0))
