// Amateur bands: the usual FT8 dial frequencies, and which band a frequency is in. No DOM.

/**
 * Common FT8 dial frequencies (upper sideband): WSJT-X 3.0's preferred ones up to 70 cm,
 * 432.313 MHz from Australia's 2026 band plan, and those that Japanese stations use for contacts
 * within Japan. bandName() gives their bands. ADIF import also uses this list, to split a QSO's
 * frequency into dial and audio frequency, so any two must be more than 3 kHz apart.
 *
 * usedIn: the heading that the frequency is listed under. It is set for bands that many countries
 * don't allow (for example, Australia and Japan have no 60 m band), and for frequencies that one
 * country uses besides or instead of the usual ones. These frequencies come last.
 * someCountries: the heading is only for when the page doesn't know the user's country (see
 * CountryCheck.dialChoices).
 */
export const FT8_DIAL_FREQUENCIES = [
    { hz: 1840000 },
    { hz: 3573000 },
    { hz: 7074000 },
    { hz: 10136000 },
    { hz: 14074000 },
    { hz: 18100000 },
    { hz: 21074000 },
    { hz: 24915000 },
    { hz: 28074000 },
    { hz: 50313000 },
    { hz: 144174000 },
    { hz: 432174000 },
    { hz: 5357000, usedIn: 'Used in some countries', someCountries: true },
    { hz: 70154000, usedIn: 'Used in some countries of ITU Region 1', someCountries: true },
    { hz: 222174000, usedIn: 'Used in some countries of ITU Region 2', someCountries: true },
    { hz: 432313000, usedIn: 'Used in Australia' },
    { hz: 3531000, usedIn: 'Used in Japan' },
    { hz: 7041000, usedIn: 'Used in Japan' },
    { hz: 144460000, usedIn: 'Used in Japan' },
    { hz: 430510000, usedIn: 'Used in Japan' },
];

// Band edges in Hz, as in the ADIF specification's Band enumeration (HF to 70 cm).
const BAND_EDGES = [
    ['160m', 1.8e6, 2.0e6],
    ['80m', 3.5e6, 4.0e6],
    ['60m', 5.06e6, 5.45e6],
    ['40m', 7.0e6, 7.3e6],
    ['30m', 10.1e6, 10.15e6],
    ['20m', 14.0e6, 14.35e6],
    ['17m', 18.068e6, 18.168e6],
    ['15m', 21.0e6, 21.45e6],
    ['12m', 24.89e6, 24.99e6],
    ['10m', 28.0e6, 29.7e6],
    ['6m', 50e6, 54e6],
    ['4m', 70e6, 71e6],
    ['2m', 144e6, 148e6],
    ['1.25m', 222e6, 225e6],
    ['70cm', 420e6, 450e6],
];

/** ADIF band name for a frequency, e.g. '20m' for 14,075,500 Hz; null outside the bands. */
export function adifBand(hz) {
    if (hz == null) return null;
    return BAND_EDGES.find(([, lo, hi]) => hz >= lo && hz <= hi)?.[0] ?? null;
}

/** Band name as the page shows it, e.g. '20 m'; null outside the bands. */
export function bandName(hz) {
    return bandLabel(adifBand(hz));
}

/** e.g. "14.074 MHz"; more decimals only when the frequency needs them ("14.0745 MHz"). */
export function formatMHz(hz, digits) {
    if (digits == null) digits = hz % 1000 === 0 ? 3 : hz % 100 === 0 ? 4 : 6;
    return `${(hz / 1e6).toFixed(digits)}\u00a0MHz`; // no line break before the unit
}

/** An ADIF band name as the page shows it: '20m' is '20 m'. */
export function bandLabel(band) {
    return band?.replace(/^([\d.]+)(c?m)$/, '$1 $2') ?? null;
}
