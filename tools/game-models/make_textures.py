"""
Generates the tiling surface textures every ship shares:

    hull_albedo.webp    the shade of the plating: plate-to-plate variation, grime, streaks, worn edges, markings
                        (grey: the game multiplies it by the faction colour)
    hull_normal.webp    armour plates, the panels they are made of, seams, bolts, vents, hatches and pipe trenches
                        as a tangent-space normal map
    hull_orm.webp       R = cavity occlusion, G = roughness, B = metalness (the glTF channel layout)
    hull_emissive.webp  rows of lit windows and light bars (shown only where a model asks for them)
    rock_albedo.webp / rock_normal.webp   asteroid surface

The hull is drawn the way a real one is built and then lives:

  * a few big armour plates, each made of smaller panels, so there is something to see at
    every distance (the game lays the same maps over the hull a second time, six times finer);
  * panels that are not flat but very slightly pillowed between their seams, on sheet metal
    that is never quite true - it is what makes a highlight break up as it does on a real hull;
  * a little equipment set into the plating (vents, hatches, pipe trenches, ports), not on every plate;
  * wear, from one set of masks so that the maps agree: dirt gathered in the seams and trailing
    away from them, paint chipped to bright metal along plate edges, scratches, and roughness
    that drifts in clouds across the hull instead of changing plate by plate.

Everything is built from one random layout, so the four hull maps line up, and everything
wraps around the edges, so the textures tile without seams. They are drawn at twice the size
they are written at and averaged down, so a seam one pixel wide is a clean line.

Run:  python3 tools/game-models/make_textures.py [hull] [rock]      (needs numpy and Pillow; default: both)

The hull and the rock have their own random numbers, so one can be remade without the other
changing. (The rock maps in the repository were made before that was so: making them again
gives the same kind of rock from other numbers.)
"""
import os
import sys

import numpy as np
from PIL import Image

SIZE = 1024  # what is written
SCALE = 2  # drawn this many times larger
N = SIZE * SCALE
PLATES = 8  # the armour plates are laid out on a PLATES x PLATES lattice
CELL = N // PLATES
OUTPUT_DIR = os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "..", "public", "assets", "game", "textures")

# The shade of clean plating. The game's close-range layer divides by the means of the albedo map and of the
# roughness (HULL_ALBEDO_MEAN, HULL_ROUGHNESS_MEAN in scene/models/shipMaterials.js): `main` prints them; keep them the same.
BASE_SHADE = 0.82


def fractal_noise(rng, size, falloff=1.6):
    """Tileable fractal noise in 0..1: white noise shaped in frequency space (periodic by construction)."""
    spectrum = np.fft.fft2(rng.standard_normal((size, size)))
    fy = np.fft.fftfreq(size)[:, None]
    fx = np.fft.fftfreq(size)[None, :]
    frequency = np.sqrt(fx * fx + fy * fy)
    frequency[0, 0] = 1.0
    shaped = np.real(np.fft.ifft2(spectrum / frequency ** falloff))
    shaped -= shaped.min()
    return shaped / shaped.max()


def blur(image, radius):
    """Wrap-around box blur applied three times (close to a gaussian)."""
    if radius < 1:
        return image
    out = image.astype(np.float64)
    for _ in range(3):
        for axis in (0, 1):
            total = np.cumsum(np.concatenate((out.take(range(-radius - 1, 0), axis=axis), out, out.take(range(radius), axis=axis)), axis=axis), axis=axis)
            out = (total.take(range(2 * radius + 1, 2 * radius + 1 + out.shape[axis]), axis=axis)
                   - total.take(range(out.shape[axis]), axis=axis)) / (2 * radius + 1)
    return out


def smoothstep(low, high, value):
    t = np.clip((value - low) / (high - low), 0, 1)
    return t * t * (3 - 2 * t)


def downsample(image, factor=SCALE):
    """Averages `factor` x `factor` blocks."""
    if factor == 1:
        return image
    shape = (image.shape[0] // factor, factor, image.shape[1] // factor, factor) + image.shape[2:]
    return image.reshape(shape).mean(axis=(1, 3))


# ---- Drawing (everything wraps round the edges) ---------------------------------------------

def fill_rect(image, x, y, w, h, value, add=False):
    """Writes a rectangle that may wrap around the texture edges."""
    if w <= 0 or h <= 0:
        return
    size = image.shape[0]
    ys = np.arange(int(y), int(y) + int(h)) % size
    xs = np.arange(int(x), int(x) + int(w)) % size
    if add:
        image[np.ix_(ys, xs)] += value
    else:
        image[np.ix_(ys, xs)] = value


def frame_rect(image, x, y, w, h, thickness, value, add=False):
    """The outline of a rectangle, `thickness` wide, inside it."""
    fill_rect(image, x, y, w, thickness, value, add)
    fill_rect(image, x, y + h - thickness, w, thickness, value, add)
    fill_rect(image, x, y + thickness, thickness, h - 2 * thickness, value, add)
    fill_rect(image, x + w - thickness, y + thickness, thickness, h - 2 * thickness, value, add)


def disc(image, cx, cy, radius, value, add=True, inner=0):
    """A filled circle, or with `inner` a ring."""
    size = image.shape[0]
    span = np.arange(-radius, radius + 1)
    yy, xx = np.meshgrid(span, span, indexing="ij")
    distance = xx * xx + yy * yy
    mask = (distance <= radius * radius) & (distance >= inner * inner)
    ys = (int(cy) + span) % size
    xs = (int(cx) + span) % size
    patch = image[np.ix_(ys, xs)]
    image[np.ix_(ys, xs)] = np.where(mask, patch + value if add else value, patch)


def tile_rects(rng, grid, shapes, weights):
    """Covers a `grid` x `grid` lattice (wrapping at the edges) with rectangles of the given shapes: [(gx, gy, w, h)] in cells."""
    owner = -np.ones((grid, grid), dtype=int)
    rects = []
    weights = np.asarray(weights, dtype=float)
    for gy in range(grid):
        for gx in range(grid):
            if owner[gy, gx] >= 0:
                continue
            for index in rng.choice(len(shapes), size=len(shapes), replace=False, p=weights / weights.sum()):
                w, h = shapes[index]
                cells = [((gy + dy) % grid, (gx + dx) % grid) for dy in range(h) for dx in range(w)]
                if all(owner[c] < 0 for c in cells):
                    for c in cells:
                        owner[c] = len(rects)
                    rects.append((gx, gy, w, h))
                    break
    return rects


def split(rng, length, least, most):
    """Cuts `length` into pieces between `least` and `most` long (roughly): the pieces' lengths."""
    count = max(1, int(round(length / rng.uniform(least, most))))
    cuts = np.linspace(0, length, count + 1)
    # Not all the same: every cut but the ends is nudged.
    cuts[1:-1] += rng.uniform(-0.18, 0.18, size=count - 1) * (length / count)
    cuts = np.round(cuts / 4) * 4
    return [int(b - a) for a, b in zip(cuts, cuts[1:]) if b - a >= 8]


def panels_of(rng, x, y, w, h):
    """
    The panels one armour plate is made of: [(x, y, w, h, kind)]. `kind` is 'panel' for
    plain plating, 'slab' for a plate left whole, 'frame' for one with a sunk middle.
    """
    style = rng.choice(["slab", "strips", "grid", "bricks", "frame"], p=[0.12, 0.3, 0.26, 0.2, 0.12])
    if style == "slab":
        return [(x, y, w, h, "slab")]
    if style == "frame" and min(w, h) >= CELL:
        return [(x, y, w, h, "frame")]
    out = []
    if style == "strips":
        along_x = w >= h if rng.random() < 0.8 else w < h
        offset = 0
        for piece in split(rng, w if along_x else h, 70, 150):
            out.append((x + offset, y, piece, h, "panel") if along_x else (x, y + offset, w, piece, "panel"))
            offset += piece
        return out
    if style == "grid":
        columns, rows = split(rng, w, 90, 170), split(rng, h, 90, 170)
        oy = 0
        for row in rows:
            ox = 0
            for column in columns:
                out.append((x + ox, y + oy, column, row, "panel"))
                ox += column
            oy += row
        return out
    # Bricks: courses whose joints do not line up.
    horizontal = w >= h
    offset = 0
    for course in split(rng, h if horizontal else w, 60, 110):
        inner = 0
        for piece in split(rng, w if horizontal else h, 110, 240):
            out.append((x + inner, y + offset, piece, course, "panel") if horizontal else (x + offset, y + inner, course, piece, "panel"))
            inner += piece
        offset += course
    return out


def seams_of(ids, reach):
    """1 where a pixel is within `reach` of a pixel of another id."""
    seam = np.zeros(ids.shape, dtype=bool)
    for shift in range(1, reach + 1):
        for axis in (0, 1):
            seam |= ids != np.roll(ids, shift, axis=axis)
            seam |= ids != np.roll(ids, -shift, axis=axis)
    return seam.astype(float)


def scratches(rng, count):
    """Thin scratches, most of them running one way (along the hull), a few across it."""
    image = np.zeros((N, N))
    for _ in range(count):
        length = rng.uniform(30, 260)
        angle = rng.normal(0, 0.12) + (np.pi / 2 if rng.random() < 0.2 else 0)
        steps = int(length)
        t = np.arange(steps)
        xs = (rng.uniform(0, N) + np.cos(angle) * t + np.sin(t * 0.05 + rng.uniform(0, 6)) * 1.5).astype(int) % N
        ys = (rng.uniform(0, N) + np.sin(angle) * t).astype(int) % N
        # A scratch is deepest in its middle.
        image[ys, xs] = np.maximum(image[ys, xs], rng.uniform(0.3, 1.0) * np.sin(np.pi * t / steps) ** 0.5)
    return image


def streaks(rng, sources, length):
    """Dirt trailing away from `sources` (a mask) down the image, thinning as it goes."""
    seeds = sources * (rng.random((N, N)) < 0.05)
    trail = np.zeros((N, N))
    weight = seeds.copy()
    for step in range(length):
        weight = np.roll(weight, 1, axis=0) * (1 - 1.6 / length)
        trail += weight
        if step % 12 == 11:
            # A trail wanders and widens a little.
            weight = (weight + 0.5 * np.roll(weight, 1, axis=1) + 0.5 * np.roll(weight, -1, axis=1)) / 2
    trail = blur(trail, 1)
    return np.clip(trail / np.percentile(trail[trail > 0], 97), 0, 1)


# ---- The hull ---------------------------------------------------------------------------------

def build_hull(rng):
    # Armour plates, and the panels each is made of.
    shapes = [(3, 2), (2, 3), (2, 2), (3, 1), (1, 3), (2, 1), (1, 2), (1, 1)]
    plates = tile_rects(rng, PLATES, shapes, [3, 3, 5, 2, 2, 5, 5, 3])
    plate_ids = np.zeros((N, N), dtype=int)
    panel_ids = np.zeros((N, N), dtype=int)
    panels = []
    for plate, (gx, gy, w, h) in enumerate(plates):
        fill_rect(plate_ids, gx * CELL, gy * CELL, w * CELL, h * CELL, plate)
        for panel in panels_of(rng, gx * CELL, gy * CELL, w * CELL, h * CELL):
            fill_rect(panel_ids, *panel[:4], len(panels))
            panels.append(panel + (plate,))

    plate_seam = seams_of(plate_ids, 3)
    groove = smoothstep(0.15, 0.85, blur(plate_seam, 2))
    hair = np.clip(seams_of(panel_ids, 1) - plate_seam, 0, 1)
    hairline = blur(hair, 1)

    plate_count, panel_count = len(plates), len(panels)
    height = rng.choice([0.0, 0.0, 0.1, 0.22], size=plate_count)[plate_ids] + rng.choice([0.0, 0.0, 0.0, 0.05, -0.05], size=panel_count)[panel_ids]
    shade = (BASE_SHADE + rng.uniform(-0.045, 0.045, size=plate_count)[plate_ids] + rng.uniform(-0.02, 0.02, size=panel_count)[panel_ids])
    rough = 0.45 + rng.uniform(-0.04, 0.04, size=plate_count)[plate_ids]
    metal = np.full((N, N), 0.9)
    occlusion = np.ones((N, N))
    windows = np.zeros((N, N, 3))
    # Where equipment is: no windows, no markings; and what dirt trails from.
    busy = np.zeros((N, N))
    recess = np.zeros((N, N))
    marks = np.zeros((N, N))

    # Now and then a panel has been replaced: a little paler or darker than its neighbours.
    for index in rng.choice(panel_count, size=max(1, panel_count // 14), replace=False):
        x, y, w, h = panels[index][:4]
        fill_rect(shade, x, y, w, h, rng.choice([0.07, -0.09, -0.05]), add=True)
        fill_rect(rough, x, y, w, h, rng.uniform(-0.08, 0.1), add=True)

    def bolts(x, y, w, h, inset, pitch, radius=3, lift=0.3):
        """Bolt heads round the inside of a rectangle."""
        for bx in range(int(x + inset), int(x + w - inset) + 1, pitch):
            for by in (y + inset, y + h - inset):
                disc(height, bx, by, radius, lift)
                disc(occlusion, bx, by, radius + 2, 0.8, add=False, inner=radius)
        for by in range(int(y + inset + pitch), int(y + h - inset - pitch) + 1, pitch):
            for bx in (x + inset, x + w - inset):
                disc(height, bx, by, radius, lift)
                disc(occlusion, bx, by, radius + 2, 0.8, add=False, inner=radius)

    def vent(x, y, w, h):
        horizontal = w >= h
        frame_rect(height, x, y, w, h, 6, 0.18, add=True)
        slot, pitch = 8, 20
        for offset in range(14, int(h if horizontal else w) - 14 - slot, pitch):
            args = (x + 14, y + offset, w - 28, slot) if horizontal else (x + offset, y + 14, slot, h - 28)
            fill_rect(height, *args, -0.8, add=True)
            fill_rect(occlusion, *args, 0.3)
            fill_rect(shade, *args, -0.24, add=True)
            fill_rect(rough, *args, 0.85)
        fill_rect(recess, x, y, w, h, 1)

    def hatch(x, y, w, h):
        fill_rect(height, x, y, w, h, 0.22, add=True)
        frame_rect(height, x, y, w, h, 4, -0.35, add=True)
        frame_rect(occlusion, x, y, w, h, 4, 0.6)
        frame_rect(shade, x, y, w, h, 4, -0.25, add=True)
        fill_rect(rough, x + 4, y + 4, w - 8, h - 8, rng.uniform(0.36, 0.44))
        bolts(x, y, w, h, 14, max(22, int(min(w, h) / 3)))
        # A handle, or a small window in it.
        if w >= h:
            fill_rect(height, x + w * 0.3, y + h * 0.5 - 3, w * 0.4, 6, 0.3, add=True)
        else:
            fill_rect(height, x + w * 0.5 - 3, y + h * 0.3, 6, h * 0.4, 0.3, add=True)
        fill_rect(recess, x, y, w, h, 0.5)

    def trench(x, y, w, h):
        """A sunk channel with pipes clamped along it."""
        horizontal = w >= h
        fill_rect(height, x, y, w, h, -0.6, add=True)
        fill_rect(occlusion, x, y, w, h, 0.55)
        fill_rect(shade, x, y, w, h, -0.14, add=True)
        fill_rect(rough, x, y, w, h, 0.7)
        across = h if horizontal else w
        pipes = max(1, int(across // 22))
        for pipe in range(pipes):
            centre = (pipe + 0.5) * across / pipes
            thickness = int(rng.choice([6, 8, 10]))
            args = (x + 4, y + centre - thickness / 2, w - 8, thickness) if horizontal else (x + centre - thickness / 2, y + 4, thickness, h - 8)
            fill_rect(height, *args, 0.5, add=True)
            fill_rect(shade, *args, rng.choice([0.2, 0.26, 0.12]), add=True)
            fill_rect(rough, *args, 0.42)
            fill_rect(occlusion, *args, 0.85)
        for clamp in range(40, int(w if horizontal else h) - 20, 64):
            args = (x + clamp, y + 2, 8, h - 4) if horizontal else (x + 2, y + clamp, w - 4, 8)
            fill_rect(height, *args, 0.2, add=True)
        fill_rect(recess, x, y, w, h, 1)

    def ports(x, y, w, h):
        radius = int(min(w, h) * rng.uniform(0.2, 0.32))
        radius = min(radius, 34)
        count = max(1, min(3, int(max(w, h) // (radius * 3.2))))
        for index in range(count):
            t = (index + 0.5) / count
            cx, cy = (x + w * t, y + h / 2) if w >= h else (x + w / 2, y + h * t)
            disc(height, cx, cy, radius, 0.3, inner=radius - 6)
            disc(height, cx, cy, radius - 6, -0.5)
            disc(occlusion, cx, cy, radius - 6, 0.45, add=False)
            disc(shade, cx, cy, radius - 6, -0.22)
            disc(rough, cx, cy, radius - 6, 0.3, add=False)
            disc(recess, cx, cy, radius, 1, add=False)

    def bolted_plate(x, y, w, h):
        fill_rect(height, x, y, w, h, 0.3, add=True)
        frame_rect(occlusion, x - 3, y - 3, w + 6, h + 6, 3, 0.7)
        fill_rect(shade, x, y, w, h, rng.uniform(-0.06, 0.05), add=True)
        bolts(x, y, w, h, 10, 26)
        fill_rect(recess, x, y, w, h, 0.4)

    def painted(x, y, w, h):
        """A panel with paint on it, and a line of paint across one end."""
        fill_rect(metal, x + 3, y + 3, w - 6, h - 6, 0.42)
        fill_rect(rough, x + 3, y + 3, w - 6, h - 6, 0.66)
        fill_rect(shade, x + 3, y + 3, w - 6, h - 6, rng.choice([0.05, -0.08]), add=True)
        if w >= h:
            fill_rect(marks, x + 14, y + 12, 10, h - 24, 1)
        else:
            fill_rect(marks, x + 12, y + 14, w - 24, 10, 1)

    features = [vent, hatch, trench, ports, bolted_plate]
    for x, y, w, h, kind, plate in panels:
        if kind == "frame":
            # The plate's middle is sunk, and whatever is in it sits there.
            inset = 30
            fill_rect(height, x + inset, y + inset, w - 2 * inset, h - 2 * inset, -0.3, add=True)
            frame_rect(occlusion, x + inset, y + inset, w - 2 * inset, h - 2 * inset, 8, 0.7)
            bolts(x, y, w, h, 15, 30)
            feature = features[rng.integers(len(features))]
            feature(x + inset + 26, y + inset + 26, w - 2 * inset - 52, h - 2 * inset - 52)
            fill_rect(busy, x, y, w, h, 1)
            continue
        if min(w, h) < 56:
            continue
        roll = rng.random()
        margin = 18
        if roll < 0.16:
            # A piece of equipment set into the panel - not filling it, unless the panel is small.
            feature = features[rng.integers(len(features))]
            fw = min(w - 2 * margin, int(rng.uniform(70, 230)))
            fh = min(h - 2 * margin, int(rng.uniform(60, 150)))
            if feature is trench:
                fw, fh = (w - 2 * margin, min(fh, 56)) if w >= h else (min(fw, 56), h - 2 * margin)
            fx = x + margin + rng.integers(0, max(1, w - 2 * margin - fw + 1))
            fy = y + margin + rng.integers(0, max(1, h - 2 * margin - fh + 1))
            feature(fx, fy, fw, fh)
            fill_rect(busy, x, y, w, h, 1)
        elif roll < 0.24:
            painted(x, y, w, h)
            fill_rect(busy, x, y, w, h, 1)
        elif roll < 0.33 and kind == "panel":
            # Bolted down all round.
            bolts(x, y, w, h, 11, 28, radius=2, lift=0.25)
        elif roll < 0.4 and max(w, h) >= 150:
            # Stencilled lettering: a row of small blocks.
            cx, cy = x + margin, y + margin
            for _ in range(int(rng.integers(4, 11))):
                letter = int(rng.integers(5, 12))
                if cx + letter > x + w - margin:
                    break
                fill_rect(marks, cx, cy, letter, 12, rng.uniform(0.5, 1.0))
                cx += letter + 4

    # Lights. Windows come in rows along a panel, some dark; never over equipment.
    for x, y, w, h, kind, plate in panels:
        if kind == "frame" or w < 110 or h < 44 or busy[int(y + h / 2) % N, int(x + w / 2) % N] > 0:
            continue
        roll = rng.random()
        if roll < 0.8:
            tint = np.array([(1.0, 0.84, 0.58), (1.0, 0.9, 0.72), (1.0, 0.9, 0.72), (0.74, 0.86, 1.0)][rng.integers(4)])
            rows = int(min(4, max(1, (h - 30) // 36)))
            rows = int(rng.integers(max(1, rows - 1), rows + 1))
            for row in range(rows):
                wy = y + 20 + row * 36
                lit = rng.random() < 0.7
                for wx in range(int(x + 22), int(x + w - 32), 24):
                    # Lit rooms come in runs.
                    if rng.random() < 0.3:
                        lit = not lit
                    fill_rect(height, wx, wy, 14, 10, -0.35, add=True)
                    fill_rect(rough, wx, wy, 14, 10, 0.2)
                    fill_rect(shade, wx, wy, 14, 10, -0.4, add=True)
                    if lit and rng.random() < 0.85:
                        fill_rect(windows, wx, wy, 14, 10, tint * rng.uniform(0.5, 1.0))
        elif roll < 0.88:
            # A light bar: one long lamp.
            length = int(min(w - 60, rng.uniform(60, 130)))
            lx, ly = x + (w - length) // 2, y + h // 2 - 4
            fill_rect(height, lx - 4, ly - 4, length + 8, 16, 0.2, add=True)
            fill_rect(windows, lx, ly, length, 8, np.array((0.82, 0.92, 1.0)))
            fill_rect(shade, lx, ly, length, 8, -0.3, add=True)

    # ---- Wear --------------------------------------------------------------------------------
    clouds = fractal_noise(rng, N, 1.7)
    mottle = fractal_noise(rng, N, 1.1)
    grain = fractal_noise(rng, N, 0.55)
    chips_noise = fractal_noise(rng, N, 0.85)

    seams = np.clip(plate_seam + hair, 0, 1)
    # Dirt lies in the seams and round equipment, more in some places than others.
    grime = np.clip(blur(np.clip(seams + recess, 0, 1), 9) * 2.4, 0, 1) * (0.35 + 0.65 * smoothstep(0.3, 0.7, mottle))
    grime = np.clip(grime + 0.45 * smoothstep(0.58, 0.8, clouds), 0, 1)
    # ...and trails away from them.
    trails = streaks(rng, np.clip(plate_seam + recess, 0, 1), 150) * (0.5 + 0.5 * smoothstep(0.35, 0.65, mottle))
    # Paint goes first along the edges of the plates, and of whatever stands up from them.
    edges = blur(np.clip(plate_seam + 0.6 * hair, 0, 1), 3)
    edges = np.clip(edges * 2.2, 0, 1) * (1 - groove)
    chips = edges * smoothstep(0.5, 0.62, chips_noise) + 0.8 * smoothstep(0.74, 0.8, chips_noise) * smoothstep(0.45, 0.6, grain)
    chips = np.clip(blur(chips, 1), 0, 1)
    scratched = blur(scratches(rng, 260), 1)

    # Panels are a little pillowed between their seams, and no sheet is quite true.
    height -= 0.4 * blur(seams, 14)
    height -= 1.0 * groove
    height -= 0.45 * hairline
    height = blur(height, 1)
    height += (fractal_noise(rng, N, 2.0) - 0.5) * 0.9
    height += (grain - 0.5) * 0.05 - 0.06 * chips - 0.05 * scratched

    # Tangent-space normals (image "up" is +V, see the note in ShipMaterials).
    strength = 3.0
    dx = (np.roll(height, -1, axis=1) - np.roll(height, 1, axis=1)) * 0.5
    dy = (np.roll(height, -1, axis=0) - np.roll(height, 1, axis=0)) * 0.5
    normal = downsample(np.dstack((-dx * strength, dy * strength, np.ones_like(height))))
    normal /= np.linalg.norm(normal, axis=2, keepdims=True)

    paint = np.clip(marks, 0, 1) * (1 - 0.7 * chips) * (1 - 0.5 * grime)
    albedo = shade * (0.96 + 0.08 * clouds) * (1 - 0.5 * groove) * (1 - 0.22 * hairline) * (1 - 0.3 * grime) * (1 - 0.18 * trails)
    albedo = albedo + 0.13 * chips + 0.16 * paint + 0.05 * scratched
    occlusion = occlusion * (1 - 0.6 * groove) * (1 - 0.3 * hairline) * (1 - 0.18 * grime)
    rough = rough + 0.11 * (clouds - 0.5) * 2 + 0.24 * grime + 0.12 * trails + 0.2 * groove - 0.22 * chips - 0.14 * scratched + 0.1 * paint
    metal = metal - 0.3 * grime - 0.2 * groove - 0.35 * paint + 0.1 * chips
    return {
        "hull_albedo": downsample(np.dstack([np.clip(albedo, 0, 1)] * 3)),
        "hull_normal": normal * 0.5 + 0.5,
        "hull_orm": downsample(np.dstack((np.clip(occlusion, 0, 1), np.clip(rough, 0.16, 0.95), np.clip(metal, 0, 1)))),
        "hull_emissive": downsample(np.clip(windows, 0, 1)),
    }


def build_rock(rng):
    size = 512
    base = fractal_noise(rng, size, 1.5)
    ridged = 1 - np.abs(fractal_noise(rng, size, 1.2) * 2 - 1)
    height = base * 0.7 + ridged * 0.5
    # Craters: a dimple with a raised rim.
    span = np.arange(size)
    for _ in range(26):
        cx, cy, radius = rng.integers(size), rng.integers(size), rng.integers(8, 42)
        ddx = np.minimum(np.abs(span - cx), size - np.abs(span - cx))[None, :]
        ddy = np.minimum(np.abs(span - cy), size - np.abs(span - cy))[:, None]
        distance = np.sqrt(ddx * ddx + ddy * ddy) / radius
        height += np.where(distance < 1, -0.22 * (1 - distance ** 2), 0) + 0.1 * np.exp(-((distance - 1.05) * 6) ** 2)
    strength = 9.0
    dx = (np.roll(height, -1, axis=1) - np.roll(height, 1, axis=1)) * 0.5
    dy = (np.roll(height, -1, axis=0) - np.roll(height, 1, axis=0)) * 0.5
    normal = np.dstack((-dx * strength, dy * strength, np.ones_like(height)))
    normal /= np.linalg.norm(normal, axis=2, keepdims=True)
    tone = np.clip(0.55 + 0.5 * (base - 0.5) + 0.25 * (ridged - 0.5), 0, 1)
    albedo = np.dstack((tone, tone * 0.95, tone * 0.88))
    return {"rock_albedo": albedo, "rock_normal": normal * 0.5 + 0.5}


def save(name, data, quality):
    path = os.path.join(OUTPUT_DIR, f"{name}.webp")
    Image.fromarray((np.clip(data, 0, 1) * 255 + 0.5).astype(np.uint8), "RGB").save(path, "WEBP", quality=quality, method=6)
    print(f"  {name}.webp  {os.path.getsize(path) // 1024} KB")


def main():
    wanted = [arg for arg in sys.argv[1:] if arg in ("hull", "rock")] or ["hull", "rock"]
    os.makedirs(OUTPUT_DIR, exist_ok=True)
    textures = {}
    if "hull" in wanted:
        textures.update(build_hull(np.random.default_rng(7)))
        albedo = textures["hull_albedo"]
        linear = np.where(albedo <= 0.04045, albedo / 12.92, ((albedo + 0.055) / 1.055) ** 2.4)
        print(f"  mean of hull_albedo as a shader reads it: {linear.mean():.3f}, of the roughness in hull_orm: {textures['hull_orm'][:, :, 1].mean():.3f}"
              "  (HULL_ALBEDO_MEAN and HULL_ROUGHNESS_MEAN in scene/models/shipMaterials.js)")
    if "rock" in wanted:
        textures.update(build_rock(np.random.default_rng(11)))
    for name, data in textures.items():
        save(name, data, 92 if name.endswith("normal") else 86)


if __name__ == "__main__":
    main()
