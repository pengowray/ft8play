// What the rules of the user's country have against the frequencies that the page would transmit on, and the
// warning above Enable transmit, which the user can confirm. The rules themselves are in country_check.js.

import { RULES_CHECKED_ON } from '../countries.js';
import { $ } from './dom.js';

export class TxRules {
    /**
     * @param {{qso: import('../qso_controller.js').QsoController, dial: import('../dial.js').Dial,
     *          country: import('../country_check.js').CountryCheck, testMode: () => boolean}} options
     */
    constructor({ qso, dial, country, testMode }) {
        Object.assign(this, { qso, dial, country, testMode });
        $('tx-limit-confirm').addEventListener('change', (e) => country.confirm(this.warning, e.target.checked));
    }

    /** What the country's rules have against a TX frequency now, or null. Nothing in test mode. */
    warningAt(txHz) {
        return this.testMode() ? null : this.country.warningFor(this.dial.hz, txHz);
    }

    get warning() { return this.warningAt(this.qso.txFreqHz); }

    /** Whether the page transmits on a TX frequency now: false if the rules are against it and the
        user hasn't confirmed that their licence or permit allows it. */
    mayUse(txHz) {
        const warning = this.warningAt(txHz);
        return !warning || warning.confirmed;
    }

    /** What the country's rules have against transmitting now, above Enable transmit. */
    render() {
        const { warning } = this;
        $('tx-limit').hidden = !warning;
        if (!warning) return;
        const text = $('tx-limit-text');
        if (text.textContent !== warning.text) text.textContent = warning.text; // read out once
        $('tx-limit-confirm').checked = warning.confirmed;
        $('tx-limit-claim').textContent = `My licence or permit allows ${warning.claim}`;
        $('tx-limit-date').textContent = `Based on the rules as of ${RULES_CHECKED_ON}`;
    }
}
