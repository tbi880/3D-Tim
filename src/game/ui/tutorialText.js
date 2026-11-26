import { hasTranslation } from '../i18n/index.js';

/**
 * The text of a tutorial card for the controls in use: `tutorial.<id>.<field>` with an
 * optional `.touch` / `.vr` twin (shared by the page's card and the headset's).
 * @param {(key: string) => string} t
 * @param {string} key e.g. 'tutorial.steer.text'
 * @param {string} platform 'desktop' | 'touch' | 'vr' (config/tutorial.js)
 * @param {Record<string, string>} [params] values for the text's `{name}` placeholders (tutorialParams)
 * @returns {string | null} null when the card has no such line (an info card names no keys)
 */
export function tutorialText(t, key, platform, params) {
    const twin = `${key}.${platform}`;
    if (hasTranslation(twin)) return t(twin, params);
    return hasTranslation(key) ? t(key, params) : null;
}

/**
 * A value a card's text is filled in with: as it is, or - `{ key, params }` - a text of its
 * own, looked up in the words for the controls in use (and filled in the same way).
 */
function resolveParam(t, value, platform) {
    if (!value || typeof value !== 'object') return value;
    return tutorialText(t, value.key, platform, resolveParams(t, value.params, platform)) ?? '';
}

function resolveParams(t, params, platform) {
    if (!params) return undefined;
    return Object.fromEntries(Object.entries(params).map(([name, value]) => [name, resolveParam(t, value, platform)]));
}

/**
 * What a card's text is filled in with: the ability step names the ability of the ship being
 * flown (`tutorial.ability`, its id) and says what it does; a single card brings its own
 * (`tutorial.params`, Tutorial.showTip).
 * @param {(key: string) => string} t
 * @param {{ ability?: string | null, params?: object | null, platform?: string }} tutorial the card on screen (state/Tutorial.js `publish`)
 */
export function tutorialParams(t, tutorial) {
    const ability = tutorial.ability ? { name: t(`ability.${tutorial.ability}.name`), what: t(`ability.${tutorial.ability}.text`) } : null;
    const own = resolveParams(t, tutorial.params, tutorial.platform);
    return ability || own ? { ...ability, ...own } : undefined;
}

/**
 * One line of the card on screen - `field` is 'title', 'text' or 'keys' - for the controls in
 * use: of the card's variant if it is shown in one and that has such a line
 * (`tutorial.<id>.<variant>.<field>`), else the card's own (`tutorial.<id>.<field>`).
 * @returns {string | null} null when the card has no such line
 */
export function cardText(t, tutorial, field, params) {
    const { id, variant, platform } = tutorial;
    const varied = variant ? tutorialText(t, `tutorial.${id}.${variant}.${field}`, platform, params) : null;
    return varied ?? tutorialText(t, `tutorial.${id}.${field}`, platform, params);
}

/** The controls a card names, one entry per key cap ("W / S" is two). */
export function tutorialKeys(t, stepId, platform) {
    const keys = tutorialText(t, `tutorial.${stepId}.keys`, platform);
    return keys ? keys.split(' / ') : [];
}

/** The same for the card on screen, in the variant it is shown in. */
export function cardKeys(t, tutorial) {
    const keys = cardText(t, tutorial, 'keys');
    return keys ? keys.split(' / ') : [];
}

/** The heading of the card on screen: the first flight's, a flight tip's, or what a training match's card is about (config/tutorial.js CARD_TOPIC). */
export function cardHeader(t, tutorial) {
    if (!tutorial.tip) return t('tutorial.header');
    return t(tutorial.topic ? `tutorial.header.${tutorial.topic}` : 'tutorial.tipHeader');
}
