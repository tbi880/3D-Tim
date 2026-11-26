import { useCallback, useEffect, useRef, useState } from 'react';
import { TURNSTILE_SITEKEY } from '../../../hooks/useTurnstile.jsx';

/**
 * The human check the server asks of whoever signs in or registers (Cloudflare Turnstile, as
 * on the site's own sign-in panel). The widget draws itself into the element given `containerRef`
 * and hands over a token once the visitor has passed; a token is good for one request, so the
 * form asks for another (`reset`) after every attempt.
 */

const SCRIPT_URL = 'https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit';
const LOAD_TIMEOUT_MS = 15000;

let loading = null;

/** Cloudflare's script, loaded once for the page (the site's own panel may have brought it already). */
function loadTurnstile() {
    if (window.turnstile) return Promise.resolve(window.turnstile);
    loading ??= new Promise((resolve, reject) => {
        const started = Date.now();
        if (!document.querySelector('script[src*="challenges.cloudflare.com/turnstile"]')) {
            const script = document.createElement('script');
            script.src = SCRIPT_URL;
            script.async = true;
            script.onerror = () => reject(new Error('turnstile script failed'));
            document.head.appendChild(script);
        }
        const wait = setInterval(() => {
            if (window.turnstile) {
                clearInterval(wait);
                resolve(window.turnstile);
            } else if (Date.now() - started > LOAD_TIMEOUT_MS) {
                clearInterval(wait);
                reject(new Error('turnstile script timed out'));
            }
        }, 100);
    }).catch((error) => {
        // The next form tries again.
        loading = null;
        throw error;
    });
    return loading;
}

/** @returns {{ containerRef: object, token: string | null, failed: boolean, reset: () => void }} */
export function useCaptcha() {
    const containerRef = useRef(null);
    const widget = useRef(null);
    const [token, setToken] = useState(null);
    const [failed, setFailed] = useState(false);

    useEffect(() => {
        let gone = false;
        loadTurnstile().then((turnstile) => {
            if (gone || !containerRef.current) return;
            widget.current = turnstile.render(containerRef.current, {
                sitekey: TURNSTILE_SITEKEY,
                theme: 'dark',
                callback: (value) => setToken(value),
                'expired-callback': () => setToken(null),
                'error-callback': () => setFailed(true),
            });
        }).catch(() => { if (!gone) setFailed(true); });
        return () => {
            gone = true;
            if (widget.current !== null && window.turnstile) window.turnstile.remove(widget.current);
            widget.current = null;
        };
    }, []);

    const reset = useCallback(() => {
        setToken(null);
        if (widget.current !== null && window.turnstile) window.turnstile.reset(widget.current);
    }, []);

    return { containerRef, token, failed, reset };
}
