// Scrolling waterfall: frequency left to right, newest row at the top, one row per symbol
// period (160 ms for FT8). Colour shows power above each row's noise floor.
//
// Keeps a history of rows, so the view can zoom in frequency (and time) and pan back
// through earlier slots. Decoded messages are labelled on their signals.
//
// Mouse: wheel zooms frequency around the pointer (Alt+wheel zooms time), Shift+wheel or a
// sideways scroll pans frequency, dragging pans frequency and time, double-click resets. A click
// picks a frequency (onPickFreq).
// Touch: drag to pan, pinch to zoom, tap to pick a frequency. Keyboard (when focused): arrows pan, + and - zoom,
// 0 resets, Home goes back to live.

import { SIGNAL_HZ, snapTxFreq } from './tx_freq.js';

const HISTORY_ROWS = 20 * 93;  // about 20 FT8 slots (5 minutes)
const MIN_SPAN_HZ = 50;        // narrowest frequency view
const MIN_ROWS = 24;           // most zoomed-in time view, in rows
const SLOT_ROWS = 93;          // rows in a slot (15 s / 0.16 s = 93.75)
const DEFAULT_ROWS = 4 * 93;   // rows shown before any time zoom: about four slots

// Sequential palette, dark (noise floor) to bright (strong signal).
const STOPS = [
    [0.00, [8, 10, 30]],
    [0.25, [20, 50, 130]],
    [0.50, [20, 140, 160]],
    [0.75, [240, 210, 60]],
    [1.00, [255, 255, 235]],
];
const PALETTE = (() => {
    const lut = new Uint8ClampedArray(256 * 3);
    for (let i = 0; i < 256; i++) {
        const x = i / 255;
        let k = 0;
        while (k < STOPS.length - 2 && x > STOPS[k + 1][0]) k++;
        const [x0, c0] = STOPS[k], [x1, c1] = STOPS[k + 1];
        const t = (x - x0) / (x1 - x0);
        for (let c = 0; c < 3; c++) lut[i * 3 + c] = c0[c] + (c1[c] - c0[c]) * t;
    }
    return lut;
})();

const FLOOR_DB = -3;  // this far below the row's median maps to the darkest colour
const RANGE_DB = 33;  // the brightest colour is this far above that

const LABEL_HEIGHT = 14; // px
const FULL_SLOT_ROWS = 75; // a slot with fewer rows was not received in full (the signals last 79 rows)
const DRAG_PX = 5;       // a press that moves less than this is a click

const clamp = (x, lo, hi) => Math.max(lo, Math.min(hi, x));
const pad2 = (n) => String(n).padStart(2, '0');

/**
 * Where to draw a slot's message labels: at the latest end of each signal's trace, inside the slot.
 * A label that would overlap another one goes lower. Labels that don't fit in the slot are left out.
 * @param {Array<{text: string, x0: number, x1: number, y: number, textWidth: number, first?: boolean}>} signals
 *   x0 to x1: the signal's left and right edge; y: the latest end of its trace; first: placed
 *   before the others, so it is not the one left out
 * @param {{width: number, top: number, bottom: number, taken?: Array<object>}} area canvas width,
 *   the slot's top and bottom edges, and boxes already in use ({ x0, x1, y0, y1 })
 * @returns {Array<{text: string, x0: number, x1: number, y0: number, y1: number}>}
 */
export function placeLabels(signals, { width, top, bottom, taken = [] }) {
    const boxes = [...taken];
    const labels = [];
    for (const s of [...signals].sort((a, b) => !!b.first - !!a.first || a.x0 - b.x0)) {
        if (s.x1 < 0 || s.x0 > width) continue;
        const w = s.textWidth + 5;
        const x0 = clamp(s.x0 - 1, 0, Math.max(0, width - w)); // not cut off at the right edge
        const x1 = x0 + w;
        let y0 = Math.max(s.y, top + 1);
        for (let hit; (hit = boxes.find(b => b.x0 < x1 && b.x1 > x0 && b.y0 < y0 + LABEL_HEIGHT && b.y1 > y0));) y0 = hit.y1;
        if (y0 + LABEL_HEIGHT > bottom) continue;
        const label = { text: s.text, x0, x1, y0, y1: y0 + LABEL_HEIGHT };
        boxes.push(label);
        labels.push(label);
    }
    return labels;
}

/**
 * Whether to label all decoded messages, or only the ones that matter most to the user: with the
 * whole band on a phone, the labels would cover the signals.
 */
export function labelsAll(width, spanHz) {
    return spanHz / width <= 5.5; // a signal is at least 9 px wide. On a 320 px phone, after pressing + once
}
const IMPORTANT = new Set(['to-me', 'own', 'cq']);
const labelText = (d) => (d.kind === 'own' ? 'Sent by you' : d.text);

export class Waterfall {
    /**
     * @param {HTMLElement} root element containing a <canvas>, .wf-axis, .wf-readout,
     *   and buttons with data-wf="zoom-in|zoom-out|reset|live"
     */
    constructor(root) {
        this.root = root;
        this.canvas = root.querySelector('canvas');
        this.axis = root.querySelector('.wf-axis');
        this.readout = root.querySelector('.wf-readout');
        this.empty = root.querySelector('.wf-empty');
        this.ctx = this.canvas.getContext('2d');
        this.geometry = null;

        // Colour image of the history, newest row at y = 0 (shifted down as rows arrive).
        this.image = document.createElement('canvas');
        this.imageCtx = this.image.getContext('2d');
        this.rows = [];        // raw rows, newest first: { data: Uint8Array, floor: number, time: number|null, key: the slot }
        this.rowsAdded = 0;    // total rows ever added; the newest row's index is rowsAdded - 1
        this.marks = [];       // slot starts: { row, label, key }
        this.labels = new Map(); // slot key -> decodes [{ freqHz, dt, text, kind }]
        this.highlightHz = null;
        this.onPickFreq = () => {}; // called with the transmit frequency (Hz) for a click
        this.onDoubleClick = () => {}; // its first click has called onPickFreq
        this.forgetBefore = 0; // recentSlots() ignores older rows
        this.txHz = null;      // my transmit frequency, marked at the top
        this.txOccupied = false; // other stations were received on it
        this.hover = null;     // { x, y } in CSS pixels

        // View: frequency range, and time as the row index at the top plus rows shown.
        this.fLo = 0;
        this.fHi = 1;
        this.live = true;
        this.rowTop = 0;
        this.rowsVisible = DEFAULT_ROWS;

        this.pointers = new Map();
        this.renderQueued = false;
        this.bindEvents();
        new ResizeObserver(() => this.queueRender()).observe(this.canvas);
    }

    /** @param {{numBins: number, minFreq: number, binHz: number}} geometry */
    setGeometry(geometry) {
        this.geometry = geometry;
        this.image.width = geometry.numBins;
        this.image.height = HISTORY_ROWS;
        this.imageCtx.fillStyle = `rgb(${PALETTE[0]},${PALETTE[1]},${PALETTE[2]})`;
        this.imageCtx.fillRect(0, 0, this.image.width, this.image.height);
        this.rowImage = this.imageCtx.createImageData(geometry.numBins, 1);
        this.resetView();
    }

    get minFreq() { return this.geometry.minFreq; }
    get maxFreq() { return this.geometry.minFreq + this.geometry.numBins * this.geometry.binHz; }
    get newestRow() { return this.rowsAdded - 1; }
    get oldestRow() { return Math.max(0, this.rowsAdded - this.rows.length); }

    // ---- Data ----

    /** Marks the start of a slot; the line and label are drawn above the slot's first row. */
    markSlot(label, key) {
        this.pendingMark = { label, key };
        this.slotKey = key;
    }

    /**
     * @param {Uint8Array} row waterfall values, v means (v / 2 - 120) dB
     * @param {number|null} time time of the row (ms), shown when hovering; null for recordings
     */
    addRow(row, time = null) {
        if (!this.geometry) return;
        const sorted = Uint8Array.from(row).sort();
        const floor = sorted[sorted.length >> 1] / 2 - 120 + FLOOR_DB;

        // Shift the history image down one row and colour the new row at the top.
        const ic = this.imageCtx, img = this.image;
        ic.drawImage(img, 0, 0, img.width, img.height - 1, 0, 1, img.width, img.height - 1);
        const data = this.rowImage.data;
        for (let b = 0; b < row.length; b++) {
            const db = row[b] / 2 - 120;
            const i = clamp(Math.round((db - floor) / RANGE_DB * 255), 0, 255);
            data[b * 4] = PALETTE[i * 3];
            data[b * 4 + 1] = PALETTE[i * 3 + 1];
            data[b * 4 + 2] = PALETTE[i * 3 + 2];
            data[b * 4 + 3] = 255;
        }
        ic.putImageData(this.rowImage, 0, 0);

        this.rows.unshift({ data: row, floor, time, key: this.slotKey });
        if (this.rows.length > HISTORY_ROWS) this.rows.pop();
        this.rowsAdded++;
        if (this.empty) this.empty.hidden = true;
        if (this.pendingMark) {
            this.marks.push({ row: this.newestRow, ...this.pendingMark });
            this.pendingMark = null;
        }
        this.marks = this.marks.filter(m => m.row >= this.oldestRow);
        if (this.live) this.rowTop = this.newestRow;
        this.queueRender();
    }

    /**
     * Labels a slot's decoded messages on their signals. Their `kind` can be 'to-me' or 'own' (these
     * get space first), 'cq' or another.
     */
    addDecodes(key, decodes) {
        // A slot is decoded in parts if receiving stopped and started again during it.
        const labels = this.labels.get(key) ?? [];
        const more = decodes.filter(d => !labels.some(l => l.text === d.text));
        this.labels.set(key, [...labels, ...more.map(d => ({ freqHz: d.freqHz, dt: d.dt, text: d.text, kind: d.kind }))]);
        const keep = new Set(this.marks.map(m => m.key));
        for (const k of this.labels.keys()) if (!keep.has(k)) this.labels.delete(k);
        this.queueRender();
    }

    /**
     * The slots that were received in full, for findClearTxFreq(), newest first.
     * @param {number} count how many of the latest slots to look at
     * @returns {Array<{key: number|string, rows: Uint8Array[], freqs: number[]}>}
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
            .map(([key, rows]) => ({ key, rows, freqs: (this.labels.get(key) ?? []).map((d) => d.freqHz) }));
    }

    /** Leaves what was received so far out of recentSlots(), for example after a change of band. */
    forgetSlots() { this.forgetBefore = this.rowsAdded; }

    /** Marks my transmit frequency (null to hide). */
    setTxFreq(hz) {
        this.txHz = hz;
        this.queueRender();
    }

    setTxOccupied(occupied) {
        this.txOccupied = occupied;
        this.queueRender();
    }

    /** Outlines a signal (e.g. while its line in band activity is hovered); null removes it. */
    showSignal(freqHz) {
        this.highlightHz = freqHz;
        this.queueRender();
    }

    // ---- View ----

    resetView() {
        if (!this.geometry) return;
        this.fLo = this.minFreq;
        this.fHi = this.maxFreq;
        this.rowsVisible = DEFAULT_ROWS;
        this.goLive();
    }

    goLive() {
        this.live = true;
        this.rowTop = this.newestRow;
        this.queueRender();
    }

    setFreqRange(lo, hi) {
        const full = this.maxFreq - this.minFreq;
        const span = clamp(hi - lo, MIN_SPAN_HZ, full);
        const centre = (lo + hi) / 2;
        lo = clamp(centre - span / 2, this.minFreq, this.maxFreq - span);
        this.fLo = lo;
        this.fHi = lo + span;
        this.queueRender();
    }

    /** Moves the view if a signal at this frequency would be outside it. */
    showFreq(hz) {
        if (!this.geometry || (hz >= this.fLo && hz + SIGNAL_HZ <= this.fHi)) return;
        const half = (this.fHi - this.fLo) / 2;
        this.setFreqRange(hz + SIGNAL_HZ / 2 - half, hz + SIGNAL_HZ / 2 + half);
    }

    zoomFreq(factor, aroundHz = (this.fLo + this.fHi) / 2) {
        const lo = aroundHz - (aroundHz - this.fLo) / factor;
        const hi = aroundHz + (this.fHi - aroundHz) / factor;
        this.setFreqRange(lo, hi);
    }

    panFreq(deltaHz) {
        this.setFreqRange(this.fLo + deltaHz, this.fHi + deltaHz);
    }

    /** Positive delta moves towards newer rows. */
    panRows(deltaRows) {
        if (this.rowsAdded === 0) return;
        const lowest = this.oldestRow + Math.min(this.rowsVisible, this.rows.length) - 1;
        this.rowTop = Math.round(clamp(this.rowTop + deltaRows, lowest, this.newestRow));
        this.live = this.rowTop >= this.newestRow;
        this.queueRender();
    }

    zoomRows(factor) {
        this.rowsVisible = clamp(Math.round(this.rowsVisible / factor), MIN_ROWS, HISTORY_ROWS);
        this.panRows(0);
    }

    get hzPerPx() { return (this.fHi - this.fLo) / this.canvas.clientWidth; }
    get rowsPerPx() { return this.rowsVisible / this.canvas.clientHeight; }
    xToHz(x) { return this.fLo + x * this.hzPerPx; }
    hzToX(hz) { return (hz - this.fLo) / this.hzPerPx; }
    rowToY(row) { return (this.rowTop - row) / this.rowsPerPx; }
    yToRow(y) { return Math.round(this.rowTop - y * this.rowsPerPx); }

    // ---- Interaction ----

    bindEvents() {
        const c = this.canvas;
        c.tabIndex = 0;
        c.addEventListener('wheel', (e) => {
            if (!this.geometry) return;
            e.preventDefault();
            if (e.altKey) {
                this.zoomRows(Math.exp(-e.deltaY * 0.0015));
            } else if (e.shiftKey || Math.abs(e.deltaX) > Math.abs(e.deltaY)) {
                this.panFreq((e.shiftKey ? e.deltaY : e.deltaX) * this.hzPerPx);
            } else {
                this.zoomFreq(Math.exp(-e.deltaY * 0.0015), this.xToHz(e.offsetX));
            }
        }, { passive: false });

        c.addEventListener('pointerdown', (e) => {
            try { c.setPointerCapture(e.pointerId); } catch { /* pointer already gone */ }
            this.pointers.set(e.pointerId, { x: e.offsetX, y: e.offsetY });
            // One finger or button that stays in place is a click; anything else moves the view.
            this.press = this.pointers.size === 1 && e.button === 0 ? { x: e.offsetX, y: e.offsetY } : null;
        });
        c.addEventListener('pointermove', (e) => {
            const prev = this.pointers.get(e.pointerId);
            if (e.pointerType === 'mouse' || this.pointers.size <= 1) this.hover = { x: e.offsetX, y: e.offsetY };
            if (this.press && Math.hypot(e.offsetX - this.press.x, e.offsetY - this.press.y) >= DRAG_PX) this.press = null;
            if (prev && this.geometry && !this.press) {
                if (this.pointers.size === 1) {
                    this.panFreq(-(e.offsetX - prev.x) * this.hzPerPx);
                    this.panRows((e.offsetY - prev.y) * this.rowsPerPx);
                } else if (this.pointers.size === 2) {
                    // Pinch: zoom frequency by the change in horizontal distance between the fingers.
                    const other = [...this.pointers.entries()].find(([id]) => id !== e.pointerId)[1];
                    const before = Math.abs(prev.x - other.x), after = Math.abs(e.offsetX - other.x);
                    if (before > 10 && after > 10) this.zoomFreq(after / before, this.xToHz((e.offsetX + other.x) / 2));
                }
                this.pointers.set(e.pointerId, { x: e.offsetX, y: e.offsetY });
            }
            this.queueRender();
        });
        const end = (e) => { this.pointers.delete(e.pointerId); };
        c.addEventListener('pointerup', end);
        c.addEventListener('pointercancel', end);
        c.addEventListener('pointerleave', () => { this.hover = null; this.queueRender(); });
        c.addEventListener('click', (e) => {
            if (!this.press || !this.geometry || e.detail > 1) return;
            this.onPickFreq(snapTxFreq(this.xToHz(this.press.x)));
        });
        c.addEventListener('dblclick', () => {
            this.onDoubleClick();
            this.resetView();
        });
        c.addEventListener('keydown', (e) => {
            if (!this.geometry) return;
            const step = (this.fHi - this.fLo) * 0.1;
            const action = {
                ArrowLeft: () => this.panFreq(-step),
                ArrowRight: () => this.panFreq(step),
                ArrowUp: () => this.panRows(this.rowsVisible * 0.25),
                ArrowDown: () => this.panRows(-this.rowsVisible * 0.25),
                '+': () => this.zoomFreq(1.5),
                '=': () => this.zoomFreq(1.5),
                '-': () => this.zoomFreq(1 / 1.5),
                '0': () => this.resetView(),
                Home: () => this.goLive(),
            }[e.key];
            if (action) { e.preventDefault(); action(); }
        });

        this.root.querySelectorAll('[data-wf]').forEach((btn) => btn.addEventListener('click', () => {
            if (!this.geometry) return;
            ({
                'zoom-in': () => this.zoomFreq(2),
                'zoom-out': () => this.zoomFreq(0.5),
                'reset': () => this.resetView(),
                'live': () => this.goLive(),
            })[btn.dataset.wf]?.();
        }));
    }

    // ---- Drawing ----

    queueRender() {
        if (this.renderQueued) return;
        this.renderQueued = true;
        requestAnimationFrame(() => {
            this.renderQueued = false;
            this.render();
        });
    }

    render() {
        const c = this.canvas, ctx = this.ctx;
        const dpr = window.devicePixelRatio || 1;
        const w = c.clientWidth, h = c.clientHeight;
        if (c.width !== Math.round(w * dpr) || c.height !== Math.round(h * dpr)) {
            c.width = Math.round(w * dpr);
            c.height = Math.round(h * dpr);
        }
        ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
        ctx.fillStyle = `rgb(${PALETTE[0]},${PALETTE[1]},${PALETTE[2]})`;
        ctx.fillRect(0, 0, w, h);
        if (!this.geometry || w === 0) return;

        // History image -> view. Image x is the bin, image y is (newestRow - row).
        const binHz = this.geometry.binHz;
        const sx = (this.fLo - this.minFreq) / binHz;
        const sw = (this.fHi - this.fLo) / binHz;
        const sy = this.newestRow - this.rowTop;
        const available = Math.min(this.rowsVisible, this.rows.length - sy);
        if (available > 0) {
            ctx.imageSmoothingEnabled = sw > w / 2; // show wide bins as blocks when zoomed in
            ctx.drawImage(this.image, sx, sy, sw, available, 0, 0, w, available / this.rowsPerPx);
        }

        // Slot lines and labels.
        ctx.font = '11px system-ui, sans-serif';
        ctx.textBaseline = 'bottom';
        for (const m of this.marks) {
            const y = Math.round(this.rowToY(m.row) + 1 / this.rowsPerPx); // just below the slot's first row
            if (y < 0 || y > h + 1) continue;
            ctx.fillStyle = 'rgba(255,255,255,0.45)';
            ctx.fillRect(0, y, w, 1);
            if (m.label) {
                ctx.fillStyle = 'rgba(255,255,255,0.85)';
                ctx.fillText(m.label, 4, y - 2);
            }
        }

        const txLabel = this.txLabelBox(w);
        const all = labelsAll(w, this.fHi - this.fLo);

        // Decoded messages.
        for (const m of this.marks) {
            const decodes = this.labels.get(m.key);
            if (!decodes) continue;
            const bottom = Math.round(this.rowToY(m.row) + 1 / this.rowsPerPx); // the slot's line
            const top = this.rowToY(m.row + SLOT_ROWS - 1);
            if (bottom < 0 || top > h) continue;
            const signals = decodes.filter(d => all || IMPORTANT.has(d.kind)).map(d => ({
                text: labelText(d),
                first: d.kind === 'to-me' || d.kind === 'own',
                x0: this.hzToX(d.freqHz),
                x1: this.hzToX(d.freqHz + SIGNAL_HZ),
                y: this.rowToY(m.row + Math.round((0.5 + d.dt) / 0.16) + 79),
                textWidth: ctx.measureText(labelText(d)).width,
            }));
            const taken = [{ x0: 0, x1: 8 + ctx.measureText(m.label ?? '').width, y0: bottom - 15, y1: bottom }];
            if (txLabel) taken.push(txLabel);
            for (const l of placeLabels(signals, { width: w, top, bottom, taken })) {
                if (l.y0 < 0) continue; // the end of the slot is above the view
                ctx.fillStyle = 'rgba(0,0,0,0.6)';
                ctx.fillRect(l.x0, l.y0, l.x1 - l.x0, LABEL_HEIGHT);
                ctx.fillStyle = '#ffffff';
                ctx.fillText(l.text, l.x0 + 2, l.y1 - 1);
            }
        }

        // Outline of a hovered band activity line's signal (8 tones, 50 Hz for FT8).
        if (this.highlightHz != null) {
            const x0 = this.hzToX(this.highlightHz), x1 = this.hzToX(this.highlightHz + SIGNAL_HZ);
            ctx.strokeStyle = 'rgba(255,255,255,0.9)';
            ctx.lineWidth = 2;
            ctx.strokeRect(x0, 1, Math.max(4, x1 - x0), h - 2);
        }

        // My transmit frequency: a white bar along the top edge, 50 Hz wide (8 tones), with a label
        // beside it.
        if (txLabel) {
            const x0 = this.hzToX(this.txHz), x1 = this.hzToX(this.txHz + SIGNAL_HZ);
            ctx.fillStyle = '#ffffff'; // not red, which means on air
            ctx.fillRect(x0, 0, Math.max(3, x1 - x0), 5);
            ctx.fillStyle = this.txOccupied ? '#ffffff' : 'rgba(0,0,0,0.75)';
            ctx.fillRect(txLabel.x0, txLabel.y0, txLabel.x1 - txLabel.x0, txLabel.y1 - txLabel.y0);
            ctx.fillStyle = this.txOccupied ? '#000000' : '#ffffff';
            ctx.fillText(txLabel.text, txLabel.x0 + 3, txLabel.y1 - 1);
        }

        // The 50 Hz that my signal would use after a click at the pointer, and the frequency. Not
        // while dragging, because letting go then sets nothing.
        if (this.hover && (this.pointers.size === 0 || this.press)) {
            const hz = snapTxFreq(this.xToHz(this.hover.x));
            const x0 = this.hzToX(hz), x1 = this.hzToX(hz + SIGNAL_HZ);
            ctx.fillStyle = 'rgba(255,255,255,0.18)';
            ctx.fillRect(x0, 0, x1 - x0, h);
            const text = `Set TX to ${hz} Hz`;
            const tw = ctx.measureText(text).width + 6;
            const lx = x1 + 2 + tw > w ? x0 - 2 - tw : x1 + 2;
            const ly = clamp(this.hover.y - 24, 17, h - 16); // above the pointer, below my TX label
            ctx.fillStyle = 'rgba(0,0,0,0.85)';
            ctx.fillRect(lx, ly, tw, 15);
            ctx.fillStyle = '#ffffff';
            ctx.fillText(text, lx + 3, ly + 14);
        }
        if (this.hover) {
            ctx.strokeStyle = 'rgba(255,255,255,0.35)';
            ctx.lineWidth = 1;
            ctx.beginPath();
            ctx.moveTo(Math.round(this.hover.x) + 0.5, 0);
            ctx.lineTo(Math.round(this.hover.x) + 0.5, h);
            ctx.stroke();
        }

        this.drawAxis(w);
        this.updateReadout();
        this.root.querySelector('[data-wf="live"]')?.toggleAttribute('hidden', this.live);
    }

    /** The box of the transmit frequency's label: to the right of its mark, or to the left near the
        right edge. Null if the mark is not in view. */
    txLabelBox(width) {
        if (this.txHz == null) return null;
        const x0 = this.hzToX(this.txHz);
        const x1 = Math.max(x0 + 3, this.hzToX(this.txHz + SIGNAL_HZ));
        if (x1 <= 0 || x0 >= width) return null;
        const text = `TX ${this.txHz} Hz${this.txOccupied ? ': occupied' : ''}`;
        const w = this.ctx.measureText(text).width + 6;
        const left = x1 + 2 + w > width ? x0 - 2 - w : x1 + 2;
        return { text, x0: left, x1: left + w, y0: 0, y1: 15 };
    }

    drawAxis(width) {
        const span = this.fHi - this.fLo;
        const maxLabels = Math.max(2, Math.floor(width / 80));
        const step = [10, 20, 25, 50, 100, 200, 250, 500, 1000].find(s => span / s <= maxLabels) ?? 1000;
        const key = `${this.fLo.toFixed(1)}:${this.fHi.toFixed(1)}:${step}`;
        if (key === this.axisKey) return;
        this.axisKey = key;
        this.axis.replaceChildren();
        for (let f = Math.ceil(this.fLo / step) * step; f <= this.fHi; f += step) {
            const tick = document.createElement('span');
            tick.className = 'wf-tick';
            const x = (f - this.fLo) / span;
            tick.style.left = `${(x * 100).toFixed(2)}%`;
            if (x > 0.94) tick.classList.add('wf-tick-end');   // keep labels inside the frame
            if (x < 0.04) tick.classList.add('wf-tick-start');
            tick.textContent = step >= 500 && f >= 1000 ? `${(f / 1000).toFixed(1)} kHz` : `${f} Hz`;
            this.axis.appendChild(tick);
        }
    }

    updateReadout() {
        if (!this.readout) return;
        if (!this.hover || !this.geometry) {
            const span = `${Math.round(this.fLo)} to ${Math.round(this.fHi)} Hz`;
            // Without this, signals without a label look like a fault.
            const hidden = !labelsAll(this.canvas.clientWidth, this.fHi - this.fLo) && [...this.labels.values()].some((l) => l.some((d) => !IMPORTANT.has(d.kind)));
            this.readout.textContent = `${span} · ${!this.live ? 'earlier slots' : hidden ? 'zoom in to see all labels' : 'latest slots'}`;
            return;
        }
        const hz = this.xToHz(this.hover.x);
        const r = this.rows[this.newestRow - this.yToRow(this.hover.y)];
        let text = `${Math.round(hz)} Hz`;
        if (r) {
            if (r.time != null) {
                const d = new Date(r.time);
                text += ` · ${pad2(d.getUTCHours())}:${pad2(d.getUTCMinutes())}:${pad2(d.getUTCSeconds())}.${Math.floor(d.getUTCMilliseconds() / 100)} UTC`;
            }
            const bin = Math.floor((hz - this.minFreq) / this.geometry.binHz);
            if (bin >= 0 && bin < r.data.length) {
                const above = r.data[bin] / 2 - 120 - (r.floor - FLOOR_DB);
                text += ` · ${Math.abs(above).toFixed(0)} dB ${above >= 0 ? 'above' : 'below'} the noise floor`;
            }
        }
        this.readout.textContent = text;
    }
}
