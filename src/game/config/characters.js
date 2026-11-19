/**
 * Everyone who speaks on the comms channel.
 * `portrait` is either an image under /public or the name of a drawn glyph in ui/CommsPanel.jsx.
 */
export const CHARACTERS = Object.freeze({
    vega: { id: 'vega', color: '#7fe3ff', portrait: { glyph: 'ai' } },
    tim: { id: 'tim', color: '#ffc46b', portrait: { image: '/Tim Bi.webp' } },
    rhea: { id: 'rhea', color: '#9dffb0', portrait: { glyph: 'officer' } },
    sato: { id: 'sato', color: '#c8b6ff', portrait: { glyph: 'officer' } },
    okoro: { id: 'okoro', color: '#ffd98a', portrait: { glyph: 'officer' } },
    umbra: { id: 'umbra', color: '#ff4f8b', portrait: { glyph: 'unknown' }, glitch: true },
    /** The Federation pilot whose flight log the prologue's black box holds (story/flightLog.js). */
    lark: { id: 'lark', color: '#ffe3a8', portrait: { glyph: 'officer' } },
});
