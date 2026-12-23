// HackRF input: turns the HackRF's IQ samples into upper-sideband audio at 12 kHz with timestamps,
// and goes back to receiving after each transmission. No DOM.

import { ArrivalClock } from '../dsp/arrival_clock.js';
import { IqToUsbAudio } from '../dsp/iq_to_audio.js';
import { SAMPLE_RATE, OFFSET_HZ } from '../radio/hackrf.js';

export class HackRfSource {
    /**
     * @param {{clock: import('../slot_clock.js').SlotClock, onAudio: (samples: Float32Array, startTime: number) => void,
     *          hackrf: import('../radio/hackrf.js').HackRf, dialHz: number, gainDb: number}} options
     *   hackrf: not opened yet; this source opens and closes it
     */
    constructor({ clock, onAudio, hackrf, dialHz, gainDb }) {
        Object.assign(this, { clock, onAudio, hackrf, dialHz, gainDb });
        this.level = -Infinity; // peak IQ level of the last block, dBFS
        this.transmitting = false;
    }

    async start() {
        const { hackrf } = this;
        try {
            await hackrf.open();
            await hackrf.setRxGain(this.gainDb);
            await this.receive();
        } catch (err) {
            await hackrf.close().catch(() => {});
            throw err;
        }
    }

    async receive() {
        this.arrivals = new ArrivalClock(12000);
        this.converter = new IqToUsbAudio({ inputRate: SAMPLE_RATE, offsetHz: OFFSET_HZ });
        this.hackrf.onSamples = (iq) => this.convert(iq);
        await this.hackrf.receive(this.dialHz);
    }

    convert(iq) {
        const now = Date.now();
        let peak = 0;
        for (let i = 0; i < iq.length; i++) {
            const v = Math.abs(iq[i]);
            if (v > peak) peak = v;
        }
        this.level = 20 * Math.log10(peak / 128 || 1e-9);
        const audio = this.converter.processI8(iq);
        const startTime = this.arrivals.add(audio.length, now) - this.converter.delayMs;
        this.onAudio(audio, startTime + this.clock.offsetMs);
    }

    /** Retunes. During a transmission, this applies when receiving starts again. */
    async setDial(hz) {
        this.dialHz = hz;
        if (!this.transmitting) await this.hackrf.receive(hz);
    }

    async setGain(gainDb) {
        this.gainDb = gainDb;
        await this.hackrf.setRxGain(gainDb);
    }

    async stop() {
        await this.hackrf.close();
    }
}
