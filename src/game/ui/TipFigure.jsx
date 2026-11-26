import { FIGURE_SIZE, TIP_FIGURES } from './tipFigures.js';

/**
 * The picture on a flight tip's card (ui/tipFigures.js has the pictures; in a headset
 * xr/VRHud.jsx draws the same shapes on its canvas).
 * @param {object} props
 * @param {string} props.name the tip's `figure` (config/tutorial.js TUTORIAL_TIPS)
 * @param {(key: string) => string} props.t
 */
export default function TipFigure({ name, t }) {
    const shapes = TIP_FIGURES[name];
    if (!shapes) return null;
    return (
        <svg className="eod-tutorial-figure" viewBox={`0 0 ${FIGURE_SIZE[0]} ${FIGURE_SIZE[1]}`} role="img" aria-hidden="true">
            {shapes.map((shape, index) => {
                const paint = { fill: shape.fill ?? 'none', stroke: shape.stroke, strokeWidth: shape.width, opacity: shape.opacity };
                switch (shape.kind) {
                    case 'path':
                        return (
                            <path
                                key={index}
                                className={shape.moving ? 'eod-tutorial-figure-track' : undefined}
                                d={shape.d}
                                strokeDasharray={shape.dash?.join(' ')}
                                strokeLinejoin="round"
                                {...paint}
                            />
                        );
                    case 'circle':
                        return <circle key={index} cx={shape.x} cy={shape.y} r={shape.r} {...paint} />;
                    case 'text':
                        return (
                            <text key={index} x={shape.x} y={shape.y} fontSize={shape.size} fontWeight={shape.weight} textAnchor={shape.anchor} fill={shape.fill}>
                                {shape.key ? t(shape.key) : shape.text}
                            </text>
                        );
                    default:
                        return null;
                }
            })}
        </svg>
    );
}
