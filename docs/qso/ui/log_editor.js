// Dialog for editing or deleting one logged QSO.

import { bandLabel } from '../bands.js';
import { $, dialOptions } from './dom.js';

const TEXT = {
    callHint: 'Enter a callsign, such as W9XYZ',
    gridHint: 'Enter 4 or 6 characters, such as FN42 or FN42ab, or leave empty',
    startHint: 'Enter a UTC date and time, such as 2026-10-29 07:12',
    saveError: (reason) => `Changes not saved: the browser could not save the log. Browser error: ${reason}`,
    unknown: 'Unknown',
    bandOnly: (band) => `${bandLabel(band)} (frequency unknown)`,
};
const GRID = /^[A-R]{2}\d{2}([A-X]{2}(\d{2})?)?$/i;
const CALL = /^(?=.*\d)(?=.*[A-Z])[A-Z\d/]{3,}$/i;

/**
 * Start time as the log shows it, e.g. "2026-10-29 07:12" (UTC). This is a text field because
 * a datetime-local input uses the browser's own format, which may be a 12-hour clock.
 */
const toInput = (ms) => new Date(ms).toISOString().slice(0, 16).replace('T', ' ');
/** The time typed, in ms, or null if it isn't a valid date and time. Seconds are optional. */
function fromInput(value) {
    const m = /^(\d{4}-\d{2}-\d{2})[ T]+(\d{2}:\d{2})(:\d{2})?$/.exec(value.trim());
    const ms = m ? Date.parse(`${m[1]}T${m[2]}${m[3] ?? ':00'}Z`) : NaN;
    // Date.parse accepts 31 February as 3 March.
    return Number.isNaN(ms) || toInput(ms) !== `${m[1]} ${m[2]}` ? null : ms;
}

export class LogEditor {
    /**
     * @param {{logbook: import('../logbook.js').LogBook, onDelete: (entry: object) => void}} options
     *   onDelete: called when the user presses Delete QSO
     */
    constructor({ logbook, onDelete }) {
        this.logbook = logbook;
        this.entry = null;
        this.dialog = $('log-editor');
        this.call = $('edit-call');
        this.grid = $('edit-grid');
        this.start = $('edit-start');
        // An unchanged value is always allowed: an imported call or grid may not pass these checks,
        // and the rest of that QSO must still be editable.
        const check = (input, ok, hint) => input.addEventListener('input', () => {
            const unchanged = input.value === input.defaultValue;
            input.setCustomValidity(unchanged || ok(input.value.trim()) ? '' : hint);
        });
        check(this.call, (v) => CALL.test(v), TEXT.callHint);
        check(this.grid, (v) => !v || GRID.test(v), TEXT.gridHint);
        check(this.start, (v) => fromInput(v) != null, TEXT.startHint);
        $('edit-cancel').addEventListener('click', () => this.dialog.close());
        $('edit-delete').addEventListener('click', () => { this.dialog.close(); onDelete(this.entry); });
        this.dialog.addEventListener('click', (e) => { if (e.target === this.dialog) this.dialog.close(); }); // outside it
        this.dialog.querySelector('form').addEventListener('submit', (e) => { e.preventDefault(); this.save(); });
    }

    open(entry) {
        this.entry = entry;
        this.call.defaultValue = entry.dxCall;
        this.grid.defaultValue = entry.dxGrid ?? '';
        this.start.defaultValue = toInput(entry.startTime ?? entry.endTime);
        for (const input of [this.call, this.grid, this.start]) {
            input.value = input.defaultValue;
            input.dispatchEvent(new Event('input'));
        }
        $('edit-sent').value = entry.sentReport ?? '';
        $('edit-rcvd').value = entry.rcvdReport ?? '';
        $('edit-dial').replaceChildren(...dialOptions(entry.dialHz, entry.band ? TEXT.bandOnly(entry.band) : TEXT.unknown));
        $('edit-dial').value = entry.dialHz ?? '';
        $('edit-error').hidden = true;
        this.dialog.showModal();
    }

    save() {
        const { entry } = this;
        const oldStart = entry.startTime ?? entry.endTime;
        // The field has no seconds, so an unchanged time must not be written back.
        const newStart = this.start.value.trim() === toInput(oldStart) ? oldStart : fromInput(this.start.value);
        const dialHz = Number($('edit-dial').value) || null;
        const error = this.logbook.edit(entry.id, {
            dxCall: this.call.value.trim().toUpperCase(),
            dxGrid: this.grid.value.trim() || undefined,
            startTime: newStart,
            endTime: entry.endTime + newStart - oldStart, // the QSO is as long as before
            sentReport: $('edit-sent').value.trim() || undefined,
            rcvdReport: $('edit-rcvd').value.trim() || undefined,
            dialHz,
            band: dialHz ? undefined : entry.band,
        });
        $('edit-error').hidden = !error;
        $('edit-error').textContent = error ? TEXT.saveError(error) : '';
        if (!error) this.dialog.close();
    }
}
