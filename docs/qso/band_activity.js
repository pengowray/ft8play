// Band activity: decoded messages, newest slot first, sorted by frequency within a slot.
// Messages addressed to my call are marked strongly; CQ calls lightly. Messages from simulated
// stations (decode.simulated) are tagged, so that an answer from one isn't taken for a real QSO.

import { senderOf } from '../ft8_parts.js';

const MAX_SLOTS = 40;
const SIMULATED = { className: 'ba-tag ba-simulated', textContent: 'Simulated' };

const pad2 = (n) => String(n).padStart(2, '0');
export function utcTime(ms) {
    const d = new Date(ms);
    return `${pad2(d.getUTCHours())}:${pad2(d.getUTCMinutes())}:${pad2(d.getUTCSeconds())}`;
}

export class BandActivity {
    /**
     * @param {HTMLElement} root element containing a <tbody>-less <table> and an .ba-empty element
     * @param {{onHover?: (decode: object|null) => void, onSelect?: (decode: object) => void,
     *          onPick?: (decode: object) => void, onAnswer?: () => void,
     *          isOwn?: (decode: object, slot: number) => boolean, sentIn?: (slot: number) => boolean,
     *          worked?: (call: string) => ({bands: string[], anyBandUnknown: boolean, last: number}|null)}} options
     *   isOwn: whether a decode is my own transmission; sentIn: whether I transmitted in a slot; worked: earlier QSOs with a station (see LogBook)
     */
    constructor(root, { onHover = () => {}, onSelect = () => {}, onPick = () => {}, onAnswer = () => {}, isOwn = () => false, sentIn = () => false, worked = () => null } = {}) {
        this.root = root;
        this.table = root.querySelector('table');
        this.empty = root.querySelector('.ba-empty');
        this.help = root.querySelector('.help'); // how to answer: until a message is selected
        this.isOwn = isOwn;
        this.sentIn = sentIn;
        this.worked = worked;
        this.onHover = onHover;
        this.onSelect = onSelect; // click: select a decode
        this.onPick = onPick;     // double-click or Enter: answer it
        this.selected = null;     // the selected decode
        this.hasSelected = false; // a message has been selected at least once
        this.justSelected = false; // selected since the last slot was added
        this.scroller = root.querySelector('.ba-scroll');
        // Row under the selected message with an Answer button. Shown when the Transmit panel, which
        // has its own Answer button, is not beside the list (see qso.css).
        this.answerRow = root.querySelector('template').content.firstElementChild.cloneNode(true);
        this.answerRow.querySelector('button').addEventListener('click', () => {
            this.scroller.scrollTop = 0; // back to the newest messages
            this.justSelected = false;
            onAnswer();
        });
        this.myCall = '';
        this.filter = 'all';
        this.slots = []; // newest first: { key, time, decodes, receivedSeconds, band, tbody }
    }

    setMyCall(call) {
        this.myCall = (call || '').trim().toUpperCase();
        this.render();
    }

    /** Which messages to list: 'all', or 'mine' for CQs, messages to me and messages from me. */
    setFilter(filter) {
        this.filter = filter;
        this.scroller.scrollTop = 0; // to the newest messages: the ones in view may have gone
        this.render();
    }

    /** Draws every slot again, e.g. when the log has changed. Keeps the keyboard focus. */
    render() {
        const focused = document.activeElement;
        const row = [...this.table.rows].indexOf(focused);
        const inTable = this.table.contains(focused);
        for (const s of this.slots) this.renderSlot(s);
        if (inTable) (row < 0 ? focused : this.table.rows[row])?.focus({ preventScroll: true });
    }

    /**
     * @param {{slot: any, start: number|null, label: string|null, decodes: Array}} result
     * @param {string|null} band the band received, such as '40 m', or null if not known
     */
    addSlot({ slot, start, label, receivedSeconds, decodes }, band = null) {
        // A slot is decoded in parts if receiving stopped and started again during it: show it once.
        const same = this.slots.find((s) => s.key === slot);
        if (same) {
            decodes = [...same.decodes, ...decodes.filter((d) => !same.decodes.some((o) => o.text === d.text))]
                .sort((a, b) => a.freqHz - b.freqHz);
            receivedSeconds += same.receivedSeconds;
        }
        const time = start != null ? `${utcTime(start)} UTC` : label;
        const live = start != null; // not from a file
        if (decodes.length && !this.hasSelected) this.help.hidden = false;
        if (same) {
            Object.assign(same, { decodes, receivedSeconds });
            this.renderSlot(same);
            return;
        }
        // A message that the filter hides was listed while it was selected. Remove it now, because the
        // list moves anyway, and not on the click that selected another one.
        if (this.filter !== 'all') this.render();
        const s = { key: slot, time, live, decodes, receivedSeconds, band, tbody: document.createElement('tbody') };
        this.slots.unshift(s);
        this.renderSlot(s);
        // Where the list scrolls in its own box (see qso.css), keep the messages in place if the
        // user has scrolled down or just selected one, so that Answer doesn't move as it is pressed.
        const { scroller } = this;
        const hold = scroller.scrollTop > 0 || this.justSelected;
        this.justSelected = false;
        this.table.querySelector('thead').after(s.tbody);
        if (hold) scroller.scrollTop += s.tbody.offsetHeight;
        while (this.slots.length > MAX_SLOTS) this.slots.pop().tbody.remove();
        this.empty.hidden = true;
    }

    /** What kind of message this is, for the user: addressed to me, a CQ, or other. */
    classify(text) {
        const words = text.split(' ');
        if (this.myCall && words.some(w => w.replace(/[<>]/g, '') === this.myCall)) {
            return words[0].replace(/[<>]/g, '') === this.myCall ? 'to-me' : 'from-me';
        }
        if (words[0] === 'CQ') return 'cq';
        return '';
    }

    /** For a station that is in the log: what the tag says, and whether it is new on the band received. */
    workedTag(d, band) {
        const from = senderOf(d);
        const log = from ? this.worked(from) : null;
        if (!log) return null;
        const { bands, anyBandUnknown, last } = log;
        const newOnBand = !!band && !anyBandUnknown && !bands.includes(band);
        const text = newOnBand ? `New on ${band}` : !bands.length ? 'Worked before' : bands.length > 2 ? `Worked: ${bands.length} bands` : `Worked: ${bands.join(', ')}`;
        const date = new Date(last).toISOString().slice(0, 10);
        const where = bands.length ? `Worked on ${bands.join(', ')}` : 'Band not recorded';
        const title = `${where}. Last QSO: ${date}`;
        return { text, title, newOnBand };
    }

    slotTitle(s, shown) {
        const n = s.decodes.length;
        const count = `${shown < n ? `${shown} of ` : ''}${n} message${n === 1 ? '' : 's'}${shown < n ? ' shown' : ''}`;
        // A slot heard only in part (receiving started or stopped during it) can't decode fully.
        const partly = s.live && s.receivedSeconds != null && s.receivedSeconds < 13;
        // A radio that transmitted in the slot didn't receive in it.
        if (partly && this.sentIn(s.key)) return `${s.time} · ${n ? `${count} · ` : ''}you transmitted in this slot`;
        return `${s.time} · ${count}${partly ? ` · only ${s.receivedSeconds.toFixed(0)} s of this slot received` : ''}`;
    }

    renderSlot(s) {
        const kindOf = (d) => (this.isOwn(d, s.key) ? 'own' : this.classify(d.text));
        // The selected message stays, because Answer in the Transmit panel is for it.
        const shown = this.filter === 'all' ? s.decodes : s.decodes.filter((d) => kindOf(d) || d === this.selected);
        const rows = [];
        const header = document.createElement('tr');
        header.className = 'ba-slot';
        const th = document.createElement('th');
        th.colSpan = 4;
        th.scope = 'rowgroup';
        th.textContent = this.slotTitle(s, shown.length);
        if (s.decodes.some((d) => d.simulated)) th.append(Object.assign(document.createElement('span'), SIMULATED));
        header.appendChild(th);
        rows.push(header);

        for (const d of shown) {
            const tr = document.createElement('tr');
            const kind = kindOf(d);
            // Only for messages that the user may answer. Green is for a CQ that would be a new QSO.
            const worked = kind === 'cq' || kind === 'to-me' ? this.workedTag(d, s.band) : null;
            const label = { 'to-me': 'To you', cq: worked ? null : 'Calling CQ', own: 'Sent by you' }[kind];
            if (kind && !(kind === 'cq' && worked && !worked.newOnBand)) tr.className = `ba-${kind}`;
            const cells = [
                d.snr == null ? '' : String(Math.round(d.snr)),
                d.dt.toFixed(1).replace(/^-0\.0$/, '0.0'),
                String(Math.round(d.freqHz)),
                d.text,
            ];
            cells.forEach((value, i) => {
                const td = document.createElement('td');
                td.textContent = value;
                if (i === 3) {
                    td.className = 'ba-msg';
                    const tags = [];
                    if (label) tags.push({ className: 'ba-tag', textContent: label });
                    if (d.simulated && (kind === 'to-me' || kind === 'own')) tags.push(SIMULATED);
                    if (worked) tags.push({ className: `ba-tag ${worked.newOnBand ? 'ba-new-band' : 'ba-worked'}`, textContent: worked.text, title: worked.title });
                    // A tag that doesn't fit wraps by itself.
                    for (const t of tags) td.append(document.createElement('wbr'), Object.assign(document.createElement('span'), t));
                }
                tr.appendChild(td);
            });
            d.slot = s.key;
            tr.tabIndex = 0;
            tr.addEventListener('mouseenter', () => this.onHover(d));
            tr.addEventListener('mouseleave', () => this.onHover(null));
            tr.addEventListener('click', () => this.select(tr, d));
            tr.addEventListener('dblclick', () => this.onPick(d));
            tr.addEventListener('keydown', (e) => { if (e.key === 'Enter') { this.select(tr, d); this.onPick(d); } });
            rows.push(tr);
            if (d === this.selected) {
                tr.classList.add('ba-selected');
                rows.push(this.answerRow);
            }
        }
        s.tbody.replaceChildren(...rows);
    }

    select(tr, d) {
        this.table.querySelector('.ba-selected')?.classList.remove('ba-selected');
        this.selected = d;
        this.justSelected = true;
        this.hasSelected = true;
        this.help.hidden = true;
        tr.classList.add('ba-selected');
        tr.after(this.answerRow);
        this.onSelect(d);
        this.answerRow.scrollIntoView({ block: 'nearest' }); // the end of the list box may hide it
    }

    deselect() {
        this.table.querySelector('.ba-selected')?.classList.remove('ba-selected');
        const { answerRow, scroller } = this;
        // Keep the messages in view in place if the Answer button was above them.
        const above = answerRow.isConnected && answerRow.getBoundingClientRect().top < scroller.getBoundingClientRect().top;
        const height = answerRow.offsetHeight;
        answerRow.remove();
        if (above) scroller.scrollTop -= height;
        this.selected = null;
        this.justSelected = false;
    }

    /**
     * The Answer button under the selected message.
     * @param {{hidden: boolean, label: string, blocker: Node|null, primary: boolean}} answer
     *   blocker: what is missing, if the button is disabled
     */
    setAnswer({ hidden, label, blocker, primary }) {
        this.answerRow.hidden = hidden;
        const button = this.answerRow.querySelector('button');
        button.textContent = label;
        button.disabled = !!blocker;
        button.classList.toggle('primary', primary);
        this.answerRow.querySelector('.tx-blocker').replaceChildren(...(blocker ? [blocker] : []));
    }

    clear() {
        for (const s of this.slots) s.tbody.remove();
        this.slots = [];
        this.empty.hidden = false;
        this.help.hidden = true;
    }
}
