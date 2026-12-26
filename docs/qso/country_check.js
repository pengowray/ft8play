// Compares what is about to be transmitted with the frequencies that a country's amateurs may use
// (countries.js), and says what is wrong. No DOM.
//
// The check can only find something wrong. It doesn't know the user's licence class, power, or any
// other condition, so the page never says that transmitting is allowed.
//
// The user can confirm that their licence or permit allows it. That is saved, for one country and
// one band, dial frequency or limit.
//
// Events: 'change' (another country, or something was confirmed or not any more).

import { COUNTRIES } from './countries.js';
import { FT8_DIAL_FREQUENCIES, bandName, formatMHz } from './bands.js';
import { FIND_FROM_HZ, FIND_TO_HZ, SIGNAL_HZ, TX_FREQ_MAX_HZ, TX_FREQ_MIN_HZ } from './tx_freq.js';

/** The choice for a country that isn't in countries.js: nothing is checked. */
export const OTHER_COUNTRY = 'other';

// What follows a callsign and isn't a place, such as VK3ABC/P, W1AW/4 or VK3ABC/SOTA.
const NOT_A_PLACE = /^(\d+|[AMPR]|QRPP?|LH|LGT|FF|[A-Z]{4,})$/;
const AT_SEA_OR_IN_THE_AIR = /^(MM|AM)$/;

/**
 * The country that a callsign says it is used in, as a key of COUNTRIES. Null if the country isn't
 * in the table, or for an island or territory whose rules can be different (such as VK9).
 */
export function countryOfCall(call) {
    const [first, ...rest] = (call ?? '').trim().toUpperCase().split('/');
    if (rest.some((part) => AT_SEA_OR_IN_THE_AIR.test(part))) return null;
    // Of F/VK3ABC and VK3ABC/F, the shorter part is where the station is.
    const parts = [first, ...rest.filter((part) => part && !NOT_A_PLACE.test(part))];
    const place = parts.reduce((a, b) => (b.length < a.length ? b : a));
    const found = Object.entries(COUNTRIES).find(([, c]) => c.calls.test(place) && !c.notCalls?.test(place));
    return found?.[0] ?? null;
}

/**
 * The TX audio frequencies, from 200 to 2950 Hz, that keep the whole signal inside one of the
 * country's ranges, lowest first.
 * @returns {{from: number, to: number, edges: [number, number], needs?: string}[]} edges: of the range on
 *   the band, in Hz; needs: what the range can't be used without, such as "a permit"
 */
export function txRanges(code, dialHz) {
    return COUNTRIES[code].ranges.map(([fromKHz, toKHz, needs]) => {
        const edges = [fromKHz * 1000, toKHz * 1000];
        return {
            from: Math.max(TX_FREQ_MIN_HZ, edges[0] - dialHz),
            to: Math.min(TX_FREQ_MAX_HZ, edges[1] - dialHz - SIGNAL_HZ),
            edges, needs,
        };
    }).filter((r) => r.from <= r.to);
}

const inCountry = (code) => `${COUNTRIES[code].the ? 'the ' : ''}${COUNTRIES[code].name}`;

export class CountryCheck extends EventTarget {
    /** @param {{store: {get: (key: string) => string, set: (key: string, value: string) => void}}} options */
    constructor({ store }) {
        super();
        this.store = store;
        this.call = '';
        const chosen = store.get('country');
        this.chosen = chosen === OTHER_COUNTRY || COUNTRIES[chosen] ? chosen : ''; // '': the country of My call
        try { this.confirmed = new Set(JSON.parse(store.get('txConfirmed') || '[]')); } catch { this.confirmed = new Set(); }
    }

    /** The country that is checked, or null. */
    get code() {
        return this.chosen === OTHER_COUNTRY ? null : this.chosen || countryOfCall(this.call);
    }

    /** Its name, or '' if there is none. */
    get name() { return COUNTRIES[this.code]?.name ?? ''; }

    setCall(call) { this.update(() => { this.call = call; }); }

    /** @param {string} choice a key of COUNTRIES, OTHER_COUNTRY, or '' for the country of My call */
    choose(choice) {
        this.update(() => { this.chosen = choice; });
        this.store.set('country', choice);
    }

    update(change) {
        const before = this.code;
        change();
        if (this.code !== before) this.dispatchEvent(new CustomEvent('change'));
    }

    /**
     * What is wrong with transmitting on these frequencies, or null if the check finds nothing, or
     * can't be made (no country, or the dial frequency isn't known).
     * @returns {{kind: 'place'|'tx'|'needs', text: string, claim: string, confirmed: boolean, key: string, fixHz: number|null}|null}
     *   kind: 'tx' if another TX frequency would be right, or else another dial frequency is needed;
     *   claim: what the user can confirm that their licence allows, such as "TX on 60 m"; key: what is
     *   saved for it, which is the same at another dial frequency; fixHz: a TX frequency that is right
     */
    warningFor(dialHz, txHz) {
        const { code } = this;
        if (!code || !dialHz) return null;
        const country = inCountry(code), dial = formatMHz(dialHz);
        const [band] = [dialHz, dialHz + txHz, dialHz + txHz + SIGNAL_HZ].map(bandName).filter((b, _, all) => all.every((x) => x === b)); // the whole signal's
        const ranges = txRanges(code, dialHz);
        const now = ranges.find((r) => txHz >= r.from && txHz <= r.to);
        if (now && !now.needs) return null;

        const warning = (kind, text, claim, scope = claim, fixHz = null) => {
            const key = `${code} ${scope}`;
            return { kind, text, claim, fixHz, key, confirmed: this.confirmed.has(key) };
        };
        const free = ranges.filter((r) => !r.needs);
        if (now && !free.length) return warning('needs', `TX on ${band ?? dial} in ${country} needs ${now.needs}`, `TX on ${band ?? dial}`);
        const better = free.length ? free : ranges;
        if (!better.length) {
            const hasBand = COUNTRIES[code].ranges.some((r) => r.slice(0, 2).some((kHz) => bandName(kHz * 1000) === band));
            const place = band && !hasBand ? band : dial;
            return warning('place', `TX on ${place} is not allowed in ${country}`, `TX on ${place}`);
        }
        const distance = (r) => Math.max(r.from - txHz, txHz - r.to);
        const nearest = better.reduce((a, b) => (distance(b) < distance(a) ? b : a));
        const tooHigh = txHz > nearest.to;
        const [side, limit, edge] = tooHigh ? ['above', nearest.to, nearest.edges[1]] : ['below', nearest.from, nearest.edges[0]];
        return warning('tx',
            now ? `TX ${side} ${limit} Hz on ${dial} in ${country} needs ${now.needs}` : `TX ${side} ${limit} Hz on ${dial} is not allowed in ${country}`,
            `TX ${side} ${limit} Hz`, `TX ${side} ${formatMHz(edge)}`, middle(nearest));
    }

    /** Whether transmitting has to wait until the user confirms it or changes a frequency. */
    stops(dialHz, txHz) {
        const warning = this.warningFor(dialHz, txHz);
        return !!warning && !warning.confirmed;
    }

    /** The user's licence or permit allows what the warning is about, or (on = false) it doesn't. */
    confirm(warning, on) {
        if (on) this.confirmed.add(warning.key); else this.confirmed.delete(warning.key);
        this.store.set('txConfirmed', JSON.stringify([...this.confirmed]));
        this.dispatchEvent(new CustomEvent('change'));
    }

    /**
     * The FT8 dial frequencies in the order of the list, each with its heading or null. With a
     * country, the ones that some countries don't allow are in the main list or under a heading
     * that says so for this country.
     * @returns {{hz: number, heading: string|null}[]}
     */
    dialChoices() {
        const { code } = this;
        const main = [], national = [], needs = [], notAllowed = [];
        for (const { hz, usedIn, someCountries } of FT8_DIAL_FREQUENCIES) {
            const ranges = code ? txRanges(code, hz) : null;
            if (ranges && !ranges.length) notAllowed.push({ hz, heading: `TX not allowed in ${inCountry(code)}` });
            else if (ranges?.every((r) => r.needs)) needs.push({ hz, heading: `TX in ${inCountry(code)} needs ${ranges[0].needs}` });
            else if (usedIn && !(code && someCountries)) national.push({ hz, heading: usedIn });
            else main.push({ hz, heading: null });
        }
        if (code) main.sort((a, b) => a.hz - b.hz);
        return [...main, ...needs, ...national, ...notAllowed];
    }
}

/** The middle of a range of TX frequencies, inside the part that SSB filters pass; or null. */
function middle({ from, to }) {
    const low = Math.max(from, FIND_FROM_HZ), high = Math.min(to, FIND_TO_HZ);
    const hz = Math.round((low + high) / 2 / 10) * 10;
    return hz >= low && hz <= high ? hz : null;
}
