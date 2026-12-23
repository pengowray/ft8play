// Transmits with the HackRF that the page is receiving from. This is a Transmitter output that has
// its own ptt(), which connectPtt uses in place of radio control's. No DOM.
//
// The HackRF has no filter for harmonics, so transmitting has to be confirmed first: loadBand is the
// band for which the user said that a dummy load or a low-pass filter is connected.

import { bandName } from '../bands.js';

export class HackRfOutput {
    constructor() {
        this.source = null;     // the running HackRfSource
        this.gainDb = 0;
        this.loadBand = null;
        this.message = null;    // the next transmission
        this.wanted = null;     // token of the transmission that is on or starting
        this.pttOn = false;     // transmitting, or not yet known to have stopped
    }

    get band() {
        return bandName(this.source?.dialHz);
    }

    /**
     * Why it can't transmit, or null: 'stopped' (the HackRF isn't in use), 'firmware' (too old),
     * 'band' (the dial frequency is outside the amateur bands) or 'load' (not confirmed).
     */
    get blocker() {
        if (!this.source) return 'stopped';
        if (!this.source.hackrf.canTransmit) return 'firmware';
        if (!this.band) return 'band';
        return this.loadBand === this.band ? null : 'load';
    }

    confirm(on) {
        this.loadBand = on ? this.band : null;
    }

    /** The HackRF was tuned: another band has to be confirmed, also after coming back to this one. */
    tuned() {
        if (this.loadBand !== this.band) this.loadBand = null;
    }

    async setGain(db) {
        this.gainDb = db;
        await this.source?.hackrf.setTxGain(db);
    }

    /** Sets the next transmission (see Transmitter.output). */
    book({ tones, freqHz, startsAt, symbolSeconds }) {
        this.message = { tones, audioHz: freqHz, startsAt, symbolSeconds };
    }

    /** Starts or stops the transmission. Throws if the HackRF can't be reached. */
    async ptt(on) {
        const { source, message } = this;
        if (on) {
            if (this.blocker) throw new Error(`the HackRF is not ready to transmit (${this.blocker})`);
            const wanted = this.wanted = {};
            this.pttOn = true;
            source.transmitting = true;
            source.level = -Infinity;
            source.hackrf.txGainDb = this.gainDb;
            await source.hackrf.transmit({ ...message, dialHz: source.dialHz }, () => this.wanted !== wanted);
            return;
        }
        this.wanted = null;
        if (source) { // or else it is closed, which stops the transmission
            source.transmitting = false;
            await source.receive();
        }
        if (!this.wanted) this.pttOn = false;
    }

    /** For when the page is closing. */
    unkeyNow() {
        this.wanted = null;
        if (this.pttOn) this.source?.hackrf.stopNow();
    }
}
