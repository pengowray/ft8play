// Timestamps for audio that arrives without a clock of its own, such as samples over a serial
// port: only the arrival time of each chunk and the nominal sample rate are known. No DOM.
//
// A chunk can arrive late (USB and event-loop delays) but never early, so over a few seconds the
// chunk that arrived soonest relative to the sample count gives the best estimate. Times run on
// smoothly from the sample count, and are corrected when they are more than TOLERANCE_MS from
// that estimate: when the radio dropped samples, or its sample rate isn't quite the nominal one.

const WINDOW_MS = 4000;
const TOLERANCE_MS = 25;
const GAP_MS = 500; // a longer pause (such as a transmission) starts again

export class ArrivalClock {
    /** @param {number} rate nominal sample rate (Hz) */
    constructor(rate) {
        this.msPerSample = 1000 / rate;
        this.reset();
    }

    reset() {
        this.count = 0;       // samples received
        this.anchor = null;   // time (ms) of sample 0
        this.recent = [];     // { now, anchor } implied by each recent chunk
    }

    /**
     * @param {number} n samples that have just arrived
     * @param {number} now arrival time (ms)
     * @returns {number} time (ms) of the first of them
     */
    add(n, now) {
        if (this.recent.length && now - this.recent.at(-1).now > GAP_MS) this.reset();
        const first = this.count;
        this.count += n;
        this.recent.push({ now, anchor: now - this.count * this.msPerSample });
        while (now - this.recent[0].now > WINDOW_MS) this.recent.shift();
        const best = this.recent.reduce((min, r) => Math.min(min, r.anchor), Infinity);
        if (this.anchor == null || Math.abs(best - this.anchor) > TOLERANCE_MS) this.anchor = best;
        return this.anchor + first * this.msPerSample;
    }
}
