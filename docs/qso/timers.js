// Timers that stay accurate while the page is in the background. Browsers limit setTimeout to
// about once a second in a background tab, but not in a worker, so a small worker does the
// waiting. Outside a browser (tests) these are plain setTimeout.

let worker = null;
let nextId = 1;
const pending = new Map(); // id -> fn

function timerWorker() {
    if (worker || typeof Worker === 'undefined' || typeof document === 'undefined') return worker;
    worker = new Worker(new URL('./timer_worker.js', import.meta.url));
    worker.onmessage = (e) => {
        const fn = pending.get(e.data);
        pending.delete(e.data);
        fn?.();
    };
    return worker;
}

/** Runs fn after ms. Returns a function that cancels it. */
export function after(ms, fn) {
    const w = timerWorker();
    if (!w) {
        const timer = setTimeout(fn, ms);
        return () => clearTimeout(timer);
    }
    const id = nextId++;
    pending.set(id, fn);
    w.postMessage({ id, ms });
    return () => { pending.delete(id); };
}

/** Resolves after ms. */
export const sleep = (ms) => new Promise((resolve) => { after(ms, resolve); });
