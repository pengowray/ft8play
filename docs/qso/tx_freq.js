// My transmit audio frequency: its limits, and finding one without other signals.
// The frequency is the left edge of the signal, which is 50 Hz wide.

export const SIGNAL_HZ = 50; // width of an FT8 signal (8 tones)
export const TX_FREQ_MIN_HZ = 200;
export const TX_FREQ_MAX_HZ = 2950;
const STEP_HZ = 10;

/** The frequency that a click at `hz` in the waterfall sets. */
export function snapTxFreq(hz) {
    return Math.max(TX_FREQ_MIN_HZ, Math.min(TX_FREQ_MAX_HZ, Math.round(hz / STEP_HZ) * STEP_HZ));
}

// Many SSB filters pass about 300 to 2700 Hz, so only that part is searched. A receiver with a
// narrower filter is recognised by its much weaker noise outside the filter.
const SEARCH_FROM_HZ = 300;
const SEARCH_TO_HZ = 2700 - SIGNAL_HZ;
const OUTSIDE_FILTER = 0.25;  // 6 dB below the typical noise
const NOISE_RANGE_HZ = 400;   // the noise level at a frequency is taken from this far on both sides
const SIGNAL_RATIO = 1.3;     // power in 50 Hz, relative to the noise there. In white noise the slot averages stay below it
const ENOUGH_MARGIN_HZ = 20;  // a clear frequency with this much space on both sides is kept

const LINEAR = Float64Array.from({ length: 256 }, (_, v) => 10 ** (v / 20)); // waterfall value (half dB steps) to power
const quantile = (values, q) => [...values].sort((a, b) => a - b)[Math.floor(q * (values.length - 1))];

/**
 * A transmit frequency without signals in any of the given slots: the middle of the widest gap.
 * @param {object} input
 * @param {Array<{rows: Uint8Array[], freqs: number[]}>} input.slots waterfall rows (values in half
 *   dB) and decoded frequencies of the slots to look at; leave out the slots I transmitted in
 * @param {number} input.minFreq frequency of a row's first value
 * @param {number} input.binHz distance between a row's values
 * @param {number} input.current my transmit frequency now
 * @returns {{hz: number, result: 'moved'|'kept'|'busy'}|null} 'kept': the current frequency is
 *   clear; 'busy': there is no clear one, and hz has the weakest signals. Null without slots.
 */
export function findClearTxFreq({ slots, minFreq, binHz, current }) {
    if (!slots.length) return null;
    const freqs = [];
    for (let hz = SEARCH_FROM_HZ; hz <= SEARCH_TO_HZ; hz += STEP_HZ) freqs.push(hz);
    const near = NOISE_RANGE_HZ / STEP_HZ;
    const level = freqs.map(() => 0); // the strongest slot's power relative to the noise
    const usable = freqs.map(() => true);
    const decoded = freqs.map((hz) => slots.some((s) => s.freqs.some((f) => Math.abs(f - hz) < SIGNAL_HZ)));

    for (const { rows } of slots) {
        // Average power of each bin, with every row scaled to its own median: the receiver's gain may vary.
        const power = new Float64Array(rows[0].length);
        for (const row of rows) {
            const median = LINEAR[Uint8Array.from(row).sort()[row.length >> 1]];
            for (let b = 0; b < row.length; b++) power[b] += LINEAR[row[b]] / median;
        }
        const inSignal = freqs.map((hz) => {
            const from = Math.max(0, Math.round((hz - minFreq) / binHz));
            const to = Math.min(power.length, Math.round((hz + SIGNAL_HZ - minFreq) / binHz));
            let sum = 0;
            for (let b = from; b < to; b++) sum += power[b];
            return sum / (to - from);
        });
        const typical = quantile(inSignal, 0.5);
        inSignal.forEach((p, i) => {
            const noise = quantile(inSignal.slice(Math.max(0, i - near), i + near + 1), 0.25);
            level[i] = Math.max(level[i], p / noise);
            if (p < typical * OUTSIDE_FILTER) usable[i] = false;
        });
    }

    const clear = freqs.map((_, i) => usable[i] && !decoded[i] && level[i] < SIGNAL_RATIO);
    let best = null; // the longest run of clear frequencies
    let own = null;  // the run that has the current frequency
    for (let i = 0; i < freqs.length; i++) {
        if (!clear[i]) continue;
        const from = i;
        while (clear[i + 1]) i++;
        const run = { from: freqs[from], to: freqs[i] };
        if (!best || run.to - run.from > best.to - best.from) best = run;
        if (current >= run.from && current <= run.to) own = run;
    }
    if (!best) {
        const candidates = freqs.map((hz, i) => ({ hz, i })).filter(({ i }) => usable[i]);
        candidates.sort((a, b) => decoded[a.i] - decoded[b.i] || level[a.i] - level[b.i]);
        return { hz: candidates[0].hz, result: 'busy' };
    }
    const middle = Math.round((best.from + best.to) / 2 / STEP_HZ) * STEP_HZ;
    const bestMargin = Math.min(middle - best.from, best.to - middle);
    const margin = own ? Math.min(current - own.from, own.to - current) : -1;
    if (margin >= Math.max(0, Math.min(ENOUGH_MARGIN_HZ, bestMargin))) return { hz: current, result: 'kept' };
    return { hz: middle, result: 'moved' };
}
