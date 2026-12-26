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

// Many SSB filters pass about 300 to 2700 Hz, so only that part is searched. If the receiver's
// filter is narrower, the noise at the ends of this range is much weaker than anywhere else.
export const FIND_FROM_HZ = 300;
export const FIND_TO_HZ = 2700 - SIGNAL_HZ;
const OUTSIDE_FILTER = 0.25;  // 6 dB weaker
const SIGNAL_RATIO = 1.4;     // average power in 50 Hz, relative to the noise there: a signal of about -17 dB SNR
const CARRIER_RATIO = 1.6;    // noise in 50 Hz, relative to the quietest places nearby: a carrier or other steady signal
const NEARBY_HZ = 400;
// The level (see findSignals) of a signal that occupies a frequency. Higher than for a clear one: on a
// crowded band, the edges of strong signals reach into every gap, and the warning would always be on.
const OCCUPIED_LEVEL = 2;
const ENOUGH_MARGIN_HZ = 20;  // a clear frequency with this much space on both sides is kept

const LINEAR = Float64Array.from({ length: 256 }, (_, v) => 10 ** (v / 20)); // waterfall value (half dB steps) to power
const MEDIAN_OF_NOISE = Math.LN2; // the median power of white noise, relative to its average
const quantile = (values, q) => [...values].sort((a, b) => a - b)[Math.floor(q * (values.length - 1))];

/**
 * Looks for signals at each frequency from 300 to 2650 Hz, in steps of 10 Hz.
 * @param {object} input see findClearTxFreq
 * @returns {{freqs: number[], level: number[], decoded: boolean[], usable: boolean[]}} level: 1 or
 *   more is a signal; decoded: a decoded signal overlaps it; usable: inside the receiver's filter
 */
function findSignals({ slots, minFreq, binHz }) {
    const freqs = [];
    for (let hz = FIND_FROM_HZ; hz <= FIND_TO_HZ; hz += STEP_HZ) freqs.push(hz);
    const near = NEARBY_HZ / STEP_HZ;
    const level = freqs.map(() => 0); // in the slot with the strongest signal: 1 or more is a signal
    const usable = freqs.map(() => true);
    const decoded = freqs.map((hz) => overlapsDecode(slots, hz));

    for (const { rows } of slots) {
        // Every row is scaled to its own median, because the receiver's gain may vary.
        const scaled = rows.map((row) => {
            const median = LINEAR[Uint8Array.from(row).sort()[row.length >> 1]];
            return Float64Array.from(row, (v) => LINEAR[v] / median);
        });
        // An FT8 signal is on each of its 8 tones only part of the time. So a bin's median over the
        // slot is the noise level, even below a strong signal, and the signal raises the average.
        const bins = rows[0].length;
        const average = new Float64Array(bins), noise = new Float64Array(bins);
        const column = new Float64Array(rows.length);
        for (let b = 0; b < bins; b++) {
            for (let r = 0; r < rows.length; r++) { column[r] = scaled[r][b]; average[b] += column[r] / rows.length; }
            noise[b] = column.sort()[rows.length >> 1] / MEDIAN_OF_NOISE;
        }
        const inSignal = (values) => freqs.map((hz) => {
            const from = Math.max(0, Math.round((hz - minFreq) / binHz));
            const to = Math.min(bins, Math.round((hz + SIGNAL_HZ - minFreq) / binHz));
            let sum = 0;
            for (let b = from; b < to; b++) sum += values[b];
            return sum / (to - from);
        });
        const averages = inSignal(average), noises = inSignal(noise);
        freqs.forEach((_, i) => {
            const nearby = quantile(noises.slice(Math.max(0, i - near), i + near + 1), 0.1);
            level[i] = Math.max(level[i], averages[i] / noises[i] / SIGNAL_RATIO, noises[i] / nearby / CARRIER_RATIO);
        });
        // The quiet runs at both ends are outside the filter if no place between them is nearly as
        // quiet. On a crowded band, strong signals raise the typical level, and then a gap at the
        // end is quiet too, but so are the other gaps.
        const quiet = quantile(noises, 0.5) * OUTSIDE_FILTER;
        const from = noises.findIndex((n) => n >= quiet), to = noises.findLastIndex((n) => n >= quiet);
        const quietest = Math.min(...noises.slice(from, to + 1));
        noises.forEach((n, i) => { if ((i < from || i > to) && n < quietest * OUTSIDE_FILTER) usable[i] = false; });
    }
    return { freqs, level, decoded, usable };
}

const overlapsDecode = (slots, hz) => slots.some((s) => s.decodes.some((d) => Math.abs(d.freqHz - hz) < SIGNAL_HZ));

const LOOK_BACK_SLOTS = 13; // while calling CQ, I listen in every 12th slot (see QsoController.cqsBeforeListening)
const SLOTS_TO_CHECK = 4;
const MY_SLOTS_TO_CHECK = 2;

/**
 * The slots to look for other stations in. The ones I transmitted in are left out: a radio doesn't
 * receive then.
 * @param {(count: number) => Array<{key: number|string}>} recentSlots see SlotHistory
 * @param {{sent: number[], isMine: (slot: number) => boolean}} options sent: the slots I transmitted
 *   in; isMine: whether I send in that slot's kind, even or odd
 * @returns {{toFind: object[], inMySlots: object[]}} inMySlots: only signals in these can collide with
 *   mine. Stations in the other slots, such as the one I am working, may be on my frequency.
 *   toFind: for findClearTxFreq(). It includes inMySlots, so that the two never disagree.
 */
export function slotsToCheck(recentSlots, { sent, isMine }) {
    const heard = recentSlots(LOOK_BACK_SLOTS).filter((s) => !sent.includes(s.key));
    const inMySlots = heard.filter((s) => typeof s.key === 'number' && isMine(s.key)).slice(0, MY_SLOTS_TO_CHECK);
    return { toFind: [...new Set([...heard.slice(0, SLOTS_TO_CHECK), ...inMySlots])], inMySlots };
}

/** The callsign of a station decoded on a transmit frequency, the latest one, or null. */
export function occupantOf(slots, hz) {
    for (const { decodes } of slots) {
        const near = decodes.filter((d) => d.from && Math.abs(d.freqHz - hz) < SIGNAL_HZ - STEP_HZ);
        near.sort((a, b) => Math.abs(a.freqHz - hz) - Math.abs(b.freqHz - hz));
        if (near.length) return near[0].from;
    }
    return null;
}

/**
 * Whether other stations were received on a transmit frequency. False if moving it by 10 Hz would
 * be enough, so if findClearTxFreq() keeps a frequency, it is not occupied in the same slots.
 * Outside 300 to 2650 Hz, only decoded signals count.
 * @param {object} input see findClearTxFreq
 * @param {number} hz
 */
export function isOccupied(input, hz) {
    const around = [hz - STEP_HZ, hz, hz + STEP_HZ];
    if (!input.slots.length || !around.every((f) => overlapsDecode(input.slots, f) || (f >= FIND_FROM_HZ && f <= FIND_TO_HZ))) return false;
    const { level } = findSignals(input);
    return around.every((f) => overlapsDecode(input.slots, f) || level[Math.round((f - FIND_FROM_HZ) / STEP_HZ)] >= OCCUPIED_LEVEL);
}

/**
 * A transmit frequency without signals in any of the given slots: the middle of the widest gap.
 * @param {object} input
 * @param {Array<{rows: Uint8Array[], decodes: Array<{freqHz: number}>}>} input.slots waterfall rows
 *   (values in half dB) and decoded signals of the slots to look at; see slotsToCheck()
 * @param {number} input.minFreq frequency of a row's first value
 * @param {number} input.binHz distance between a row's values
 * @param {number} input.current my transmit frequency now
 * @param {(hz: number) => boolean} input.allowed the frequencies to choose from
 * @returns {{hz: number, result: 'moved'|'kept'|'busy'|'notAllowed'}|null} 'kept': the current
 *   frequency is clear; 'busy': there is no clear one, and hz has the weakest signals; 'notAllowed':
 *   none of the frequencies searched is allowed, and hz is the current one. Null without slots.
 */
export function findClearTxFreq({ slots, minFreq, binHz, current, allowed = () => true }) {
    if (!slots.length) return null;
    const { freqs, level, decoded, usable } = findSignals({ slots, minFreq, binHz });
    const mayUse = freqs.map(allowed);
    // Rather outside the receiver's filter than on a frequency that isn't allowed.
    const choose = [freqs.map((_, i) => usable[i] && mayUse[i]), mayUse].find((c) => c.includes(true));
    if (!choose) return { hz: current, result: 'notAllowed' };
    const clear = freqs.map((_, i) => choose[i] && !decoded[i] && level[i] < 1);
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
        const candidates = freqs.map((hz, i) => ({ hz, i })).filter(({ i }) => choose[i]);
        candidates.sort((a, b) => decoded[a.i] - decoded[b.i] || level[a.i] - level[b.i]);
        return { hz: candidates[0].hz, result: 'busy' };
    }
    const middle = Math.round((best.from + best.to) / 2 / STEP_HZ) * STEP_HZ;
    const bestMargin = Math.min(middle - best.from, best.to - middle);
    const margin = own ? Math.min(current - own.from, own.to - current) : -1;
    if (margin >= Math.max(0, Math.min(ENOUGH_MARGIN_HZ, bestMargin))) return { hz: current, result: 'kept' };
    return { hz: middle, result: 'moved' };
}
