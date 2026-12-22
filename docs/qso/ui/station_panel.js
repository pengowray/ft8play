// My call and My grid, in the Transmit panel: one line once both are filled in, with an Edit button.
// The fields open and close only on page load or when the user asks (Edit, Done or Enter), never
// because a field changed: the buttons below would move as the user is about to press one.

import { $, EDIT_ICON, store } from './dom.js';

export class StationPanel {
    /**
     * @param {{qso: import('../qso_controller.js').QsoController, onChange: (call: string) => void}} options
     */
    constructor({ qso, onChange }) {
        Object.assign(this, { qso, onChange });
        this.fields = [$('my-call'), $('my-grid')];
        $('my-call').value = store.get('myCall');
        $('my-grid').value = store.get('myGrid');
        for (const field of this.fields) {
            field.addEventListener('change', () => this.apply());
            field.addEventListener('keydown', (e) => { if (e.key === 'Enter') this.done(); });
        }
        $('station-edit').innerHTML = EDIT_ICON;
        $('station-edit').addEventListener('click', () => { this.setOpen(true); $('my-call').focus(); });
        $('station-done').addEventListener('click', () => this.done());
        this.apply();
        this.setOpen(!!qso.blocker());
    }

    apply() {
        const [call, grid] = this.fields.map((f) => f.value.trim().toUpperCase());
        store.set('myCall', call);
        store.set('myGrid', grid);
        this.qso.setStation(call, grid);
        this.onChange(call);
        $('station-text').textContent = `${call} · ${grid}`;
    }

    done() {
        this.apply();
        const missing = this.qso.blocker();
        if (missing) {
            $(missing === 'call' ? 'my-call' : 'my-grid').focus();
            return;
        }
        this.setOpen(false);
        $('station-edit').focus();
    }

    setOpen(open) {
        $('station-form').hidden = !open;
        $('station-line').hidden = open;
    }
}
