// Setting my transmit frequency on the waterfall: a click there, or the Set TX to clear spot
// button. A line below the waterfall reports the change for a few seconds, with Undo.

import { findClearTxFreq } from '../tx_freq.js';
import { $ } from './dom.js';

const MESSAGE_MS = 10000;
const SLOTS_TO_CHECK = 4;

const TEXT = {
    changed: (from, to) => `TX changed from ${from} to ${to} Hz`,
    moved: (hz) => `TX set to clear spot: ${hz} Hz`,
    kept: (hz) => `TX is already on a clear spot: ${hz} Hz`,
    busy: (hz) => `No clear spot. TX set to ${hz} Hz`,
    busyKept: (hz) => `No clear spot. TX is still ${hz} Hz`,
    title: 'Moves your signal to the widest gap between 300 and 2700 Hz, unless your TX frequency is already clear. Checks the latest 4 slots.',
    disabledTitle: 'Available after one full 15-second slot is received.',
};

export class TxFreqPicker {
    /**
     * @param {object} deps
     * @param {import('../waterfall.js').Waterfall} deps.waterfall
     * @param {import('./transmit_panel.js').TransmitPanel} deps.transmit
     * @param {import('../qso_controller.js').QsoController} deps.qso
     * @param {() => boolean} deps.receiving
     */
    constructor({ waterfall, transmit, qso, receiving }) {
        Object.assign(this, { waterfall, transmit, qso, receiving });
        this.previous = null; // the frequency that Undo sets
        this.clicked = false; // the last change was a click

        waterfall.onPickFreq = (hz) => this.pick(hz);
        waterfall.onDoubleClick = () => { if (this.clicked) this.undo(); };
        $('tx-find').addEventListener('click', () => this.find());
        $('tx-freq').addEventListener('change', () => this.showMessage(''));
        $('tx-undo').addEventListener('click', () => {
            this.undo();
            $('tx-find').focus({ preventScroll: true }); // Undo is hidden now
        });
        this.render();
    }

    pick(hz) {
        const from = this.qso.txFreqHz;
        this.clicked = hz !== from;
        if (this.clicked) this.set(hz, TEXT.changed(from, hz));
        else this.showMessage('');
    }

    find() {
        const from = this.qso.txFreqHz;
        const found = findClearTxFreq({ ...this.input(), current: from });
        if (!found) return;
        this.clicked = false;
        if (found.hz === from) this.showMessage(TEXT[found.result === 'busy' ? 'busyKept' : 'kept'](from));
        else this.set(found.hz, TEXT[found.result](found.hz));
        this.waterfall.showFreq(found.hz);
    }

    /** The latest slots, without the ones I transmitted in: a radio doesn't receive then. */
    input() {
        const own = new Set(this.qso.sent.map((t) => t.slot));
        return this.waterfall.recentSlots(SLOTS_TO_CHECK, (slot) => own.has(slot));
    }

    set(hz, text) {
        const from = this.qso.txFreqHz;
        this.transmit.setTxFreq(hz);
        this.showMessage(text, from);
    }

    undo() {
        if (this.previous != null) this.transmit.setTxFreq(this.previous);
        this.showMessage('');
    }

    showMessage(text, previous = null) {
        this.previous = previous;
        if (!text) this.clicked = false;
        $('tx-freq-text').textContent = text;
        $('tx-undo').hidden = previous == null;
        $('tx-freq-message').classList.toggle('empty', !text);
        clearTimeout(this.timer);
        if (text) this.timer = setTimeout(() => this.expire(), MESSAGE_MS);
    }

    expire() {
        // Not while Undo is about to be used.
        if ($('tx-freq-message').matches(':hover, :focus-within')) this.timer = setTimeout(() => this.expire(), 1000);
        else this.showMessage('');
    }

    /** Called when receiving starts or stops, and after each slot. */
    render() {
        const ready = this.receiving() && this.input().slots.length > 0;
        $('tx-find').disabled = !ready;
        $('tx-find').title = ready ? TEXT.title : TEXT.disabledTitle;
    }
}
