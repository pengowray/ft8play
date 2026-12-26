// Small helpers shared by the page's panels.

import { FT8_DIAL_FREQUENCIES, bandName, formatMHz } from '../bands.js';
import { isSameDial } from '../dial.js';

export const $ = (id) => document.getElementById(id);

/** Settings kept between visits (localStorage, under "qso."). Works without storage too. */
export const store = {
    get(key, fallback = '') { try { return localStorage.getItem(`qso.${key}`) ?? fallback; } catch { return fallback; } },
    set(key, value) { try { localStorage.setItem(`qso.${key}`, value); } catch { /* storage unavailable */ } },
};

/**
 * A dial frequency in text: its band, such as "20 m", or the frequency, such as "14.090 MHz", if
 * the band wouldn't tell it from one of the others.
 * @param {(number|null)[]} others the other dial frequencies that the text could be mistaken for
 */
export function placeName(hz, others) {
    const band = bandName(hz);
    return band && !others.some((o) => bandName(o) === band && !isSameDial(o, hz)) ? band : formatMHz(hz);
}

/**
 * <option>s for a list of the FT8 dial frequencies, e.g. "20 m · 14.074 MHz". The ones with a
 * heading come last, in <optgroup>s.
 * @param {number|null} hz the current value, added to the list if it isn't an FT8 dial frequency
 * @param {string} noValue text of an option with an empty value, added while hz is null
 * @param {{hz: number, heading?: string|null}[]} choices
 */
export function dialOptions(hz, noValue, choices = FT8_DIAL_FREQUENCIES.map((f) => ({ hz: f.hz, heading: f.usedIn }))) {
    const options = [];
    const groups = new Map(); // heading to <optgroup>
    for (const { hz: dialHz, heading } of choices) {
        const option = new Option(`${bandName(dialHz)} · ${formatMHz(dialHz)}`, dialHz);
        if (!heading) { options.push(option); continue; }
        if (!groups.has(heading)) groups.set(heading, Object.assign(document.createElement('optgroup'), { label: heading }));
        groups.get(heading).append(option);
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

const icon = (path) => `<svg viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><path d="${path}"/></svg>`;
export const TICK_ICON = icon('M3 8.5l3.5 3.5L13 4.5');
export const ARROW_ICON = icon('M1.5 8h12M9 3.5L13.5 8 9 12.5');
export const EDIT_ICON = '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M17 3a2.8 2.8 0 0 1 4 4L7.5 20.5 2 22l1.5-5.5z"/><path d="m15 5 4 4"/></svg>';
