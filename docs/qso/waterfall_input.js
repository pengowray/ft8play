// Mouse, touch and keyboard control of the waterfall, and its buttons.
//
// Mouse: wheel zooms frequency around the pointer (Alt+wheel zooms time), Shift+wheel or a
// sideways scroll pans frequency, dragging pans frequency and time, double-click resets. A click
// picks a frequency (onPickFreq).
// Touch: drag to pan, pinch to zoom, tap to pick a frequency. Keyboard (when focused): arrows pan, + and - zoom,
// 0 resets, Home goes back to live.

import { snapTxFreq } from './tx_freq.js';

const DRAG_PX = 5;       // a press that moves less than this is a click

/** @param {import('./waterfall.js').Waterfall} view */
export function bindWaterfallInput(view) {
    const c = view.canvas;
    c.tabIndex = 0;
    c.addEventListener('wheel', (e) => {
        if (!view.geometry) return;
        e.preventDefault();
        if (e.altKey) {
            view.zoomRows(Math.exp(-e.deltaY * 0.0015));
        } else if (e.shiftKey || Math.abs(e.deltaX) > Math.abs(e.deltaY)) {
            view.panFreq((e.shiftKey ? e.deltaY : e.deltaX) * view.hzPerPx);
        } else {
            view.zoomFreq(Math.exp(-e.deltaY * 0.0015), view.xToHz(e.offsetX));
        }
    }, { passive: false });

    c.addEventListener('pointerdown', (e) => {
        try { c.setPointerCapture(e.pointerId); } catch { /* pointer already gone */ }
        view.pointers.set(e.pointerId, { x: e.offsetX, y: e.offsetY });
        // One finger or button that stays in place is a click; anything else moves the view.
        view.press = view.pointers.size === 1 && e.button === 0 ? { x: e.offsetX, y: e.offsetY } : null;
    });
    c.addEventListener('pointermove', (e) => {
        const prev = view.pointers.get(e.pointerId);
        if (e.pointerType === 'mouse' || view.pointers.size <= 1) view.hover = { x: e.offsetX, y: e.offsetY };
        if (view.press && Math.hypot(e.offsetX - view.press.x, e.offsetY - view.press.y) >= DRAG_PX) view.press = null;
        if (prev && view.geometry && !view.press) {
            if (view.pointers.size === 1) {
                view.panFreq(-(e.offsetX - prev.x) * view.hzPerPx);
                view.panRows((e.offsetY - prev.y) * view.rowsPerPx);
            } else if (view.pointers.size === 2) {
                // Pinch: zoom frequency by the change in horizontal distance between the fingers.
                const other = [...view.pointers.entries()].find(([id]) => id !== e.pointerId)[1];
                const before = Math.abs(prev.x - other.x), after = Math.abs(e.offsetX - other.x);
                if (before > 10 && after > 10) view.zoomFreq(after / before, view.xToHz((e.offsetX + other.x) / 2));
            }
            view.pointers.set(e.pointerId, { x: e.offsetX, y: e.offsetY });
        }
        view.queueRender();
    });
    const end = (e) => { view.pointers.delete(e.pointerId); };
    c.addEventListener('pointerup', end);
    c.addEventListener('pointercancel', end);
    c.addEventListener('pointerleave', () => { view.hover = null; view.queueRender(); });
    c.addEventListener('click', (e) => {
        if (!view.press || !view.geometry || e.detail > 1) return;
        view.onPickFreq(snapTxFreq(view.xToHz(view.press.x)));
    });
    c.addEventListener('dblclick', () => {
        view.onDoubleClick();
        view.resetView();
    });
    c.addEventListener('keydown', (e) => {
        if (!view.geometry) return;
        const step = (view.fHi - view.fLo) * 0.1;
        const action = {
            ArrowLeft: () => view.panFreq(-step),
            ArrowRight: () => view.panFreq(step),
            ArrowUp: () => view.panRows(view.rowsVisible * 0.25),
            ArrowDown: () => view.panRows(-view.rowsVisible * 0.25),
            '+': () => view.zoomFreq(1.5),
            '=': () => view.zoomFreq(1.5),
            '-': () => view.zoomFreq(1 / 1.5),
            '0': () => view.resetView(),
            Home: () => view.goLive(),
        }[e.key];
        if (action) { e.preventDefault(); action(); }
    });

    view.root.querySelectorAll('[data-wf]').forEach((btn) => btn.addEventListener('click', () => {
        if (!view.geometry) return;
        ({
            'zoom-in': () => view.zoomFreq(2),
            'zoom-out': () => view.zoomFreq(0.5),
            'reset': () => view.resetView(),
            'live': () => view.goLive(),
        })[btn.dataset.wf]?.();
    }));
}
