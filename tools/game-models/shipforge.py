"""
shipforge - a small hard-surface modelling kit on top of Blender's bmesh.

The game's ships are described in build_models.py as a handful of hull "lofts" (cross
sections along a spine) plus boxes, engines and turrets. This module turns those
descriptions into game-ready meshes:

  * hulls are skinned as smooth curves through their sections and shaded smooth, with
    face-weighted normals and chamfered box edges, so nothing reads as a faceted polygon;
  * fine surface detail (plating, seams, vents, rivets, windows) comes from the shared
    tiling textures made by make_textures.py - every face gets box-projected UVs measured
    in metres - while larger detail (machinery, pipes, masts) is scattered real geometry;
  * a ship of any size is then "dressed" (ShipBuilder.dress): its hulls are cut into armour
    plates that stand at different heights, so the plating is real at the distance a great
    ship is seen from; lit windows run in rows along its decks; it carries navigation lights;
  * faces that can never be seen (the buried halves of intersecting parts) are deleted;
  * ambient occlusion and the faction's colours are baked into vertex colours, with the wear
    a hull shows as a whole: dirt in drifts across it, soot round its engines.

The result is ONE mesh with at most two materials: "hull" (lit, textured, tinted by the
vertex colours) and "glow" (engines, light strips: unlit and bright). The game replaces
both with its own shared materials (scene/models/shipMaterials.js), so a whole fleet
renders with two shader programs and a couple of draw calls per ship.

Coordinates used by ship descriptions ("game space"): +X starboard, +Y up, nose towards -Z.
That is exactly what the exported GLB contains, so the game needs no per-model rotation.

Run with Blender's Python (`blender -b -P build_models.py`) or with the `bpy` pip module.
"""
import math
import random

import bpy  # must be imported before bmesh / mathutils when using the pip module
import bmesh  # noqa: I001
import numpy as np
from mathutils import Matrix, Vector
from mathutils.bvhtree import BVHTree

# Surface kinds a face can have. HULL..GROOVE are lit hull paint; GLOW, WINDOW and the navigation lights emit light.
HULL, PANEL, ACCENT, GLOW, DARK, WINDOW, GROOVE, NAV_PORT, NAV_STARBOARD, NAV_WHITE = range(10)
EMISSIVE_SLOTS = (GLOW, WINDOW, NAV_PORT, NAV_STARBOARD, NAV_WHITE)
# Navigation lights are the same on every ship, whoever built it: red to port, green to starboard, white aft and aloft.
NAV_COLOURS = {NAV_PORT: (1.0, 0.05, 0.03), NAV_STARBOARD: (0.05, 1.0, 0.25), NAV_WHITE: (0.9, 0.95, 1.0)}

# Ready-made `matrix` arguments for ShipBuilder.loft: run the spine upwards / sideways instead of aft.
SPINE_UP = Matrix.Rotation(-math.pi / 2, 4, "X")
SPINE_STARBOARD = Matrix.Rotation(math.pi / 2, 4, "Y")

# Game space -> Blender space (Blender is Z-up; its glTF exporter converts back).
GAME_TO_BLENDER = Matrix(((1, 0, 0, 0), (0, 0, -1, 0), (0, 1, 0, 0), (0, 0, 0, 1)))

# Edges sharper than this stay hard; anything gentler (hull curvature, chamfers) is smoothed.
SHARP_ANGLE = math.radians(58)


def hex_color(value):
    """'#rrggbb' -> linear RGB tuple (glTF stores colours in linear space)."""
    value = value.lstrip("#")
    srgb = [int(value[i:i + 2], 16) / 255 for i in (0, 2, 4)]
    return tuple(c / 12.92 if c <= 0.04045 else ((c + 0.055) / 1.055) ** 2.4 for c in srgb)


def palette(hull, panel, accent, glow, window, glow_strength=1.0, hull_metallic=0.75, hull_roughness=1.0):
    """
    One faction's colours. `glow_strength` dims the lamps (1 = full brightness, 0 = unpowered).
    The hull colours tint the shared plating texture; `hull_metallic`
    and `hull_roughness` scale that texture's metalness / roughness channels (pale hulls want
    a duller finish than dark ones, or the sun turns them into white glare).
    """
    hull_rgb = hex_color(hull)
    lit = glow_strength > 0
    return {
        "tints": {
            HULL: hull_rgb,
            PANEL: hex_color(panel),
            ACCENT: hex_color(accent),
            DARK: hex_color("#101216"),
            GROOVE: tuple(c * 0.3 for c in hull_rgb),
            # Unpowered ships (wrecks) keep their lamps as dark glass.
            GLOW: tuple(c * glow_strength for c in hex_color(glow)) if lit else hex_color("#0c0d10"),
            WINDOW: tuple(c * 0.8 * glow_strength for c in hex_color(window)) if lit else hex_color("#0c0d10"),
            **{slot: tuple(c * glow_strength for c in colour) if lit else hex_color("#0c0d10") for slot, colour in NAV_COLOURS.items()},
        },
        "lit": lit,
        "metallic": hull_metallic,
        "roughness": hull_roughness,
    }


def superellipse(angle, half_width, half_height, power):
    """Point on a rounded-rectangle cross section; power 2 = ellipse, higher = boxier, 1 = diamond."""
    c, s = math.cos(angle), math.sin(angle)
    exponent = 2.0 / power
    return (
        half_width * math.copysign(abs(c) ** exponent, c),
        half_height * math.copysign(abs(s) ** exponent, s),
    )


def monotone_curve(knots, values):
    """
    Smooth interpolation through (knot, value) pairs that never overshoots (Fritsch-Carlson),
    so a hull that narrows towards the nose cannot bulge or turn inside out between sections.
    Returns a function of the knot coordinate.
    """
    count = len(knots)
    spans = [knots[i + 1] - knots[i] for i in range(count - 1)]
    slopes = [(values[i + 1] - values[i]) / spans[i] for i in range(count - 1)]
    tangents = [slopes[0]] + [
        0.0 if slopes[i - 1] * slopes[i] <= 0 else (slopes[i - 1] + slopes[i]) / 2 for i in range(1, count - 1)
    ] + [slopes[-1]]
    for i in range(count - 1):
        if slopes[i] == 0:
            tangents[i] = tangents[i + 1] = 0.0
            continue
        a, b = tangents[i] / slopes[i], tangents[i + 1] / slopes[i]
        length = a * a + b * b
        if length > 9:
            factor = 3 / math.sqrt(length)
            tangents[i], tangents[i + 1] = factor * a * slopes[i], factor * b * slopes[i]

    def evaluate(span_index, t):
        h = spans[span_index]
        t2, t3 = t * t, t * t * t
        return ((2 * t3 - 3 * t2 + 1) * values[span_index] + (t3 - 2 * t2 + t) * h * tangents[span_index]
                + (-2 * t3 + 3 * t2) * values[span_index + 1] + (t3 - t2) * h * tangents[span_index + 1])

    return evaluate


class ShipBuilder:
    """Accumulates geometry for one model. All positions are in game space."""

    def __init__(self, name, seed=1):
        self.name = name
        self.rng_seed = seed
        self.rng = random.Random(seed)
        self.bm = bmesh.new()
        self.uv_layer = self.bm.loops.layers.uv.new("UVMap")
        self.window_layer = self.bm.faces.layers.int.new("window")
        # How much lighter or darker than its paint a face is (0: as painted), see `dress`.
        self.tone_layer = self.bm.faces.layers.float.new("tone")
        # Where a face of a loft lies in it: the loft's number (0: not a loft's side), its ring and its place round the ring.
        self.loft_layer = self.bm.faces.layers.int.new("loft")
        self.ring_layer = self.bm.faces.layers.int.new("ring")
        self.around_layer = self.bm.faces.layers.int.new("around")
        # Which armour plate a face is part of (0: none), see `dress`.
        self.plate_layer = self.bm.faces.layers.int.new("plate")
        self.plate_count = 0
        self.lofts = {}  # loft number -> (pattern number shared by mirrored copies, faces round a ring)
        self.detailed = []  # (faces, plate_height) of every `detail` call, for `dress`
        self.reference = None  # the bounds the model is measured by (set when dressing starts)
        self.engines = []  # [x, y, z, radius] of every engine exhaust, for in-game plumes
        self.markers = {}  # named points (mount positions) reported in the manifest
        # Metres per unit, for a model drawn to a fixed scale; None for one sized by its length.
        self.unit = None

    # ---- Primitives -------------------------------------------------------------------

    def loft(self, sections, segments=12, mat=HULL, steps=1, mirror=False, cap_mat=None, matrix=None):
        """
        Skins a hull through cross sections.

        Each section is a dict: z (along the spine), w / h (half width / height), and
        optionally x / y (centre offset), p (boxiness, default 2.6), roll (radians) and
        mat (paint for the stretch from this section to the next, overriding `mat`).
        The skin is a smooth curve through the sections, not straight lines between them.
        `segments` and `steps` set how finely it is tessellated around and along the spine
        (both are doubled internally; think of them as "how detailed", not exact counts).
        With `mirror`, a second copy is built on the other side of the centre line.
        `matrix` re-orients the whole loft (see SPINE_UP / SPINE_STARBOARD), e.g. for towers.
        Returns the side faces (candidates for detailing).
        """
        around = max(12, segments * 2)
        keys = ("z", "w", "h", "x", "y", "p", "roll")
        defaults = {"x": 0.0, "y": 0.0, "p": 2.6, "roll": 0.0}
        columns = {key: [section.get(key, defaults.get(key, 0.0)) for section in sections] for key in keys}
        rings = []
        if len(sections) == 2:
            # A straight part needs no rings in between.
            rings = [{key: columns[key][i] for key in keys} for i in (0, 1)]
            ring_mats = [sections[0].get("mat", mat)]
        else:
            # Knots: distance along the spine (kept strictly increasing for stacked sections).
            knots = [0.0]
            for i in range(1, len(sections)):
                knots.append(knots[-1] + max(abs(columns["z"][i] - columns["z"][i - 1]), 1e-4))
            curves = {key: monotone_curve(knots, columns[key]) for key in keys}
            per_span = max(4, min(10, steps * 2))
            ring_mats = []
            for span in range(len(sections) - 1):
                for step in range(per_span):
                    rings.append({key: curves[key](span, step / per_span) for key in keys})
                    ring_mats.append(sections[span].get("mat", mat))
            rings.append({key: columns[key][-1] for key in keys})

        faces = []
        for side in ((1, -1) if mirror else (1,)):
            loops = []
            for section in rings:
                loop = []
                for i in range(around):
                    # Half-step offset puts flat faces (not edges) on top, bottom and sides.
                    angle = (i + 0.5) / around * math.tau
                    px, py = superellipse(angle, max(section["w"], 1e-3), max(section["h"], 1e-3), section["p"])
                    roll = section["roll"]
                    if roll:
                        px, py = px * math.cos(roll) - py * math.sin(roll), px * math.sin(roll) + py * math.cos(roll)
                    point = Vector((px + section["x"], py + section["y"], section["z"]))
                    if matrix is not None:
                        point = matrix @ point
                    point.x *= side
                    loop.append(self.bm.verts.new(point))
                loops.append(loop)
            flip = side < 0
            number = len(self.lofts) + 1
            self.lofts[number] = (number if side > 0 else number - 1, around)
            for ring, ((a, b), ring_mat) in enumerate(zip(zip(loops, loops[1:]), ring_mats)):
                for i in range(around):
                    j = (i + 1) % around
                    quad = (a[i], a[j], b[j], b[i]) if not flip else (a[j], a[i], b[i], b[j])
                    face = self._face(quad, ring_mat)
                    face[self.loft_layer], face[self.ring_layer], face[self.around_layer] = number, ring, i
                    faces.append(face)
            cap = mat if cap_mat is None else cap_mat
            self._face(loops[0] if flip else loops[0][::-1], cap)
            self._face(loops[-1][::-1] if flip else loops[-1], cap)
        return faces

    def box(self, centre, size, mat=HULL, rot=(0.0, 0.0, 0.0), mirror=False, bevel=None):
        """
        Axis-aligned (optionally rotated, XYZ euler) box with chamfered edges. `bevel` is the
        chamfer width (default: a small fraction of the box; 0 for none). Returns its faces.
        """
        faces = []
        if bevel is None:
            bevel = min(size) * 0.09
        for side in ((1, -1) if mirror else (1,)):
            rotation = Matrix.Rotation(rot[2] * side, 4, "Z") @ Matrix.Rotation(rot[1] * side, 4, "Y") @ Matrix.Rotation(rot[0], 4, "X")
            transform = Matrix.Translation((centre[0] * side, centre[1], centre[2])) @ rotation
            faces.extend(self._cuboid(transform, size, mat, bevel))
        return faces

    def _cuboid(self, transform, size, mat, bevel):
        first_new = len(self.bm.faces)
        created = bmesh.ops.create_cube(self.bm, size=1.0)
        verts = created["verts"]
        bmesh.ops.scale(self.bm, verts=verts, vec=size)
        bmesh.ops.transform(self.bm, verts=verts, matrix=transform)
        if bevel > 0:
            edges = list({edge for vert in verts for edge in vert.link_edges})
            bmesh.ops.bevel(self.bm, geom=edges, offset=bevel, offset_type="OFFSET", segments=1, profile=0.5, affect="EDGES")
        self.bm.faces.ensure_lookup_table()
        faces = self.bm.faces[first_new:]
        for face in faces:
            face.material_index = mat
        return list(faces)

    def tube(self, start, end, radius_start, radius_end, segments=10, mat=HULL, cap_mats=(None, None), mirror=False,
             capped=True, inward=False):
        """
        Cylinder / cone between two points. `capped=False` leaves the ends open and
        `inward=True` makes the wall face its own axis - together they build the inside of
        a hollow part such as an engine bell. Returns its side faces.
        """
        faces = []
        segments = segments if segments <= 6 else max(16, segments * 2)
        for side in ((1, -1) if mirror else (1,)):
            p0 = Vector((start[0] * side, start[1], start[2]))
            p1 = Vector((end[0] * side, end[1], end[2]))
            axis = (p1 - p0).normalized()
            helper = Vector((0, 1, 0)) if abs(axis.y) < 0.9 else Vector((1, 0, 0))
            u = axis.cross(helper).normalized()
            v = axis.cross(u)
            rings = []
            for point, radius in ((p0, radius_start), (p1, radius_end)):
                rings.append([self.bm.verts.new(point + (u * math.cos(a) + v * math.sin(a)) * radius)
                              for a in (i / segments * math.tau for i in range(segments))])
            for i in range(segments):
                j = (i + 1) % segments
                quad = (rings[0][i], rings[0][j], rings[1][j], rings[1][i])
                faces.append(self._face(quad[::-1] if inward else quad, mat))
            if capped:
                self._face(rings[0][::-1], mat if cap_mats[0] is None else cap_mats[0])
                self._face(rings[1], mat if cap_mats[1] is None else cap_mats[1])
        return faces

    def ball(self, centre, radius, mat=GLOW, subdivisions=2):
        """A sphere (emitters, reactor cores, domes). Returns its faces."""
        created = bmesh.ops.create_icosphere(self.bm, subdivisions=subdivisions + 1, radius=radius)
        bmesh.ops.translate(self.bm, verts=created["verts"], vec=centre)
        faces = list({f for v in created["verts"] for f in v.link_faces})
        for face in faces:
            face.material_index = mat
        return faces

    def ring(self, centre, radius, thickness, mat=HULL, segments=32, axis="z"):
        """A torus around `axis` ('x', 'y' or 'z'). Returns its faces."""
        tube_segments = 10
        segments = max(48, segments)
        rings = []
        for i in range(segments):
            a = i / segments * math.tau
            loop = []
            for j in range(tube_segments):
                b = (j + 0.5) / tube_segments * math.tau
                r = radius + thickness * math.cos(b)
                local = Vector((r * math.cos(a), r * math.sin(a), thickness * math.sin(b)))
                if axis == "y":
                    local = Vector((local.x, local.z, local.y))
                elif axis == "x":
                    local = Vector((local.z, local.x, local.y))
                loop.append(self.bm.verts.new(local + Vector(centre)))
            rings.append(loop)
        faces = []
        for i in range(segments):
            a, b = rings[i], rings[(i + 1) % segments]
            core = sum((vert.co for vert in a + b), Vector()) / (2 * tube_segments)
            for j in range(tube_segments):
                k = (j + 1) % tube_segments
                face = self._face((a[j], a[k], b[k], b[j]), mat)
                face.normal_update()
                # Whatever the axis, the skin must face away from the middle of the tube.
                if face.normal.dot(face.calc_center_median() - core) < 0:
                    face.normal_flip()
                faces.append(face)
        return faces

    def _face(self, verts, mat):
        face = self.bm.faces.new(verts)
        face.material_index = mat
        return face

    # ---- Parts ------------------------------------------------------------------------

    def engine(self, position, radius, length=None, mirror=False):
        """A bell nozzle pointing aft (+Z) with a glowing throat. Records the exhaust position."""
        length = length or radius * 1.6
        for side in ((1, -1) if mirror else (1,)):
            x, y, z = position[0] * side, position[1], position[2]
            throat = z - length * 0.5
            # Housing, then a hollow bell: outer skin, inner wall and a lip joining them.
            self.tube((x, y, z - length), (x, y, throat), radius * 0.6, radius * 0.74, 12, PANEL)
            self.tube((x, y, throat), (x, y, z), radius * 0.76, radius, 12, DARK, capped=False)
            self.tube((x, y, throat), (x, y, z), radius * 0.66, radius * 0.9, 12, DARK, capped=False, inward=True)
            self.ring((x, y, z), radius * 0.95, radius * 0.055, PANEL, 24, axis="z")
            self.ring((x, y, throat), radius * 0.76, radius * 0.06, HULL, 24, axis="z")
            # The throat glows.
            self.tube((x, y, throat - radius * 0.05), (x, y, throat + radius * 0.04), radius * 0.68, radius * 0.68, 12, GLOW, (GLOW, GLOW))
            self.engines.append([round(x, 3), round(y, 3), round(z, 3), round(radius, 3)])

    def turret(self, position, size, up=1, mirror=False):
        """A squat turret with twin barrels; `up` is +1 for dorsal, -1 for ventral."""
        for side in ((1, -1) if mirror else (1,)):
            x, y, z = position[0] * side, position[1], position[2]
            self.tube((x, y, z), (x, y + up * size * 0.45, z), size * 1.05, size * 0.9, 10, PANEL)
            self.box((x, y + up * size * 0.78, z - size * 0.15), (size * 1.35, size * 0.6, size * 1.7), HULL, bevel=size * 0.14)
            self.box((x, y + up * size * 0.78, z + size * 0.8), (size * 0.8, size * 0.42, size * 0.5), PANEL, bevel=size * 0.06)
            for offset in (-0.32, 0.32):
                bx, by = x + offset * size, y + up * size * 0.78
                self.tube((bx, by, z - size * 0.9), (bx, by, z - size * 1.5), size * 0.17, size * 0.17, 8, PANEL)
                self.tube((bx, by, z - size * 1.5), (bx, by, z - size * 2.6), size * 0.11, size * 0.1, 8, DARK)

    def mark(self, name, position):
        """Names a point on the model (e.g. where a module is mounted); it is written to the manifest."""
        self.markers[name] = list(position)

    def light_strip(self, start, end, width, mat=GLOW, mirror=False):
        """A thin emissive bar between two points (trench lights, running lights)."""
        self.tube(start, end, width, width, 4, mat, (mat, mat), mirror=mirror)

    # ---- Surface detail ---------------------------------------------------------------

    def detail(self, faces, plate_height, panels=0.25, machinery=0.14, windows=0.05, recess=0.08, min_size=None):
        """
        Dresses plain hull faces.

        The plating itself comes from the texture; this decides what varies across the hull:
        `panels` is the share repainted in the secondary colour and `recess` the share of
        dark service panels (both in coherent blocks, not face by face), `windows` the share
        that shows the texture's lit window rows - in decks: long level bands on the faces
        that look out sideways, never a patch on the roof - and `machinery` how densely real
        geometry (blocks, pipes, masts) is scattered. `plate_height` is the size reference for
        that geometry - about 1% of the ship's length.
        """
        rng = self.rng
        faces = [f for f in faces if f.is_valid and (min_size is None or math.sqrt(f.calc_area()) >= min_size)]
        if not faces:
            return
        block = plate_height * 22
        offsets = [rng.uniform(0, 1000) for _ in range(3)]

        def block_roll(centre, stretch, salt):
            # Blocks are long along the hull (z) so colour breaks follow the ship's lines.
            key = (math.floor((abs(centre.x) + offsets[0]) / block), math.floor((centre.y + offsets[1]) / block),
                   math.floor((centre.z + offsets[2]) / (block * stretch)), salt)
            return random.Random(hash(key)).random()

        for face in faces:
            centre = face.calc_center_median()
            roll = block_roll(centre, 2.5, 1)
            if roll < recess * 0.5:
                face.material_index = DARK
            elif roll < recess * 0.5 + panels * 0.7 and face.material_index == HULL:
                face.material_index = PANEL
            # Window decks: long level bands, on what faces outwards and not up or down.
            if windows > 0 and face.material_index != DARK and abs(face.normal.y) < 0.62:
                deck = math.floor((centre.y + offsets[1]) / (block * 0.3))
                run = math.floor((centre.z + centre.x * 0.37 + offsets[2]) / (block * 5.0))
                if random.Random(hash((deck, 3))).random() < min(0.8, windows * 4.0) and random.Random(hash((deck, run, 4))).random() < 0.8:
                    face[self.window_layer] = 1
        self.detailed.append((faces, plate_height))

        area = sum(f.calc_area() for f in faces)
        count = int(min(900, area / (plate_height * 9) ** 2 * machinery * 0.5))
        self.greebles(faces, count, plate_height * 5)

    def greebles(self, faces, count, size):
        """
        Scatters `count` pieces of machinery over the given faces, sitting on the surface and
        lined up with the hull: blocks, low housings, pipe runs and the odd mast.
        """
        rng = self.rng
        faces = [f for f in faces if f.is_valid and len(f.verts) == 4]
        if not faces or count <= 0:
            return
        weights = [f.calc_area() for f in faces]
        for face in rng.choices(faces, weights=weights, k=count):
            normal = face.normal.copy()
            corners = [v.co.copy() for v in face.verts]
            # A random point on the quad, and the direction of its longer side as "along".
            s, t = rng.random(), rng.random()
            point = (corners[0] * (1 - s) + corners[1] * s) * (1 - t) + (corners[3] * (1 - s) + corners[2] * s) * t
            along = corners[1] - corners[0] if (corners[1] - corners[0]).length > (corners[3] - corners[0]).length else corners[3] - corners[0]
            along = (along - normal * along.dot(normal)).normalized()
            across = normal.cross(along)
            basis = Matrix((
                (across.x, normal.x, along.x, 0), (across.y, normal.y, along.y, 0), (across.z, normal.z, along.z, 0), (0, 0, 0, 1),
            ))
            kind = rng.random()
            scale = size * rng.uniform(0.5, 1.6)
            mat = rng.choice((HULL, PANEL, PANEL, DARK))
            if kind < 0.5:
                # Block housing (half sunk so its base is hidden).
                dims = (scale * rng.uniform(0.5, 1.4), scale * rng.uniform(0.25, 0.7), scale * rng.uniform(0.7, 2.4))
                self._cuboid(Matrix.Translation(point + normal * dims[1] * 0.3) @ basis, dims, mat, min(dims) * 0.16)
            elif kind < 0.75:
                # Pipe run along the hull.
                half = along * scale * rng.uniform(1.2, 3.2)
                lift = normal * scale * 0.14
                self.tube(tuple(point - half + lift), tuple(point + half + lift), scale * 0.13, scale * 0.13, 8, mat)
            elif kind < 0.93:
                # Low round housing.
                self.tube(tuple(point - normal * scale * 0.1), tuple(point + normal * scale * 0.3), scale * 0.5, scale * 0.38, 8, mat)
            else:
                # Short mast.
                self.tube(tuple(point), tuple(point + normal * scale * rng.uniform(1.0, 2.2)), scale * 0.07, scale * 0.03, 6, DARK)

    def paint(self, faces, mat, predicate=None):
        """Recolours faces (optionally only those whose centre passes `predicate(x, y, z)`)."""
        for face in faces:
            if not face.is_valid:
                continue
            centre = face.calc_center_median()
            if predicate is None or predicate(centre.x, centre.y, centre.z):
                face.material_index = mat

    # ---- Dressing ---------------------------------------------------------------------

    def dress(self, plates=None, lights="great"):
        """
        Finishes a model that a builder has described: armour plating cut into its hulls,
        and navigation lights. Called once, after the builder.

        Nothing here changes what the model measures: its size, its centre, and where its
        engines and mounts are, are taken as the builder left them (`reference`), and plating
        only ever goes inwards from the skin the builder drew - so what is tuned to the model
        elsewhere (hit boxes, the solid hulls ships fly round, mounts) still fits it. It draws
        no numbers from the builder's own random sequence either, so a builder that is left
        alone makes the same ship as before, however the dressing changes.

        `plates`: None for a hull too small to show plating (a fighter), or a dict -
        `across` / `along`: about how many of a loft's faces a plate takes round the hull and along it;
        `seam`: the width of the slope between two plates and `step`: how far one level of
        plating lies under the next, both as multiples of the `plate_height` its `detail` call gave.
        `lights`: "great" or "small" for navigation lights (a small craft's are plain: a few
        triangles each), None for none (a part of something else, a wreck).
        """
        self.reference = self.bounds()
        if plates:
            for faces, plate_height in self.detailed:
                self._plate(faces, plate_height, **plates)
        if lights:
            self._navigation_lights(round_ones=lights == "great")

    def _plate(self, faces, plate_height, across=5, along=3, seam=0.4, step=0.3):
        """Cuts the lofts among `faces` into armour plates lying at three heights, the highest the skin as drawn."""
        width, drop = plate_height * seam, plate_height * step
        loft, ring_of, around_of, tone = self.loft_layer, self.ring_layer, self.around_layer, self.tone_layer

        def roll(*key):
            return random.Random(hash(key)).random()

        # Which plate each face belongs to. A face too small to take a seam is left as it is.
        plate_of = {}
        for face in faces:
            if not face.is_valid or len(face.verts) != 4 or face[loft] == 0:
                continue
            if min(edge.calc_length() for edge in face.edges) < width * 3.2:
                continue
            pattern, around = self.lofts[face[loft]]
            ring, i = face[ring_of], face[around_of]
            # Courses of plates run round the hull, two to four rings deep...
            course, start = 0, 0
            while True:
                depth = max(1, along + int(roll(pattern, course, 1) * 3) - 1)
                if ring < start + depth:
                    break
                start += depth
                course += 1
            # ...and the plates of a course are laid like bricks: every other course starts half a plate on. Port
            # and starboard are plated alike, and a plate may lie across the middle line, top or bottom.
            half = around // 2
            quarter = around // 4
            mirrored = quarter <= i < quarter + half
            t = ((half + quarter - 1 - i) if mirrored else (i + quarter)) % around
            span = max(2, across + int(roll(pattern, course, 2) * 3) - 1)
            column = (t + (span // 2 if course % 2 else 0)) // span
            last = (half - 1 + (span // 2 if course % 2 else 0)) // span
            side = 0 if (column == 0 and course % 2) or (column == last and (half + (span // 2 if course % 2 else 0)) % span) else (1 if mirrored else 2)
            plate_of[face] = (face[loft], course, column, side)
        if not plate_of:
            return

        members = {}
        for face, plate in plate_of.items():
            members.setdefault(plate, []).append(face)
        # (Each plate's number is written on its faces: cutting the seams makes most faces anew, and a
        # new face has what the old one had written on it, but is not the same object.)
        numbers = {}
        for plate, plate_faces in members.items():
            self.plate_count += 1
            numbers[self.plate_count] = plate
            for face in plate_faces:
                face[self.plate_layer] = self.plate_count

        # A plate is painted as one thing, and no two are quite the same shade. Dark service plates lie deepest.
        level = {}
        for plate, plate_faces in members.items():
            paints = [f.material_index for f in plate_faces if f.material_index in (HULL, PANEL, DARK)]
            if paints:
                paint = max(set(paints), key=paints.count)
                for face in plate_faces:
                    if face.material_index in (HULL, PANEL, DARK):
                        face.material_index = paint
            else:
                paint = None
            shade = (roll(plate, 5) - 0.5) * 0.16
            for face in plate_faces:
                face[tone] = shade
            pattern = self.lofts[plate[0]][0]
            level[plate] = 2 if paint == DARK else int(roll(pattern, plate[1], plate[2], 6) * 3)

        # The seams: every edge two plates share becomes a strip of its own...
        edges = [edge for edge in {edge for face in plate_of for edge in face.edges}
                 if len(edge.link_faces) == 2 and all(f in plate_of for f in edge.link_faces)
                 and plate_of[edge.link_faces[0]] != plate_of[edge.link_faces[1]]]
        if not edges:
            return
        strips = bmesh.ops.bevel(self.bm, geom=edges, offset=width, offset_type="OFFSET", segments=1, profile=0.5,
                                 affect="EDGES", clamp_overlap=True)["faces"]
        strip_set = set(strips)
        for face in strips:
            # (The dirt of a seam. A strip is nobody's loft face: it takes no windows and no second plating.)
            face[tone] = -0.3
            face[loft] = 0
            face[self.plate_layer] = 0
            face[self.window_layer] = 0
            if face.material_index in EMISSIVE_SLOTS:
                face.material_index = HULL
        # ...and each plate then sinks to its level, the strips becoming the slopes between them. Only what is
        # wholly the plate's moves: where plating meets anything else, the skin stays where it was drawn.
        self.bm.normal_update()
        members = {}
        for face in self.bm.faces:
            if face[self.plate_layer] in numbers:
                members.setdefault(numbers[face[self.plate_layer]], set()).add(face)
        moves = {}
        for plate, plate_set in members.items():
            if level[plate] == 0:
                continue
            for vert in {vert for face in plate_set for vert in face.verts}:
                if all(f in plate_set or f in strip_set for f in vert.link_faces):
                    moves[vert] = -vert.normal * (drop * level[plate])
        for vert, move in moves.items():
            vert.co += move

    def _navigation_lights(self, round_ones=True):
        """Red at the furthest point to port, green to starboard, white at the top and underneath. `round_ones`: lamps worth the triangles of a sphere (a great hull's are seen close)."""
        low, high = self.reference
        radius = max((high - low).length * 0.0024, 1e-4)
        verts = list(self.bm.verts)
        if not verts:
            return
        marks = (
            (min(verts, key=lambda v: v.co.x).co.copy(), NAV_PORT, Vector((1, 0, 0))),
            (max(verts, key=lambda v: v.co.x).co.copy(), NAV_STARBOARD, Vector((-1, 0, 0))),
            (max(verts, key=lambda v: v.co.y).co.copy(), NAV_WHITE, Vector((0, -1, 0))),
            (min(verts, key=lambda v: v.co.y).co.copy(), NAV_WHITE, Vector((0, 1, 0))),
        )
        for point, slot, inwards in marks:
            # Set into the tip, not out beyond it: the model stays the size it was.
            self.ball(tuple(point + inwards * radius * 0.6), radius, slot, 1 if round_ones else 0)

    # ---- Output -----------------------------------------------------------------------

    def bounds(self):
        xs = [v.co.x for v in self.bm.verts]
        ys = [v.co.y for v in self.bm.verts]
        zs = [v.co.z for v in self.bm.verts]
        return Vector((min(xs), min(ys), min(zs))), Vector((max(xs), max(ys), max(zs)))

    def normalise(self, length, recentre=True):
        """
        Scales the model so it is `length` metres from nose to tail and, unless `recentre`
        is False, moves its bounding-box centre to the origin. With `length=None` the model
        is left exactly as authored. A builder that set `unit` (metres
        per unit) is scaled by exactly that instead. Returns the final [x, y, z] size.
        """
        low, high = self.reference or self.bounds()
        if self.unit is not None:
            scale = self.unit
        else:
            scale = 1.0 if length is None else length / (high.z - low.z)
        centre = (low + high) / 2 if recentre and (length is not None or self.unit is not None) else Vector((0, 0, 0))
        bmesh.ops.translate(self.bm, verts=self.bm.verts, vec=-centre)
        bmesh.ops.scale(self.bm, verts=self.bm.verts, vec=(scale, scale, scale))

        def convert(point):
            return [round((point[i] - centre[i]) * scale, 2) for i in range(3)]

        self.engines = [convert(engine) + [round(engine[3] * scale, 2)] for engine in self.engines]
        self.markers = {name: convert(point) for name, point in self.markers.items()}
        if self.reference:
            low, high = [(corner - centre) * scale for corner in self.reference]
            self.reference = (low, high)
        else:
            low, high = self.bounds()
        return [round(high.x - low.x, 2), round(high.y - low.y, 2), round(high.z - low.z, 2)]

    def remove_hidden_faces(self, directions=40):
        """
        Deletes faces no outside observer can ever see - mostly the halves of parts that are
        buried inside other parts. A face survives if a ray from its centre or from near any
        of its corners escapes the model in at least one direction. Returns how many went.
        """
        self.bm.normal_update()
        tree = BVHTree.FromBMesh(self.bm, epsilon=0.0)
        low, high = self.bounds()
        reach = (high - low).length * 2
        lift = reach * 2e-5
        golden = math.pi * (3 - math.sqrt(5))
        sphere = []
        for i in range(directions * 2):
            y = 1 - 2 * (i + 0.5) / (directions * 2)
            radius = math.sqrt(1 - y * y)
            sphere.append(Vector((math.cos(golden * i) * radius, y, math.sin(golden * i) * radius)))

        hidden = []
        for face in self.bm.faces:
            normal = face.normal
            centre = face.calc_center_median()
            rays = [d for d in sphere if d.dot(normal) > 0.08]
            samples = [centre] + [centre.lerp(vert.co, 0.85) for vert in face.verts]
            if not any(tree.ray_cast(sample + normal * lift, direction, reach)[0] is None for sample in samples for direction in rays):
                hidden.append(face)
        bmesh.ops.delete(self.bm, geom=hidden, context="FACES")
        return len(hidden)

    def _project_uvs(self, tile):
        """Box-projects every face onto the texture, `tile` metres per repeat."""
        uv_layer = self.uv_layer
        for face in self.bm.faces:
            n = face.normal
            ax, ay, az = abs(n.x), abs(n.y), abs(n.z)
            for loop in face.loops:
                p = loop.vert.co
                if ay >= ax and ay >= az:
                    loop[uv_layer].uv = (p.x / tile, p.z / tile)
                elif ax >= az:
                    loop[uv_layer].uv = (p.z / tile, p.y / tile)
                else:
                    loop[uv_layer].uv = (p.x / tile, p.y / tile)

    def to_object(self, colours, tile=10.0, bake_ao=True):
        """
        Finishes the mesh: hidden faces out, UVs, smooth shading with face-weighted normals,
        then ambient occlusion and the faction colours baked into vertex colours.
        """
        bmesh.ops.remove_doubles(self.bm, verts=self.bm.verts, dist=1e-5)
        removed = self.remove_hidden_faces()
        loose = [v for v in self.bm.verts if not v.link_faces]
        bmesh.ops.delete(self.bm, geom=loose, context="VERTS")
        self.bm.normal_update()
        self._project_uvs(tile)

        # Remember each face's paint, then collapse the slots to the two real materials.
        slot_layer = self.bm.faces.layers.int.new("slot")
        for face in self.bm.faces:
            face[slot_layer] = face.material_index
            face.material_index = 1 if face.material_index in EMISSIVE_SLOTS and colours["lit"] else 0
            face.smooth = True

        bmesh.ops.transform(self.bm, verts=self.bm.verts, matrix=GAME_TO_BLENDER)
        mesh = bpy.data.meshes.new(self.name)
        self.bm.to_mesh(mesh)
        self.bm.free()

        hull = bpy.data.materials.new("hull")
        hull.use_nodes = True
        shader = hull.node_tree.nodes["Principled BSDF"]
        shader.inputs["Metallic"].default_value = colours["metallic"]
        shader.inputs["Roughness"].default_value = colours["roughness"]
        glow = bpy.data.materials.new("glow")
        glow.use_nodes = True
        mesh.materials.append(hull)
        mesh.materials.append(glow)

        obj = bpy.data.objects.new(self.name, mesh)
        bpy.context.scene.collection.objects.link(obj)
        mesh.set_sharp_from_angle(angle=SHARP_ANGLE)
        weighted = obj.modifiers.new("WeightedNormal", "WEIGHTED_NORMAL")
        weighted.keep_sharp = True
        weighted.weight = 60

        occlusion = bake_ambient_occlusion(obj) if bake_ao else None
        low, high = self.reference or self.bounds()
        write_vertex_colours(mesh, colours["tints"], occlusion, engines=self.engines, length=(high - low).length, seed=self.rng_seed)
        return obj, removed


def bake_ambient_occlusion(obj, samples=24):
    """Bakes ambient occlusion per face corner and returns it as a float array (one value per loop)."""
    scene = bpy.context.scene
    scene.render.engine = "CYCLES"
    scene.cycles.device = "CPU"
    scene.cycles.samples = samples
    mesh = obj.data
    attribute = mesh.color_attributes.new("AO", "FLOAT_COLOR", "CORNER")
    mesh.color_attributes.active_color = attribute
    for other in bpy.context.scene.objects:
        other.select_set(False)
    obj.select_set(True)
    bpy.context.view_layer.objects.active = obj
    scene.render.bake.target = "VERTEX_COLORS"
    bpy.ops.object.bake(type="AO")
    data = np.empty(len(mesh.loops) * 4, dtype=np.float32)
    mesh.color_attributes["AO"].data.foreach_get("color", data)
    occlusion = data.reshape(-1, 4)[:, 0].copy()
    mesh.color_attributes.remove(mesh.color_attributes["AO"])
    return occlusion


def value_noise(points, cell, seed):
    """Smooth noise in 0..1 at each of `points` (n x 3), changing once in `cell`; the same numbers every time."""
    scaled = points / cell + seed * 17.31
    base = np.floor(scaled).astype(np.int64)
    f = scaled - base
    f = f * f * (3 - 2 * f)

    def corner(dx, dy, dz):
        h = (base[:, 0] + dx) * 374761393 + (base[:, 1] + dy) * 668265263 + (base[:, 2] + dz) * 1440662683
        h = (h ^ (h >> 13)) * 1274126177
        return ((h ^ (h >> 16)) & 0xFFFFFF) / 0xFFFFFF

    result = 0.0
    for dx in (0, 1):
        for dy in (0, 1):
            for dz in (0, 1):
                weight = (f[:, 0] if dx else 1 - f[:, 0]) * (f[:, 1] if dy else 1 - f[:, 1]) * (f[:, 2] if dz else 1 - f[:, 2])
                result = result + weight * corner(dx, dy, dz)
    return result


def write_vertex_colours(mesh, tints, occlusion, engines=(), length=1.0, seed=1):
    """
    Writes the colour attribute the game reads: RGB = paint colour x ambient occlusion x wear
    (emissive faces keep their full colour), A = 1 where the face has no windows and 0
    where the window lights of the texture should show.

    The wear is what a hull shows as a whole, which no tiling texture can: each armour
    plate its own shade (the faces' `tone`, from ShipBuilder.dress), dirt lying in drifts
    across the ship, and soot where its engines (`engines`: x, y, z, radius in game space) burn.
    """
    polygon_count = len(mesh.polygons)
    slots = np.empty(polygon_count, dtype=np.int32)
    windows = np.empty(polygon_count, dtype=np.int32)
    totals = np.empty(polygon_count, dtype=np.int32)
    tones = np.empty(polygon_count, dtype=np.float32)
    mesh.attributes["slot"].data.foreach_get("value", slots)
    mesh.attributes["window"].data.foreach_get("value", windows)
    mesh.attributes["tone"].data.foreach_get("value", tones)
    mesh.polygons.foreach_get("loop_total", totals)

    table = np.array([tints[slot] for slot in range(len(tints))], dtype=np.float32)
    rgb = np.repeat(table[slots], totals, axis=0)
    emissive = np.repeat(np.isin(slots, EMISSIVE_SLOTS), totals)

    # Where each face corner is, in game space (the mesh is in Blender's: z up, the nose towards +y).
    corners = np.empty(len(mesh.loops), dtype=np.int32)
    mesh.loops.foreach_get("vertex_index", corners)
    positions = np.empty(len(mesh.vertices) * 3, dtype=np.float32)
    mesh.vertices.foreach_get("co", positions)
    positions = positions.reshape(-1, 3)[corners].astype(np.float64)
    points = np.column_stack((positions[:, 0], positions[:, 2], -positions[:, 1]))

    drift = 0.6 * value_noise(points, length * 0.16, seed) + 0.4 * value_noise(points, length * 0.045, seed + 7)
    wear = (0.9 + 0.2 * drift) * (1 + np.repeat(tones, totals))
    soot = np.zeros(len(points))
    for x, y, z, radius in engines:
        offset = points - np.array((x, y, z))
        # Soot lies thickest round the nozzle and trails a little way forward along the hull.
        reach = np.sqrt(offset[:, 0] ** 2 + offset[:, 1] ** 2 + (offset[:, 2] * 0.6) ** 2) / (radius * 3.4)
        soot = np.maximum(soot, np.exp(-reach * reach))
    wear = wear * (1 - 0.6 * soot)
    rgb = rgb * np.where(emissive, 1.0, wear)[:, None]

    if occlusion is not None:
        # Lift the shadows a little: pure-black crevices look like holes under game lighting.
        shade = np.where(emissive, 1.0, 0.3 + 0.7 * occlusion)
        rgb = rgb * shade[:, None]
    alpha = 1.0 - np.repeat(windows, totals).astype(np.float32)
    colour = mesh.color_attributes.new("Col", "FLOAT_COLOR", "CORNER")
    colour.data.foreach_set("color", np.column_stack((rgb, alpha)).astype(np.float32).ravel())
    mesh.color_attributes.active_color = colour
    mesh.color_attributes.render_color_index = mesh.color_attributes.find("Col")
    for name in ("slot", "window", "tone", "loft", "ring", "around", "plate"):
        mesh.attributes.remove(mesh.attributes[name])


def export_glb(obj, path):
    """Writes the object as an uncompressed GLB (build_models.py compresses it afterwards)."""
    for other in bpy.context.scene.objects:
        other.select_set(False)
    obj.select_set(True)
    bpy.context.view_layer.objects.active = obj
    bpy.ops.export_scene.gltf(
        filepath=path,
        export_format="GLB",
        use_selection=True,
        export_apply=True,
        export_vertex_color="ACTIVE",
        export_all_vertex_colors=False,
        export_active_vertex_color_when_no_material=True,
        export_normals=True,
        export_texcoords=True,
    )


def reset_scene():
    bpy.ops.wm.read_factory_settings(use_empty=True)
