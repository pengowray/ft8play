// The Dial frequency list in the receive panel, and a note after it when choosing a
// frequency does something other than tune the chosen input or radio. Shown for the inputs that
// use a radio, an RTL-SDR or a HackRF, and whenever CAT is connected. It is the only place that shows the
// frequency while receiving.

import { $, dialOptions } from './dom.js';

const TEXT = {
    unset: 'Not set',
    notConnected: 'Not connected',
    note: {
        logOnly: 'For the log only. Choose the frequency the radio is on.',
        both: (sdr) => `Tunes the radio. The ${sdr} follows the radio.`,
    },
};

export class DialControl {
    /**
     * @param {{dial: import('../dial.js').Dial, cat: () => boolean}} options
     *   cat: true while radio control reads and sets the radio's frequency
     */
    constructor({ dial, cat }) {
        this.dial = dial;
        this.cat = cat;
        this.field = $('dial-field');
        this.select = $('dial');
        this.note = $('dial-note');
        this.kind = null;
        this.select.addEventListener('change', () => dial.set(this.select.value));
        dial.addEventListener('change', () => this.render(this.kind));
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
        const options = dialOptions(hz, TEXT.unset);
        if (document.activeElement !== this.select) {
            this.select.replaceChildren(...options);
        } else if (![...this.select.options].some((o) => o.value === String(hz ?? ''))) {
            // The user may have the list open, so only add the missing choice (always the first).
            this.select.prepend(options[0]);
        }
        this.select.value = hz ?? '';
        this.note.textContent = sdr && cat ? TEXT.note.both(sdr) : sdr || cat ? '' : TEXT.note.logOnly;
    }
}
