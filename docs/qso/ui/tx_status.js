// The line under Enable transmit: why nothing can be sent, what to press next, or the result of a press. It is
// { text, title, onClick }: a link, or only the text without onClick. The tooltip (title) is optional.

import { MAX_CALL_LENGTH } from '../callsigns.js';
import { OTHER_COUNTRY } from '../country_check.js';
import { $ } from './dom.js';

const RESULT_MS = 10000; // how long the result of a link that sets the TX frequency is shown

// What is missing (see QsoController.blocker): the field to fill in, and the text.
const BLOCKED = {
    call: { field: 'my-call', text: (action) => `Enter My call to ${action}` },
    validCall: { field: 'my-call', text: () => 'Enter a valid callsign in My call' },
    shortCall: { field: 'my-call', text: () => `Shorten My call to ${MAX_CALL_LENGTH} characters or fewer` },
    grid: { field: 'my-grid', text: (action) => `Enter My grid, such as FN42, to ${action}` },
};

// Why the HackRF can't transmit yet (see HackRfOutput.blocker).
const HACKRF_BLOCKED = {
    stopped: { field: 'rx-toggle', text: () => 'Press Start receiving to transmit' },
    load: { field: 'tx-load', text: () => 'Confirm the dummy load or filter to transmit' },
    band: { field: 'dial', text: () => 'Choose a dial frequency in an amateur band to transmit' },
    firmware: { field: null, text: () => 'To transmit, update the HackRF to firmware 2022.09.1 or later' },
};

/** A link, or only the text without onClick. */
export function toNode({ text, title = '', onClick }) {
    if (!onClick) return Object.assign(document.createElement('span'), { textContent: text, title });
    const button = Object.assign(document.createElement('button'), { type: 'button', className: 'link', textContent: text });
    button.addEventListener('click', onClick);
    return button;
}

export class TxStatus {
    /**
     * @param {{qso: import('../qso_controller.js').QsoController, radio: import('../radio/radio_control.js').RadioControl,
     *          dial: import('../dial.js').Dial, country: import('../country_check.js').CountryCheck,
     *          rules: import('./tx_rules.js').TxRules, settings: import('./tx_settings.js').TxSettings, testMode: () => boolean,
     *          onSetClear: () => string|null, goTo: (id: string) => void}} options see TransmitPanel
     */
    constructor({ qso, radio, dial, country, rules, settings, testMode, onSetClear, goTo }) {
        Object.assign(this, { qso, radio, dial, country, rules, settings, testMode, onSetClear, goTo });
        this.result = null; // the result of a link that sets the TX frequency: { text, until, txFreqHz }
    }

    /** Set TX to clear spot, here as well: the button and its result can be out of view. */
    setClearLink() {
        return this.setTxLink('Set TX to clear spot', () => this.onSetClear());
    }

    /** A link that sets the TX frequency. @param {() => string|null} set returns the text of the result */
    setTxLink(text, set) {
        return {
            text,
            onClick: () => {
                const text = set();
                this.result = text && { text, until: performance.now() + RESULT_MS, txFreqHz: this.qso.txFreqHz };
                $('tx-status').focus({ preventScroll: true }); // the link is replaced by the result
            },
        };
    }

    /** What is missing, with a link to the field if there is one. */
    blockerLink(blocker, action) {
        const { field, text } = BLOCKED[blocker] ?? HACKRF_BLOCKED[blocker];
        return { text: text(action), onClick: field && (() => this.goTo(field)) };
    }

    /** A link to the Dial frequency list. The list can't be used until a QMX or (tr)uSDX is connected. */
    dialLink(text, textToConnect) {
        if ($('dial').disabled) return { text: textToConnect, onClick: () => this.goTo('rx-toggle') };
        return { text, onClick: $('dial-field').hidden ? null : () => this.goTo('dial') };
    }

    /** The way to transmit in spite of `warning`, other than confirming it. */
    rulesLink({ kind, fixHz }) {
        if (kind !== 'tx' || !fixHz) {
            return this.dialLink(
                this.settings.hackrf || this.radio.radio ? 'Choose another dial frequency to transmit' : 'Tune the radio to another frequency, then set Dial frequency',
                'Press Start receiving to read the radio\'s frequency',
            );
        }
        if (!$('tx-find').disabled) return this.setClearLink();
        return this.setTxLink(`Set TX to ${fixHz} Hz`, () => {
            this.settings.setTxFreq(fixHz);
            return `TX set to ${fixHz} Hz`;
        });
    }

    /** What the user has to set before the country's rules can be checked, or null. */
    uncheckedLink() {
        const { country } = this;
        if (this.testMode() || country.chosen === OTHER_COUNTRY) return null;
        if (!country.code) return { text: 'Rules not checked: set Country', onClick: () => this.goTo('my-country') };
        if (this.dial.hz || $('dial-field').hidden) return null;
        return this.dialLink('Rules not checked: set Dial frequency', 'Rules not checked: press Start receiving');
    }

    /**
     * Call about 10 times a second.
     * @param {{blocker: string|null, noAnswer: {text: string, title?: string}|null}} now
     *   blocker: see TransmitPanel.blocker; noAnswer: why the selected message can't be answered
     */
    render({ blocker, noAnswer }) {
        const { qso, settings, result } = this;
        const setClear = qso.cqPaused && settings.occupied && !$('tx-find').disabled;
        if (result && (qso.enabled || performance.now() > result.until || qso.txFreqHz !== result.txFreqHz)) this.result = null;
        const status = blocker === 'rules' ? this.rulesLink(this.rules.warning)
            : blocker ? this.blockerLink(blocker, 'transmit')
            : this.result ? { text: this.result.text }
            : setClear ? this.setClearLink()
            : qso.enabled ? { text: 'To stop, press Halt TX' }
            : qso.stoppedQso ? { text: `QSO with ${qso.stoppedQso} abandoned, not logged` }
            : !qso.next && noAnswer && $('answer').offsetParent ? noAnswer // otherwise it is beside Answer in Band activity
            : !qso.next ? { text: 'Call CQ or answer a station to transmit' }
            : this.uncheckedLink() ?? { text: '' }; // the current step says what to press
        // Not when it is the same, so that the link isn't replaced while it is being pressed.
        if (status.text === this.shown?.text && status.title === this.shown.title && !status.onClick === !this.shown.onClick) return;
        this.shown = status;
        $('tx-status').replaceChildren(toNode(status));
    }
}
