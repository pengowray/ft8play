// The Dial frequency list in the receive panel, and a note after it when choosing a
// frequency does something other than tune the chosen input or radio. Shown for the inputs that
// use a radio, an RTL-SDR or a HackRF, and whenever CAT is connected. It is the only place that shows the
// frequency while receiving.

import { $, dialOptions, placeName } from './dom.js';
import { bandName } from '../bands.js';

const TEXT = {
    unset: 'Not set',
    notConnected: 'Not connected',
    note: {
        logOnly: 'Choose the frequency that the radio is tuned to. This list does not tune it.',
        both: (sdr) => `Tunes the radio. The ${sdr} follows the radio.`,
        refused: (hz, now) => `The radio did not change to ${placeName(hz, [now])}. It is still on ${placeName(now, [hz])}.`
            + (bandName(hz) === bandName(now) ? '' : ` It may not have the ${bandName(hz)} band.`),
    },
};

export class DialControl {
    /**
     * @param {{dial: import('../dial.js').Dial, country: import('../country_check.js').CountryCheck, cat: () => boolean}} options
     *   cat: true while radio control reads and sets the radio's frequency
     */
    constructor({ dial, country, cat }) {
        this.dial = dial;
        this.country = country;
        this.cat = cat;
        this.field = $('dial-field');
        this.select = $('dial');
        this.note = $('dial-note');
        this.kind = null;
        this.refusedHz = null; // the radio did not go to this frequency when the user chose it
        this.select.addEventListener('change', () => dial.set(this.select.value));
        dial.addEventListener('change', () => { this.refusedHz = null; this.render(this.kind); });
    }

    /** The radio stayed on its frequency, which is the dial's again. Said until the dial changes. */
    showRefused(hz) {
        this.refusedHz = hz;
        this.render(this.kind);
    }

    /** @param {string} kind the chosen input: 'soundcard', 'qmx', 'trusdx', 'rtlsdr', 'hackrf', 'test' or 'file' */
    render(kind) {
        this.kind = kind;
        const cat = this.cat();
        const sdr = { rtlsdr: 'RTL-SDR', hackrf: 'HackRF' }[kind];
        const ownCat = kind === 'qmx' || kind === 'trusdx'; // Start receiving connects radio control
        this.field.hidden = !(sdr || kind === 'soundcard' || ownCat || cat);
        if (this.field.hidden) return;

        // The radio's own frequency is used, so there is nothing to choose until it connects.
        // The list is shown anyway, so that Start receiving doesn't move when it appears.
        const waiting = ownCat && !cat;
        this.select.disabled = waiting;
        if (waiting) {
            this.select.replaceChildren(new Option(TEXT.notConnected, ''));
            this.note.textContent = '';
            return;
        }

        const hz = this.dial.hz;
        const options = dialOptions(hz, TEXT.unset, this.country.dialChoices());
        if (document.activeElement !== this.select) {
            this.select.replaceChildren(...options);
        } else if (![...this.select.options].some((o) => o.value === String(hz ?? ''))) {
            // The user may have the list open, so only add the missing choice (always the first).
            this.select.prepend(options[0]);
        }
        this.select.value = hz ?? '';
        const refused = cat && this.refusedHz;
        this.note.classList.toggle('refused', !!refused);
        this.note.textContent = refused ? TEXT.note.refused(refused, hz) : sdr && cat ? TEXT.note.both(sdr) : sdr || cat ? '' : TEXT.note.logOnly;
    }
}
