// The station's dial frequency: one value for the whole page, used by the RTL-SDR, the radio
// (over CAT) and the log. No DOM.
//
// Rules (the RTL-SDR input and the radio panel follow them; see their 'change' listeners):
//   - The user's choice tunes the radio over CAT, if connected, and a running RTL-SDR.
//     It is remembered between visits.
//   - While CAT is connected the radio is in charge: the frequency read from it becomes the
//     dial, and a running RTL-SDR retunes to follow. A frequency read from the radio is never
//     sent back to it.
//   - Null means not known. With a sound card and no CAT it starts unset, so the log never
//     records a band the user didn't choose. The RTL-SDR needs a frequency, so choosing it
//     sets one (the last RTL-SDR frequency, or 14.074 MHz).
//
// Events (CustomEvent): 'change', detail { hz, from: 'user' | 'radio' }.

const KEY = 'qso.dial';
const KEEP_MS = 120000;  // how long earlier frequencies are remembered
const SAME_HZ = 1000;

/** Whether two dial frequencies are so close that stations stay within the received audio. */
export const isSameDial = (a, b) => Math.abs(a - b) <= SAME_HZ;

export class Dial extends EventTarget {
    /** @param {{storage?: Storage|null, now?: () => number}} options now: time in ms */
    constructor({ storage, now = Date.now } = {}) {
        super();
        this.now = now;
        try { this.storage = storage === undefined ? globalThis.localStorage ?? null : storage; } catch { this.storage = null; }
        let saved = null;
        try { saved = this.storage?.getItem(KEY) ?? this.storage?.getItem('qso.soundcardDial'); } catch { /* storage unavailable */ }
        this.hz = Number(saved) || null;
        this.history = [{ hz: this.hz, since: -Infinity }]; // oldest first
    }

    /** The user chose a frequency. */
    set(hz) {
        hz = Number(hz) || null;
        try { this.storage?.setItem(KEY, hz ?? ''); } catch { /* storage unavailable */ }
        this.update(hz, 'user');
    }

    /** The radio reported its frequency (CAT). */
    fromRadio(hz) {
        if (hz && hz !== this.hz) this.update(hz, 'radio');
    }

    update(hz, from) {
        const changed = hz !== this.hz;
        this.hz = hz;
        if (changed) {
            const now = this.now();
            this.history.push({ hz, since: now });
            // Keep the one that was in use KEEP_MS ago.
            while (this.history[1].since < now - KEEP_MS) this.history.shift();
        }
        if (changed || from === 'user') this.dispatchEvent(new CustomEvent('change', { detail: { hz, from } }));
    }

    /** The frequency used for most of the time between two times (ms), or null if it wasn't known. */
    during(from, to) {
        const total = new Map();
        this.history.forEach(({ hz, since }, i) => {
            const until = this.history[i + 1]?.since ?? Infinity;
            const ms = Math.min(until, to) - Math.max(since, from);
            if (ms > 0) total.set(hz, (total.get(hz) ?? 0) + ms);
        });
        let best = null, bestMs = 0;
        for (const [hz, ms] of total) if (ms > bestMs) { best = hz; bestMs = ms; }
        return best;
    }

    /** Whether stations received on this dial frequency can be received now. True if either isn't known. */
    isTunedTo(hz) {
        return !hz || !this.hz || isSameDial(hz, this.hz);
    }
}
