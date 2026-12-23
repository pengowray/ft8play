// The waterfall rows received in the last minutes, with where each slot starts and what was decoded
// in it. The waterfall draws them, and the transmit frequency is checked against them.

export const HISTORY_ROWS = 20 * 93;  // about 20 FT8 slots (5 minutes)
const FULL_SLOT_ROWS = 75; // a slot with fewer rows was not received in full (the signals last 79 rows)
const FLOOR_DB = -3;       // a row's floor is this far below its median

export class SlotHistory {
    constructor() {
        this.rows = [];        // newest first: { data: Uint8Array, floor: number, time: number|null, key: the slot }
        this.rowsAdded = 0;    // total rows ever added; the newest row's index is rowsAdded - 1
        this.marks = [];       // slot starts: { row, label, key }
        this.labels = new Map(); // slot key -> decodes [{ freqHz, dt, text, from, kind }]
        this.forgetBefore = 0; // recentSlots() ignores older rows
    }

    get newestRow() { return this.rowsAdded - 1; }
    get oldestRow() { return Math.max(0, this.rowsAdded - this.rows.length); }

    /** Marks the start of a slot, at the next row that is added. */
    markSlot(label, key) {
        this.pendingMark = { label, key };
        this.slotKey = key;
    }

    /**
     * @param {Uint8Array} data waterfall values, v means (v / 2 - 120) dB
     * @param {number|null} time time of the row (ms); null for recordings
     * @returns {{data: Uint8Array, floor: number, time: number|null, key: number|string}} the new row; floor in dB
     */
    addRow(data, time) {
        const sorted = Uint8Array.from(data).sort();
        const row = { data, floor: sorted[sorted.length >> 1] / 2 - 120 + FLOOR_DB, time, key: this.slotKey };
        this.rows.unshift(row);
        if (this.rows.length > HISTORY_ROWS) this.rows.pop();
        this.rowsAdded++;
        if (this.pendingMark) {
            this.marks.push({ row: this.newestRow, ...this.pendingMark });
            this.pendingMark = null;
        }
        this.marks = this.marks.filter(m => m.row >= this.oldestRow);
        return row;
    }

    /** How far a value of a row is above the row's median, in dB. */
    static aboveNoise(row, bin) { return row.data[bin] / 2 - 120 - (row.floor - FLOOR_DB); }

    /** Adds decoded messages of a slot. */
    addDecodes(key, decodes) {
        // A slot is decoded in parts if receiving stopped and started again during it.
        const labels = this.labels.get(key) ?? [];
        const more = decodes.filter(d => !labels.some(l => l.text === d.text));
        this.labels.set(key, [...labels, ...more.map(d => ({ freqHz: d.freqHz, dt: d.dt, text: d.text, from: d.from, kind: d.kind }))]);
        const keep = new Set(this.marks.map(m => m.key));
        for (const k of this.labels.keys()) if (!keep.has(k)) this.labels.delete(k);
    }

    /**
     * The slots that were received in full, for findClearTxFreq(), newest first.
     * @param {number} count how many of the latest slots to look at
     * @returns {Array<{key: number|string, rows: Uint8Array[], decodes: Array<{freqHz: number, from: string|null}>}>}
     */
    recentSlots(count) {
        const byKey = new Map();
        for (const r of this.rows.slice(0, this.rowsAdded - this.forgetBefore)) {
            if (!byKey.has(r.key)) {
                if (byKey.size === count) break;
                byKey.set(r.key, []);
            }
            // A slot that was received in part is filled up with rows without audio, all at one level.
            if (!r.data.every((v) => v === r.data[0])) byKey.get(r.key).push(r.data);
        }
        return [...byKey].filter(([, rows]) => rows.length >= FULL_SLOT_ROWS)
            .map(([key, rows]) => ({ key, rows, decodes: this.labels.get(key) ?? [] }));
    }

    /** Leaves what was received so far out of recentSlots(), for example after a change of band. */
    forgetSlots() { this.forgetBefore = this.rowsAdded; }
}
