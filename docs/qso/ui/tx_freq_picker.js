// Setting my transmit frequency on the waterfall: a click there, or the Set TX to clear spot
// button. A line below the waterfall reports the change for a few seconds, with Undo. The frequency
// is marked as occupied while other stations are received on it.

import { findClearTxFreq, isOccupied, occupantOf, slotsToCheck } from '../tx_freq.js';
import { $ } from './dom.js';

const MESSAGE_MS = 10000;

const TEXT = {
    refused: (why) => `TX not changed. ${why}`,
    changed: (from, to) => `TX changed from ${from} to ${to} Hz`,
    moved: (hz) => `TX set to clear spot: ${hz} Hz`,
    kept: (hz) => `TX is already on a clear spot: ${hz} Hz`,
    busy: (hz) => `No clear spot. TX set to ${hz} Hz`,
    busyKept: (hz) => `No clear spot. TX is still ${hz} Hz`,
    notAllowed: () => 'No clear spot in the TX range that is allowed',
    title: 'Moves your signal to the widest gap between 300 and 2700 Hz, unless your TX frequency is already clear.',
    disabledTitle: 'Available after one full 15-second slot is received.',
};

export class TxFreqPicker {
    /**
     * @param {object} deps
     * @param {import('../waterfall.js').Waterfall} deps.waterfall
     * @param {import('./tx_settings.js').TxSettings} deps.settings
     * @param {import('./tx_rules.js').TxRules} deps.rules
     * @param {import('../qso_controller.js').QsoController} deps.qso
     * @param {() => boolean} deps.receiving
     */
    constructor({ waterfall, settings, rules, qso, receiving }) {
        Object.assign(this, { waterfall, settings, rules, qso, receiving });
        this.previous = null; // the frequency that Undo sets
        this.clicked = false; // the last change was a click

        waterfall.onPickFreq = (hz) => this.pick(hz);
        waterfall.onDoubleClick = () => { if (this.clicked) this.undo(); };
        settings.onTxChange = () => this.renderOccupied();
        $('tx-find').addEventListener('click', () => this.find());
        $('tx-freq').addEventListener('change', () => this.apply(Number($('tx-freq').value), ''));
        $('tx-undo').addEventListener('click', () => {
            this.undo();
            $('tx-find').focus({ preventScroll: true }); // Undo is hidden now
        });
        this.render();
    }

    /** Whether other stations were received on my transmit frequency in one slot. */
    occupiedIn(slot) {
        const received = this.waterfall.history.recentSlots(3).filter((s) => s.key === slot);
        return isOccupied(this.input(received), this.qso.txFreqHz);
    }

    pick(hz) {
        const from = this.qso.txFreqHz;
        this.clicked = hz !== from;
        if (this.clicked) this.set(hz, TEXT.changed(from, hz));
        else this.showMessage('');
    }

    /** Returns the text of the result, which is also shown below the waterfall; or null. */
    find() {
        const from = this.qso.txFreqHz;
        const found = findClearTxFreq({ ...this.input(this.slots().toFind), current: from, allowed: (hz) => this.rules.mayUse(hz) });
        if (!found) return null;
        this.clicked = false;
        const text = TEXT[found.hz === from && found.result === 'busy' ? 'busyKept' : found.result](found.hz);
        if (found.hz === from) this.showMessage(text);
        else this.set(found.hz, text);
        this.waterfall.showFreq(found.hz);
        return text;
    }

    slots() {
        const { clock, sent } = this.qso;
        return slotsToCheck((count) => this.waterfall.history.recentSlots(count), {
            sent: sent.map((t) => t.slot),
            isMine: (slot) => clock.isEvenSlot(slot) === this.settings.txEven,
        });
    }

    input(slots) {
        const { minFreq, binHz } = this.waterfall.geometry ?? {};
        return { slots, minFreq, binHz };
    }

    set(hz, text) {
        this.apply(hz, text, this.qso.txFreqHz);
    }

    undo() {
        if (this.previous != null) this.apply(this.previous, '');
        else this.showMessage('');
    }

    /** Sets the frequency and shows the text, with Undo to `previous`; or says why it wasn't set. */
    apply(hz, text, previous = null) {
        const refused = this.settings.setTxFreq(hz);
        if (refused) this.showMessage(TEXT.refused(refused));
        else this.showMessage(text, previous);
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
        const ready = this.receiving() && this.slots().toFind.length > 0;
        $('tx-find').disabled = !ready;
        $('tx-find').title = ready ? TEXT.title : TEXT.disabledTitle;
        this.renderOccupied();
    }

    renderOccupied() {
        const { inMySlots } = this.slots();
        const hz = this.qso.txFreqHz;
        const occupied = this.receiving() && isOccupied(this.input(inMySlots), hz);
        // "TX is already on a clear spot" may still be shown. A line with Undo stays.
        if (occupied && !this.occupied && this.previous == null) this.showMessage('');
        this.occupied = occupied;
        $('tx-find').classList.toggle('primary', occupied);
        this.waterfall.setTxOccupied(occupied, occupantOf(inMySlots, hz));
        this.settings.setTxOccupied(occupied, occupantOf(inMySlots, hz));
    }
}
