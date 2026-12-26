// Log panel: completed QSOs, newest first, with Edit for each, ADIF download and import, and
// Delete all. Deleting one QSO and importing can be undone until the next change. The QSOs
// themselves are kept by LogBook (saved in this browser; test-mode QSOs only until reload).

import { parseAdif } from '../adif.js';
import { bandLabel, bandName, formatMHz } from '../bands.js';
import { LogEditor } from './log_editor.js';
import { $, EDIT_ICON } from './dom.js';

const qsos = (n) => `${n} ${n === 1 ? 'QSO' : 'QSOs'}`;
const ROWS = 100; // QSOs shown until "Show all" is pressed

/** e.g. "Skipped 44 QSOs: 3 already in the log, 40 not FT8, 1 without a callsign or date." */
function skippedText({ duplicates, otherModes, incomplete }) {
    const reasons = [
        [duplicates, 'already in the log', 'already in the log'],
        [otherModes, 'not FT8', otherModes === 1 ? 'that is not FT8' : 'that are not FT8'],
        [incomplete, 'without a callsign or date', 'without a callsign or date'],
    ].filter(([n]) => n);
    if (!reasons.length) return '';
    if (reasons.length === 1) return ` Skipped ${qsos(reasons[0][0])} ${reasons[0][2]}.`;
    return ` Skipped ${qsos(duplicates + otherModes + incomplete)}: ${reasons.map(([n, text]) => `${n} ${text}`).join(', ')}.`;
}

const TEXT = {
    imported: (n, skipped) => `Imported ${qsos(n)}.${skippedText(skipped)}`,
    importUndone: (n) => (n === 1 ? 'Removed the imported QSO.' : `Removed the ${n} imported QSOs.`),
    importEmpty: (file) => `No QSOs found in ${file}. Choose an ADIF file (.adi or .adif).`,
    importError: (reason) => `No QSOs imported: the browser could not save the log. Browser error: ${reason}`,
    undo: 'Undo',
    undoImport: (n) => `Undo import of ${qsos(n)}`,
    undoDelete: (call) => `Undo delete of ${call}`,
    deleted: (call) => `Deleted the QSO with ${call}.`,
    restored: (call) => `Restored the QSO with ${call}.`,
    deleteError: (reason) => `QSO not deleted: the browser could not save the log. Browser error: ${reason}`,
    deleteAllError: (reason) => `QSOs not deleted: the browser could not save the log. Browser error: ${reason}`,
    undoError: (reason) => `Undo failed: the browser could not save the log. Browser error: ${reason}`,
    edit: (call) => `Edit QSO with ${call}`,
    showAll: (n) => `Show all (${n})`,
    count: (saved, test) => `${qsos(saved)} saved${test ? ` · ${test} test ${test === 1 ? 'QSO' : 'QSOs'}` : ''}`,
    testRow: 'Test mode',
    noDial: 'Unknown',
    noDialTitle: 'This QSO has no band or frequency in the ADIF file. To add them, edit the QSO. To record the band and frequency of later QSOs, choose the radio\'s frequency from the Dial frequency list at the top of the page, or connect Radio control (CAT).',
    confirmDelete: (n) => (n === 1 ? 'Delete 1 saved QSO?' : `Delete all ${n} saved QSOs?`),
    saveError: (reason) => `The log could not be saved in this browser (${reason}). Download ADIF before you close or reload the page, to keep a copy of your QSOs.`,
};

const pad = (n) => String(n).padStart(2, '0');
/** e.g. ["2026-10-29", "07:12"] (UTC). */
function utcDateTime(ms) {
    const d = new Date(ms);
    return [`${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}`, `${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}`];
}

/** A cell made of parts that a narrow screen may put on separate lines, e.g. date and time. */
function partsCell(parts) {
    const td = document.createElement('td');
    parts.forEach((text, i) => {
        if (i) td.append(' ');
        td.append(Object.assign(document.createElement('span'), { textContent: text }));
    });
    return td;
}

export class LogPanel {
    /** @param {import('../logbook.js').LogBook} logbook */
    constructor(logbook) {
        this.logbook = logbook;
        this.showAll = false;
        const confirmDialog = $('log-delete-dialog'); // not confirm(), which stops the timers that end a transmission
        let toDelete = [];
        this.undo = null; // {run, label} of the last delete or import, for the Undo button
        this.editor = new LogEditor({ logbook, onDelete: (entry) => this.deleteOne(entry) });
        logbook.addEventListener('change', () => this.render());
        $('log-import').addEventListener('click', () => $('log-import-file').click());
        $('log-import-file').addEventListener('change', async (e) => {
            const file = e.target.files?.[0];
            e.target.value = '';
            if (file) this.importFile(file.name, await file.arrayBuffer());
        });
        $('log-undo').addEventListener('click', () => this.undo?.run());
        $('log-show-all').addEventListener('click', () => { this.showAll = true; this.render(); });
        $('log-download').addEventListener('click', () => this.download());
        $('log-delete').addEventListener('click', () => {
            toDelete = logbook.saved.map((e) => e.id); // not a QSO logged while the dialog is open
            if (!toDelete.length) return;
            $('log-delete-heading').textContent = TEXT.confirmDelete(toDelete.length);
            confirmDialog.showModal();
        });
        $('log-delete-cancel').addEventListener('click', () => confirmDialog.close());
        $('log-delete-confirm').addEventListener('click', () => {
            confirmDialog.close();
            const error = logbook.clear(toDelete);
            this.showMessage(error ? TEXT.deleteAllError(error) : '');
        });
        confirmDialog.addEventListener('click', (e) => { if (e.target === confirmDialog) confirmDialog.close(); }); // outside it
        this.render();
    }

    /**
     * A line above the table, with an Undo button if undo is given.
     * After an import that added nothing, the earlier change can still be undone: pass
     * undo: this.undo, and the button says what it undoes.
     */
    showMessage(text, { undo = null, error = false } = {}) {
        $('log-undo').textContent = undo && undo === this.undo ? undo.label : TEXT.undo;
        this.undo = undo;
        const line = $('log-message');
        line.hidden = !text;
        line.classList.toggle('panel-error', error);
        line.querySelector('span').textContent = text;
        $('log-undo').hidden = !undo;
    }

    /** Runs a change that undoes another, and says what it did. */
    runUndo(change, done) {
        const reason = change();
        if (reason) this.showMessage(TEXT.undoError(reason), { undo: this.undo, error: true });
        else this.showMessage(done);
    }

    deleteOne(entry) {
        const reason = this.logbook.remove([entry.id]);
        if (reason) { this.showMessage(TEXT.deleteError(reason), { undo: this.undo, error: true }); return; }
        this.showMessage(TEXT.deleted(entry.dxCall), {
            undo: {
                label: TEXT.undoDelete(entry.dxCall),
                run: () => this.runUndo(() => this.logbook.restore(entry), TEXT.restored(entry.dxCall)),
            },
        });
    }

    /** @param {string} name file name  @param {ArrayBuffer} data the file */
    importFile(name, data) {
        // One character per byte, since ADIF field lengths are in bytes.
        const { entries, records, otherModes, incomplete } = parseAdif(new TextDecoder('windows-1252').decode(data));
        if (!records) { this.showMessage(TEXT.importEmpty(name), { undo: this.undo, error: true }); return; }
        const { ids, duplicates, error } = this.logbook.importEntries(entries);
        if (error) { this.showMessage(TEXT.importError(error), { undo: this.undo, error: true }); return; }
        this.showMessage(TEXT.imported(ids.length, { duplicates, otherModes, incomplete }), {
            undo: ids.length ? {
                label: TEXT.undoImport(ids.length),
                run: () => this.runUndo(() => this.logbook.remove(ids), TEXT.importUndone(ids.length)),
            } : this.undo,
        });
    }

    download() {
        const { logbook } = this;
        const text = logbook.toAdif();
        const myCall = logbook.saved.at(-1)?.myCall || 'ft8';
        const d = new Date();
        const name = `${myCall.replace(/[^A-Z0-9]+/gi, '-')}-ft8-log-${d.getUTCFullYear()}${pad(d.getUTCMonth() + 1)}${pad(d.getUTCDate())}.adi`;
        const url = URL.createObjectURL(new Blob([text], { type: 'text/plain' }));
        const a = Object.assign(document.createElement('a'), { href: url, download: name });
        a.click();
        setTimeout(() => URL.revokeObjectURL(url), 1000);
    }

    render() {
        const { logbook } = this;
        const entries = logbook.entries;
        const saved = logbook.saved.length;
        const shown = this.showAll ? entries : entries.slice(0, ROWS);
        $('log-rows').replaceChildren(...shown.map((q) => this.row(q)));
        $('log-show-all').hidden = shown.length === entries.length;
        $('log-show-all').textContent = TEXT.showAll(entries.length);
        $('log-empty').hidden = entries.length > 0;
        $('log-table').hidden = entries.length === 0;
        $('log-test-note').hidden = logbook.testEntries.length === 0;
        $('log-count').textContent = entries.length ? TEXT.count(saved, logbook.testEntries.length) : '';
        $('log-download').disabled = saved === 0;
        $('log-delete').disabled = saved === 0;
        $('log-error').hidden = !logbook.saveError;
        $('log-error').textContent = logbook.saveError ? TEXT.saveError(logbook.saveError) : '';
    }

    row(q) {
        const tr = document.createElement('tr');
        if (q.test) tr.className = 'log-test';
        tr.appendChild(partsCell(utcDateTime(q.startTime ?? q.endTime)));
        const cell = (text, className = '') => Object.assign(document.createElement('td'), { textContent: text, className });
        // The grid has its own column, or on a phone goes under the callsign (see qso.css).
        const grid = q.dxGrid ?? '';
        const call = cell('', 'call');
        // On a phone a callsign of 10 or more characters may wrap after a "/", e.g. VP2E/G4ABC/P.
        const parts = q.dxCall.length < 10 ? [q.dxCall] : q.dxCall.split(/(?<=\/)/);
        parts.forEach((part, i) => call.append(...(i ? [document.createElement('wbr')] : []), part));
        call.append(Object.assign(document.createElement('span'), { className: 'grid-under-call', textContent: grid }));
        tr.append(call, cell(grid, 'grid-column'), cell(q.sentReport ?? ''), cell(q.rcvdReport ?? ''));
        let td = document.createElement('td');
        if (q.test) {
            td.textContent = TEXT.testRow;
        } else if (q.dialHz) {
            const band = bandName(q.dialHz);
            td.textContent = band ?? formatMHz(q.dialHz);
            // No room for the frequency on a phone (see qso.css): Edit shows it.
            if (band) td.append(Object.assign(document.createElement('span'), { className: 'log-wide', textContent: ` · ${formatMHz(q.dialHz)}` }));
        } else if (q.band) {
            td.textContent = bandLabel(q.band);
        } else {
            td.textContent = TEXT.noDial;
            td.className = 'missing';
            td.title = TEXT.noDialTitle;
        }
        tr.appendChild(td);

        td = document.createElement('td');
        if (!q.test) {
            const edit = Object.assign(document.createElement('button'), { type: 'button', className: 'icon', title: TEXT.edit(q.dxCall), innerHTML: EDIT_ICON });
            edit.setAttribute('aria-label', TEXT.edit(q.dxCall));
            edit.addEventListener('click', () => this.editor.open(q));
            td.append(edit);
        }
        tr.appendChild(td);
        return tr;
    }
}
