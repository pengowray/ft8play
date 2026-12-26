// My call, My grid and Country, in the Transmit panel: one line once My call and My grid are filled
// in, with an Edit button.
// The fields open and close only on page load or when the user asks (Edit, Done or Enter), never
// because a field changed: the buttons below would move as the user is about to press one.

import { COUNTRIES } from '../countries.js';
import { OTHER_COUNTRY, countryOfCall } from '../country_check.js';
import { $, EDIT_ICON, store } from './dom.js';

export class StationPanel {
    /**
     * @param {{qso: import('../qso_controller.js').QsoController, country: import('../country_check.js').CountryCheck,
     *          onChange: (call: string) => void}} options
     */
    constructor({ qso, country, onChange }) {
        Object.assign(this, { qso, country, onChange });
        this.fields = [$('my-call'), $('my-grid')];
        $('my-call').value = store.get('myCall');
        $('my-grid').value = store.get('myGrid');
        for (const field of this.fields) {
            field.addEventListener('change', () => this.apply());
            field.addEventListener('keydown', (e) => { if (e.key === 'Enter') this.done(); });
        }
        const select = $('my-country');
        const listed = Object.entries(COUNTRIES).sort(([, a], [, b]) => a.name.localeCompare(b.name, 'en'));
        select.replaceChildren(new Option('', ''), ...listed.map(([code, { name }]) => new Option(name, code)), new Option('Other country (rules not checked)', OTHER_COUNTRY));
        select.value = country.chosen;
        select.addEventListener('change', () => { country.choose(select.value); this.renderLine(); });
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
        this.country.setCall(call);
        this.onChange(call);
        const fromCall = countryOfCall(call);
        $('my-country').options[0].textContent = fromCall ? `${COUNTRIES[fromCall].name} (from My call)` : 'Not set';
        this.renderLine();
    }

    renderLine() {
        const { country, qso } = this;
        // So that a user who has mistyped the callsign, such as VK3PG0 with a zero, notices it.
        const nonstandard = qso.myCallIsNonstandard;
        $('my-call-kind').hidden = $('my-grid-kind').hidden = !nonstandard;
        const kind = nonstandard ? [Object.assign(document.createElement('span'), { className: 'station-kind', textContent: ' (nonstandard)' })] : [];
        $('station-text').replaceChildren(qso.myCall, ...kind, ...[qso.myGrid, country.name].filter(Boolean).map((text) => ` · ${text}`));
    }

    done() {
        this.apply();
        const missing = this.qso.blocker();
        if (missing) {
            $(missing === 'grid' ? 'my-grid' : 'my-call').focus();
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
