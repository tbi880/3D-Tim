import { create } from 'zustand';
import { backendURL, stageOfENV } from '../../../Settings';
import { useAuthStore } from '../../../hooks/useAuthStore';
import { ACCOUNT_ERROR, AccountApi } from './accountApi.js';

/**
 * Where a pilot's account meets the browser: the store the menus read (who is signed in, their
 * career, their matches, the leaderboard) and the calls that fill it. The account is the
 * site's own - the one the ship casino uses (hooks/useAuthStore.jsx keeps the token) - so
 * signing in here signs the whole site in, and a pilot who signed in there is signed in here.
 *
 * A pilot who is not signed in plays as a guest: the same matches, nothing kept.
 */

/**
 * The backend's address. In development the page is often opened from another device on the
 * Wi-Fi, for which "localhost" is itself: the game asks its own origin, and the dev server
 * passes `/auth/` and `/echoes/` on to the backend (vite.config.js `server.proxy`).
 */
const baseUrl = stageOfENV === 'prod' ? backendURL : '/';

/** The site account's token if it has not expired. */
function liveToken() {
    const { token, tokenExp } = useAuthStore.getState();
    return token && (!tokenExp || tokenExp > Date.now() / 1000) ? token : null;
}

const api = new AccountApi({ baseUrl, fetch: (...args) => fetch(...args), getToken: liveToken });

const initialState = () => ({
    /** True once the pilot has said, on this visit, that they play as a guest: they are not asked again. */
    guest: false,
    /** The signed-in account's career (accountApi.js cleanCareer), or null while unknown. */
    career: null,
    /** Its matches, newest first, or null while not asked for. */
    matches: null,
    /** The season's leaderboard, or null while not asked for. */
    leaderboard: null,
    /** True while a sign-in or a registration is on its way. */
    busy: false,
    /** What last went wrong (an `account.error.*` i18n key), or null. */
    error: null,
});

export const useAccountStore = create(initialState);

const set = (partial) => useAccountStore.setState(partial);

/** Whether the page is signed in (a hook: the menus redraw when that changes). */
export function useSignedIn() {
    const token = useAuthStore((state) => state.token);
    const tokenExp = useAuthStore((state) => state.tokenExp);
    return Boolean(token) && (!tokenExp || tokenExp > Date.now() / 1000);
}

export function isSignedIn() {
    return liveToken() !== null;
}

/** The pilot plays as a guest for this visit. */
export function chooseGuest() {
    set({ guest: true, error: null });
}

export function clearAccountError() {
    set({ error: null });
}

/** A request that failed: a token the server no longer takes signs the page out; the rest is shown. */
function failed(error) {
    const code = error?.code ?? ACCOUNT_ERROR.UNKNOWN;
    if (code === ACCOUNT_ERROR.SESSION) signOut();
    set({ error: code });
}

/**
 * Signs in. `captcha` is the Turnstile token of the form's human check (single use: the form
 * gets a new one after every attempt).
 * @returns {Promise<boolean>} whether the page is signed in now
 */
export async function signIn({ email, password, captcha }) {
    set({ busy: true, error: null });
    try {
        const token = await api.login({ email: email.trim(), password, captcha });
        await useAuthStore.getState().adoptToken(token);
        set({ guest: false, career: null, matches: null, leaderboard: null });
        // The career is worth having at once, but signing in has worked without it.
        await refreshCareer();
        return true;
    } catch (error) {
        failed(error);
        return false;
    } finally {
        set({ busy: false });
    }
}

/** Makes an account. The pilot then signs in with it (with a fresh human check). */
export async function register({ name, email, password, captcha }) {
    set({ busy: true, error: null });
    try {
        await api.register({ name: name.trim(), email: email.trim(), password, captcha });
        return true;
    } catch (error) {
        failed(error);
        return false;
    } finally {
        set({ busy: false });
    }
}

/** Signs the page out (the whole site): from here on the pilot is a guest who has not been asked. */
export function signOut() {
    useAuthStore.getState().logout();
    set(initialState());
}

/** Reads the signed-in account's career again (after a match was settled, or on opening its page). */
export async function refreshCareer() {
    if (!isSignedIn()) {
        set({ career: null });
        return;
    }
    try {
        set({ career: await api.career(), error: null });
    } catch (error) {
        failed(error);
    }
}

export async function loadMatches() {
    if (!isSignedIn()) return;
    try {
        set({ matches: await api.matches(0, 10) });
    } catch (error) {
        failed(error);
    }
}

export async function loadLeaderboard() {
    try {
        set({ leaderboard: await api.leaderboard(50) });
    } catch (error) {
        failed(error);
    }
}

/** A match was settled: what the pages show of the account is out of date. */
export function careerChanged() {
    set({ matches: null, leaderboard: null });
    return refreshCareer();
}
