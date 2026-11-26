import { useEffect, useState } from 'react';
import { MIN_PASSWORD_LENGTH } from '../../net/account/accountApi.js';
import { chooseGuest, clearAccountError, refreshCareer, register, signIn, signOut, useAccountStore, useSignedIn } from '../../net/account/accountStore.js';
import { useT } from '../../state/gameStore.js';
import { rankText } from '../careerText.js';
import { useCaptcha } from './useCaptcha.js';
import './multiplayer.css';

/**
 * Who the pilot is in multiplayer: an account, whose matches are kept (level, rank, history),
 * or a guest, who plays the same matches and leaves no trace. Three pieces, all opened from
 * the title screen's multiplayer menu (ui/Menus.jsx):
 *
 * - the question a pilot who is not signed in is asked on the way in (once a visit);
 * - the form that signs in or makes an account - the site's own account, the ship casino's;
 * - the strip on the multiplayer menu that says who is flying and leads to their record.
 *
 * In a headset there is no keyboard: xr/VRAccountMenu.js asks the question and sends whoever
 * wants to sign in back to the page.
 */

/**
 * "Sign in, or play as a guest?" - asked of a pilot who is not signed in, on the way in to multiplayer.
 * @param {object} props
 * @param {() => void} props.onSignIn opens the sign-in form
 * @param {() => void} props.onGuest the pilot plays as a guest (they are not asked again on this visit)
 * @param {() => void} props.onBack back to the title menu
 */
export default function AccountGate({ onSignIn, onGuest, onBack }) {
    const t = useT();
    const playAsGuest = () => {
        chooseGuest();
        onGuest();
    };
    return (
        <div className="eod-menu eod-menu--modes eod-training-ask eod-account-ask">
            <h2 className="eod-hangar-title">{t('account.gate.title')}</h2>
            <p className="eod-training-text">{t('account.gate.text')}</p>
            <button type="button" className="eod-button eod-button--primary" onClick={onSignIn}>
                {t('account.gate.signIn')}
                <small>{t('account.gate.signInHint')}</small>
            </button>
            <button type="button" className="eod-button" onClick={playAsGuest}>
                {t('account.gate.guest')}
                <small>{t('account.gate.guestHint')}</small>
            </button>
            <button type="button" className="eod-button" onClick={onBack}>{t('ui.back')}</button>
        </div>
    );
}

/**
 * Signing in, or making an account. The fields keep what was typed when the pilot switches
 * between the two; the human check is asked afresh after every attempt (a token is good once).
 * @param {object} props
 * @param {() => void} props.onDone the pilot is signed in
 * @param {() => void} props.onBack back to where the form was opened from
 */
export function AccountForm({ onDone, onBack }) {
    const busy = useAccountStore((state) => state.busy);
    const error = useAccountStore((state) => state.error);
    const t = useT();
    const [registering, setRegistering] = useState(false);
    const [email, setEmail] = useState('');
    const [password, setPassword] = useState('');
    const [repeat, setRepeat] = useState('');
    const [name, setName] = useState('');
    /** Something to say that is not an error of the server's: an i18n key, or null. */
    const [note, setNote] = useState(null);
    const captcha = useCaptcha();

    useEffect(() => clearAccountError, []);

    const mismatch = registering && repeat.length > 0 && repeat !== password;
    const tooShort = registering && password.length > 0 && password.length < MIN_PASSWORD_LENGTH;
    const complete = email.includes('@') && password.length > 0 && (!registering || (name.trim().length >= 2 && repeat === password && !tooShort));
    const ready = complete && Boolean(captcha.token) && !busy;

    const submit = async (event) => {
        event.preventDefault();
        if (!ready) return;
        setNote(null);
        if (registering) {
            const made = await register({ name, email, password, captcha: captcha.token });
            captcha.reset();
            if (!made) return;
            // The account is there; signing in with it takes a human check of its own.
            setRegistering(false);
            setRepeat('');
            setNote('account.form.registered');
            return;
        }
        const signedIn = await signIn({ email, password, captcha: captcha.token });
        if (signedIn) onDone();
        else captcha.reset();
    };
    const swap = () => {
        setRegistering(!registering);
        setNote(null);
        clearAccountError();
    };

    return (
        <form className="eod-lan eod-account-form" onSubmit={submit}>
            <h2 className="eod-hangar-title">{t(registering ? 'account.form.title.register' : 'account.form.title.login')}</h2>
            <p className="eod-training-text">{t('account.form.shared')}</p>
            <div className="eod-account-fields">
                <label className="eod-lan-field">
                    <span>{t('account.form.email')}</span>
                    <input type="email" value={email} maxLength={100} autoComplete="email" autoCapitalize="none" spellCheck={false} onChange={(event) => setEmail(event.target.value)} />
                </label>
                <label className="eod-lan-field">
                    <span>{t('account.form.password')}</span>
                    <input type="password" value={password} maxLength={100} autoComplete={registering ? 'new-password' : 'current-password'} onChange={(event) => setPassword(event.target.value)} />
                    {tooShort && <small className="eod-account-warning">{t('account.error.password')}</small>}
                </label>
                {registering && (
                    <label className="eod-lan-field">
                        <span>{t('account.form.repeat')}</span>
                        <input type="password" value={repeat} maxLength={100} autoComplete="new-password" onChange={(event) => setRepeat(event.target.value)} />
                        {mismatch && <small className="eod-account-warning">{t('account.form.mismatch')}</small>}
                    </label>
                )}
                {registering && (
                    <label className="eod-lan-field">
                        <span>{t('account.form.name')}</span>
                        <input type="text" value={name} maxLength={50} autoComplete="nickname" onChange={(event) => setName(event.target.value)} />
                    </label>
                )}
            </div>
            <div className="eod-account-captcha">
                <div ref={captcha.containerRef} />
                {captcha.failed && <p className="eod-lan-error" role="alert">{t('account.form.captchaFailed')}</p>}
            </div>
            {error && <p className="eod-lan-error" role="alert">{t(error)}</p>}
            {note && !error && <p className="eod-account-note" role="status">{t(note)}</p>}
            <div className="eod-lan-actions">
                <button type="submit" className="eod-button eod-button--primary" disabled={!ready}>
                    {busy ? t('account.form.busy') : t(registering ? 'account.form.submit.register' : 'account.form.submit.login')}
                    {complete && !captcha.token && !captcha.failed && <small>{t('account.form.captchaWaiting')}</small>}
                </button>
                <button type="button" className="eod-button" onClick={swap}>{t(registering ? 'account.form.toLogin' : 'account.form.toRegister')}</button>
                <button type="button" className="eod-button" onClick={onBack}>{t('ui.back')}</button>
            </div>
        </form>
    );
}

/**
 * Who is flying, on the multiplayer menu: the account with its level and rank and the way to
 * its record - or "guest", and the way to sign in.
 * @param {object} props
 * @param {() => void} props.onCareer opens the pilot's record
 * @param {() => void} props.onSignIn opens the sign-in form
 */
export function AccountBar({ onCareer, onSignIn }) {
    const signedIn = useSignedIn();
    const career = useAccountStore((state) => state.career);
    const t = useT();
    // The career is read once when the menu opens signed in (and again after every settled match: net/lobby/lanStore.js).
    useEffect(() => {
        if (signedIn && !useAccountStore.getState().career) refreshCareer();
    }, [signedIn]);

    if (!signedIn) {
        return (
            <div className="eod-account-bar">
                <span className="eod-account-who">
                    <strong>{t('account.bar.guest')}</strong>
                    <small>{t('account.bar.guestHint')}</small>
                </span>
                <button type="button" className="eod-account-link" onClick={onSignIn}>{t('account.gate.signIn')}</button>
                {/* The leaderboard is open to everybody. */}
                <button type="button" className="eod-account-link" onClick={onCareer}>{t('career.tab.leaderboard')}</button>
            </div>
        );
    }
    return (
        <div className="eod-account-bar eod-account-bar--signed">
            <span className="eod-account-who">
                <strong>{career?.name ?? t('account.bar.loading')}</strong>
                {career && <small>{t('career.level', { level: career.level })} · {rankText(t, career.rank)}</small>}
            </span>
            <button type="button" className="eod-account-link" onClick={onCareer}>{t('career.title')}</button>
            <button type="button" className="eod-account-link" onClick={signOut}>{t('account.bar.signOut')}</button>
        </div>
    );
}
