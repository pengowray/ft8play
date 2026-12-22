// Receive audio from a (tr)uSDX over its USB serial port (see radio/trusdx_stream.js), as 12 kHz
// audio with timestamps, like the sound card's.

import { Resampler } from '../dsp/resample.js';
import { ArrivalClock } from '../dsp/arrival_clock.js';
import { RX_RATE } from '../radio/trusdx_stream.js';

const DC_SECONDS = 0.05; // averaging time for removing the constant offset of the samples

export class TrusdxAudioSource {
    /**
     * @param {{clock: import('../slot_clock.js').SlotClock, onAudio: (samples: Float32Array, startTime: number) => void,
     *          stream: import('../radio/trusdx_stream.js').TrusdxStream}} options
     */
    constructor({ clock, onAudio, stream }) {
        this.clock = clock;
        this.onAudio = onAudio;
        this.stream = stream;
        this.level = -Infinity; // peak level of the last chunk, dBFS
        this.arrival = new ArrivalClock(RX_RATE);
        // Passes 3.2 kHz. Copies of the signal from the conversion start at RX_RATE - 3.2 kHz
        // = 4.6 kHz, above the stopband edge and well above the decoder's range.
        this.resampler = new Resampler(RX_RATE, clock.mode.sampleRate, { passHz: 3200, stopHz: 4300 });
        this.dc = 0;
    }

    start() {
        this.stream.onAudio = (bytes) => this.onBytes(bytes, Date.now());
    }

    onBytes(bytes, now) {
        const samples = new Float32Array(bytes.length);
        const k = 1 / (DC_SECONDS * RX_RATE);
        let peak = 0;
        for (let i = 0; i < bytes.length; i++) {
            const v = (bytes[i] - 128) / 128;
            this.dc += (v - this.dc) * k;
            samples[i] = v - this.dc;
            peak = Math.max(peak, Math.abs(samples[i]));
        }
        this.level = 20 * Math.log10(peak || 1e-9);
        const startTime = this.arrival.add(bytes.length, now);
        const out = this.resampler.process(samples);
        if (out.length) this.onAudio(out, startTime + this.resampler.outputOffset * 1000 + this.clock.offsetMs);
    }

    stop() {
        this.stream.onAudio = null;
    }
}
