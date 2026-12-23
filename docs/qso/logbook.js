// The QSO log. QSOs are saved in the browser (localStorage) and kept between visits;
// QSOs made in test mode are kept only until the page closes, and are never exported.
// No DOM, apart from listening for other tabs changing the saved log.
//
// Another tab can change the saved log at any time, so every change reads it again, applies to
// QSOs by id, and writes it back. Undo does the opposite change, rather than putting back an
// old copy of the log, which could delete a QSO that another tab added in between.
//
// Events (CustomEvent): 'change' (QSOs were added, edited or deleted, here or in another tab).

import { toAdif } from './adif.js';
import { adifBand, bandLabel } from './bands.js';

const STORAGE_KEY = 'qso.log';
const SAME_QSO_MS = 60000; // some programs log start times without seconds

/**
 * @typedef {{id?: string, startTime: number, endTime: number, dxCall: string, dxGrid?: string, sentReport?: string,
 *            rcvdReport?: string, myCall: string, myGrid: string, dialHz: number|null, txFreqHz: number,
 *            band?: string, mode: string, test?: boolean}} LogEntry
 *   id: added by LogBook. band: ADIF band name of an imported QSO that has no frequency.
 */

/** QSOs saved before ids were added get the same id in every tab. */
const withId = (e) => (e.id ? e : { ...e, id: `${e.startTime}-${e.dxCall}-${e.endTime}` });
const byEndTime = (a, b) => a.endTime - b.endTime;
const bandOf = (e) => adifBand(e.dialHz) ?? e.band ?? null;

function groupByCall(entries) {
    const byCall = new Map();
    for (const e of entries) byCall.set(e.dxCall, [...(byCall.get(e.dxCall) ?? []), e]);
    return byCall;
}

/** Same station, band (if both are known) and start time. */
function isSameQso(a, b) {
    const bandA = bandOf(a), bandB = bandOf(b);
    return a.dxCall === b.dxCall && Math.abs(a.startTime - b.startTime) < SAME_QSO_MS
        && (!bandA || !bandB || bandA === bandB);
}

export class LogBook extends EventTarget {
    /** @param {{storage?: Storage|null}} options storage: where saved QSOs live (default localStorage) */
    constructor({ storage } = {}) {
        super();
        try { this.storage = storage === undefined ? globalThis.localStorage ?? null : storage; } catch { this.storage = null; }
        this.pending = [];        // QSOs whose save failed; saved again with the next change
        this.saved = this.read();
        this.testEntries = [];
        this.saveError = this.storage ? '' : 'storage unavailable';
        globalThis.addEventListener?.('storage', (e) => { if (e.key === STORAGE_KEY) this.reload(); });
    }

    /** Another tab changed the saved log: read it again, keeping QSOs not yet saved here. */
    reload() {
        this.saved = this.current();
        this.changed();
    }

    /** Saved QSOs from storage. */
    read() {
        try {
            const list = JSON.parse(this.storage?.getItem(STORAGE_KEY) ?? '[]');
            return Array.isArray(list) ? list.map(withId) : [];
        } catch {
            return [];
        }
    }

    /** The log as it is now in storage, with QSOs not yet saved here, oldest first. */
    current() {
        return [...this.read(), ...this.pending].sort(byEndTime);
    }

    /** Writes the log to storage. Returns the reason if that failed, or ''. */
    write(list) {
        try {
            this.storage.setItem(STORAGE_KEY, JSON.stringify(list));
            this.pending = [];
            this.saveError = '';
            return '';
        } catch (err) {
            return err.message || String(err);
        }
    }

    /**
     * Applies fn to the log and saves the result. If saving fails nothing is changed.
     * @param {(list: LogEntry[]) => LogEntry[]} fn
     * @returns {string} why saving failed, or ''
     */
    update(fn) {
        const list = fn(this.current()).sort(byEndTime);
        if (this.storage) {
            const error = this.write(list);
            if (error) return error;
        } else {
            this.pending = list;
        }
        this.saved = list;
        this.changed();
        return '';
    }

    /** All QSOs to show, newest first, test-mode ones included. */
    get entries() {
        return [...this.saved, ...this.testEntries].sort((a, b) => byEndTime(b, a));
    }

    /**
     * Earlier QSOs with a station, or null if there are none.
     * @param {string} call the full callsign, as in the log
     * @param {{test?: boolean}} options test: count test-mode QSOs too
     * @returns {{bands: string[], anyBandUnknown: boolean, last: number}|null} bands: such as '40 m',
     *   the latest first; last: end time of the latest QSO (ms)
     */
    worked(call, { test = false } = {}) {
        this.byCall ??= groupByCall(this.entries);
        const list = (this.byCall.get(call) ?? []).filter((e) => test || !e.test);
        if (!list.length) return null;
        const bands = new Set(list.map(bandOf));
        const anyBandUnknown = bands.delete(null);
        return { bands: [...bands].map(bandLabel), anyBandUnknown, last: list[0].endTime };
    }

    /** Logs a QSO made now. If it can't be saved it is kept in the page, and saveError is set. */
    add(entry) {
        entry = { ...entry, id: crypto.randomUUID() };
        if (entry.test) {
            this.testEntries.push(entry);
        } else {
            this.pending.push(entry);
            this.saved = this.current();
            if (this.storage) this.saveError = this.write(this.saved);
        }
        this.changed();
    }

    /** Changes some fields of a saved QSO. Returns why saving failed, or ''. */
    edit(id, changes) {
        return this.update((list) => list.map((e) => (e.id === id ? { ...e, ...changes } : e)));
    }

    /** Deletes QSOs by id. Returns why saving failed, or ''. */
    remove(ids) {
        const gone = new Set(ids);
        return this.update((list) => list.filter((e) => !gone.has(e.id)));
    }

    /** Puts back a deleted QSO. Returns why saving failed, or ''. */
    restore(entry) {
        return this.update((list) => [...list.filter((e) => e.id !== entry.id), entry]);
    }

    /**
     * Adds QSOs from another log (see parseAdif), except those already here.
     * @param {LogEntry[]} entries
     * @returns {{ids: string[], duplicates: number, error: string}} ids: the QSOs added
     */
    importEntries(entries) {
        const ids = [];
        let duplicates = 0;
        const error = this.update((list) => {
            const byCall = new Map();
            const remember = (e) => { byCall.set(e.dxCall, [...(byCall.get(e.dxCall) ?? []), e]); };
            list.forEach(remember);
            const added = [];
            for (const e of entries) {
                if (byCall.get(e.dxCall)?.some((other) => isSameQso(e, other))) { duplicates++; continue; }
                const entry = { ...e, id: crypto.randomUUID() };
                remember(entry);
                added.push(entry);
                ids.push(entry.id);
            }
            return [...list, ...added];
        });
        return { ids: error ? [] : ids, duplicates, error };
    }

    /**
     * Deletes saved QSOs by id (default: every one), and the test-mode ones. Returns why saving
     * failed, or ''.
     */
    clear(ids = this.saved.map((e) => e.id)) {
        const error = this.remove(ids);
        if (error) return error;
        this.testEntries = [];
        this.changed();
        return '';
    }

    /** The saved QSOs as an ADIF file. */
    toAdif(options) {
        return toAdif(this.saved, options);
    }

    changed() {
        this.byCall = null;
        this.dispatchEvent(new CustomEvent('change'));
    }
}
