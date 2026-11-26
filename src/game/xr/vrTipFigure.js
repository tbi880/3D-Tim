import { FIGURE_SIZE } from '../ui/tipFigures.js';

/**
 * A flight tip's picture (ui/tipFigures.js), `width` logical pixels wide with its top left corner
 * at (left, top): the shapes ui/TipFigure.jsx draws on the page, standing still. `font` is the
 * family its words are set in.
 */
export function drawTipFigure(ctx, shapes, t, left, top, width, font) {
    const scale = width / FIGURE_SIZE[0];
    ctx.save();
    ctx.translate(left, top);
    ctx.scale(scale, scale);
    ctx.lineJoin = 'round';
    for (const shape of shapes) {
        ctx.globalAlpha = shape.opacity ?? 1;
        ctx.setLineDash(shape.dash ?? []);
        ctx.lineWidth = shape.width ?? 1;
        if (shape.kind === 'text') {
            ctx.font = `${shape.weight ?? 400} ${shape.size}px ${font}`;
            ctx.textAlign = shape.anchor === 'middle' ? 'center' : shape.anchor === 'end' ? 'right' : 'left';
            ctx.fillStyle = shape.fill;
            ctx.fillText(shape.key ? t(shape.key) : shape.text, shape.x, shape.y);
            continue;
        }
        let outline = null;
        if (shape.kind === 'path') {
            outline = new Path2D(shape.d);
        } else {
            outline = new Path2D();
            outline.arc(shape.x, shape.y, shape.r, 0, Math.PI * 2);
        }
        if (shape.fill) {
            ctx.fillStyle = shape.fill;
            ctx.fill(outline);
        }
        if (shape.stroke) {
            ctx.strokeStyle = shape.stroke;
            ctx.stroke(outline);
        }
    }
    ctx.restore();
}
