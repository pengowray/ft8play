// Small helpers shared by the page's panels.

import { FT8_DIAL_FREQUENCIES, bandName } from '../bands.js';

export const $ = (id) => document.getElementById(id);

/** Settings kept between visits (localStorage, under "qso."). Works without storage too. */
export const store = {
    get(key, fallback = '') { try { return localStorage.getItem(`qso.${key}`) ?? fallback; } catch { return fallback; } },
    set(key, value) { try { localStorage.setItem(`qso.${key}`, value); } catch { /* storage unavailable */ } },
};

/** e.g. "14.074 MHz"; more decimals only when the frequency needs them ("14.0745 MHz"). */
export function formatMHz(hz, digits) {
    if (digits == null) digits = hz % 1000 === 0 ? 3 : hz % 100 === 0 ? 4 : 6;
    return `${(hz / 1e6).toFixed(digits)}\u00a0MHz`; // no line break before the unit
}

/**
 * A dial frequency in text: its band, such as "20 m". It is the frequency instead, such as
 * "432.174 MHz", if `now` is in the same band or the band has more than one FT8 dial frequency.
 */
export function placeName(hz, now) {
    const band = bandName(hz);
    const isOnlyOne = FT8_DIAL_FREQUENCIES.filter((f) => f.band === band).length < 2;
    return band && band !== bandName(now) && isOnlyOne ? band : formatMHz(hz);
}

/**
 * <option>s for a list of the FT8 dial frequencies, e.g. "20 m · 14.074 MHz". The ones used only in
 * some countries come last, in <optgroup>s.
 * @param {number|null} hz the current value, added to the list if it isn't an FT8 dial frequency
 * @param {string} noValue text of an option with an empty value, added while hz is null
 */
export function dialOptions(hz, noValue) {
    const options = [];
    const groups = new Map(); // heading to <optgroup>
    for (const { band, hz: dialHz, usedIn } of FT8_DIAL_FREQUENCIES) {
        const option = new Option(`${band} · ${formatMHz(dialHz)}`, dialHz);
        if (!usedIn) { options.push(option); continue; }
        if (!groups.has(usedIn)) groups.set(usedIn, Object.assign(document.createElement('optgroup'), { label: usedIn }));
        groups.get(usedIn).append(option);
    }
    options.push(...groups.values());
    if (!hz) options.unshift(new Option(noValue, ''));
    else if (!FT8_DIAL_FREQUENCIES.some((f) => f.hz === hz)) {
        const band = bandName(hz);
        options.unshift(new Option(band ? `${band} · ${formatMHz(hz)}` : formatMHz(hz), hz));
    }
    return options;
}

/** Makes an input under Receive from unavailable, with the reason as its tooltip. */
export function disableInput(kind, reason) {
    const choice = document.querySelector(`input[name="source"][value="${kind}"]`);
    choice.disabled = true;
    choice.parentElement.title = reason;
    choice.parentElement.classList.add('unavailable');
}

export const EDIT_ICON = '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M17 3a2.8 2.8 0 0 1 4 4L7.5 20.5 2 22l1.5-5.5z"/><path d="m15 5 4 4"/></svg>';
