// Receive pipeline: takes 12 kHz audio with timestamps from any source, splits it into
// slots, streams it to the decoder worker, and turns the worker's results into decodes
// with text (unpacked by the WSJT-X port, with one long-lived hash table, as WSJT-X does).
//
// Events (CustomEvent, data in .detail):
//   'ready'   { numBins, minFreq, binHz }       waterfall geometry; bins are binHz apart
//   'row'     { slot, block, row, time, minFreq, binHz }  one waterfall row (every symbol period);
//             time is the end of the row's block (ms), or null for recordings
//   'slot'    { slot, start }                   a new slot started receiving
//   'decodes' { slot, start, label, receivedFrom, receivedSeconds, decodes: [{ text, success, freqHz, dt, snr, bits }] }
//             receivedFrom: time (ms) of the first audio received for the slot, or null for recordings
//             receivedSeconds: seconds of audio actually received for the slot (less if receiving
//             started or stopped part-way through)
//
// If receiving stops and starts again within a slot, 'slot' is not sent again and 'row' continues
// where it stopped, with silence for the gap. 'decodes' is sent once for each part received.
//   'error'   { message }

import { PackJT77 } from '../wsjtx/packjt77.js';

const MAX_STEP_BACK_MS = 1000;

export class RxPipeline extends EventTarget {
    /**
     * @param {{clock: import('./slot_clock.js').SlotClock}} options
     */
    constructor({ clock }) {
        super();
        this.clock = clock;
        this.mode = clock.mode;
        this.sampleRate = this.mode.sampleRate;
        this.packer = new PackJT77();
        this.worker = null;
        this.geometry = null;
        this.slot = null;          // slot currently being received
        this.slotFed = 0;          // samples fed for that slot, including silence padding
        this.slotPadded = 0;       // silence added where no audio was received
        this.receivedFrom = null;  // time of the first audio received for that slot
        this.decodeRequested = false;
        this.lastSlot = null;      // last slot sent in a 'slot' event
        this.lastRow = null;       // { slot, block } of the last 'row' event
        this.pendingLabels = new Map(); // slot -> label shown with its decodes
    }

    async start() {
        if (this.worker) return this.geometry;
        this.worker = new Worker(new URL('./decoder_worker.js', import.meta.url), { type: 'module' });
        this.worker.onmessage = (e) => this.onWorkerMessage(e.data);
        this.worker.onerror = (e) => this.emit('error', { message: e.message || 'Decoder failed to start' });
        const ready = new Promise((resolve) => { this.resolveReady = resolve; });
        this.worker.postMessage({ type: 'init', sampleRate: this.sampleRate });
        return ready;
    }

    /** My callsign, for hash lookups (WSJT-X shows <MYCALL> for my hashed call). */
    setMyCall(call) {
        this.setPackerCall('mycall13', call);
    }

    /**
     * The station of the QSO. If its callsign is nonstandard, its messages contain my call as a code of 12 bits,
     * which many callsigns share: the message is then for me, and not for another station with the same code.
     */
    setDxCall(call) {
        this.setPackerCall('dxcall13', call);
    }

    /**
     * Without a callsign, everything that the packer keeps about the last one is cleared. Otherwise it writes <> for a
     * message with the last one's code, and ignores the same callsign when it is set again.
     */
    setPackerCall(field, call) {
        const { packer } = this;
        packer[field] = (call || '').trim().toUpperCase();
        if (packer[field].length < 3) Object.assign(packer, { [field]: '', [`${field}_0`]: '', [`${field}_set`]: false });
    }

    /**
     * Live audio from a source.
     * @param {Float32Array} samples 12 kHz samples
     * @param {number} startTime corrected clock time (ms) of the first sample
     */
    pushAudio(samples, startTime) {
        const msPerSample = 1000 / this.sampleRate;
        let pos = 0;
        while (pos < samples.length) {
            const t = startTime + pos * msPerSample;
            let slot = this.clock.slotIndex(t);
            // Times can step back a little (a clock correction, or a source correcting its own
            // times). Just after a slot starts, that must not go back to the previous slot.
            if (slot === this.slot - 1 && this.clock.slotStart(this.slot) - t < MAX_STEP_BACK_MS) slot = this.slot;
            if (slot !== this.slot) this.beginSlot(slot, t);

            // Pad with silence if this audio starts later in the slot than what was fed so far.
            const offset = Math.round((t - this.clock.slotStart(slot)) / msPerSample);
            if (offset > this.slotFed) {
                this.slotPadded += offset - this.slotFed;
                this.feed(new Float32Array(offset - this.slotFed));
            }

            const slotEnd = this.clock.slotStart(slot + 1);
            const untilSlotEnd = Math.max(1, Math.ceil((slotEnd - t) / msPerSample));
            const n = Math.min(samples.length - pos, untilSlotEnd);
            this.feed(samples.subarray(pos, pos + n));
            pos += n;

            if (!this.decodeRequested && this.slotFed >= this.mode.decodeAtSeconds * this.sampleRate) {
                this.requestDecode();
            }
        }
    }

    /** Stop a live source: decode what was received of the current slot. */
    flush() {
        if (this.slot != null && !this.decodeRequested && this.slotFed > 0) this.requestDecode();
        this.slot = null;
        // Receiving may start again in the same slot, and is then fed from the slot's start.
        this.worker?.postMessage({ type: 'reset' });
    }

    /**
     * Decodes a recording as one slot (e.g. a WAV file saved by WSJT-X, which starts at a slot boundary).
     * @param {Float32Array} samples 12 kHz samples, at most one slot long is used
     * @param {string} label shown with the decodes instead of a time
     */
    decodeRecording(samples, label) {
        this.flush();
        const slot = `file:${label}:${Date.now()}`;
        this.slot = slot;
        this.slotFed = 0;
        this.slotPadded = 0;
        this.receivedFrom = null;
        this.decodeRequested = false;
        this.emit('slot', { slot, start: null, label });
        this.feed(samples.subarray(0, Math.min(samples.length, this.mode.slotSeconds * this.sampleRate)));
        this.pendingLabels.set(slot, label);
        this.requestDecode();
        this.slot = null;
    }

    beginSlot(slot, receivedFrom) {
        if (this.slot != null && !this.decodeRequested && this.slotFed > 0) this.requestDecode();
        this.slot = slot;
        this.slotFed = 0;
        this.slotPadded = 0;
        this.receivedFrom = receivedFrom;
        this.decodeRequested = false;
        if (slot === this.lastSlot) return; // receiving again after a stop in this slot
        this.lastSlot = slot;
        this.emit('slot', { slot, start: this.clock.slotStart(slot) });
    }

    feed(samples) {
        if (samples.length === 0) return;
        const copy = new Float32Array(samples); // transferable, so the source can reuse its buffer
        this.worker.postMessage({ type: 'feed', slot: this.slot, samples: copy }, [copy.buffer]);
        this.slotFed += samples.length;
    }

    requestDecode() {
        this.decodeRequested = true;
        const receivedSeconds = (this.slotFed - this.slotPadded) / this.sampleRate;
        this.worker.postMessage({ type: 'decode', slot: this.slot, receivedFrom: this.receivedFrom, receivedSeconds });
    }

    onWorkerMessage(m) {
        switch (m.type) {
            case 'ready':
                this.geometry = { numBins: m.numBins * m.freqOsr, minFreq: m.minFreq, binHz: m.binHz / m.freqOsr, blockSize: m.blockSize };
                this.emit('ready', this.geometry);
                this.resolveReady?.(this.geometry);
                break;
            case 'row': {
                // Receiving started again in this slot: skip the silence that was fed for the part
                // of the slot whose rows were already sent.
                if (m.slot === this.lastRow?.slot && m.block <= this.lastRow.block) break;
                this.lastRow = { slot: m.slot, block: m.block };
                // Time of the end of the block the row covers; recordings have no time.
                const time = typeof m.slot === 'number'
                    ? this.clock.slotStart(m.slot) + (m.block + 1) * this.mode.symbolSeconds * 1000
                    : null;
                this.emit('row', { slot: m.slot, block: m.block, row: m.row, time, minFreq: this.geometry.minFreq, binHz: this.geometry.binHz });
                break;
            }
            case 'decodes': {
                const isFile = typeof m.slot === 'string';
                const decodes = m.results.map((r) => {
                    let text = '', success = false;
                    try {
                        const u = this.packer.unpack77(r.bits, 1);
                        text = u.msg.trim();
                        success = u.success;
                    } catch (err) {
                        text = '';
                    }
                    return { ...r, text, success };
                }).filter(d => d.success).sort((a, b) => a.freqHz - b.freqHz);
                const label = this.pendingLabels.get(m.slot) ?? null;
                this.pendingLabels.delete(m.slot);
                this.emit('decodes', { slot: m.slot, start: isFile ? null : this.clock.slotStart(m.slot), label, receivedFrom: m.receivedFrom, receivedSeconds: m.receivedSeconds, decodes });
                break;
            }
            case 'error':
                this.emit('error', { message: m.message });
                break;
        }
    }

    emit(type, detail) {
        this.dispatchEvent(new CustomEvent(type, { detail }));
    }
}
