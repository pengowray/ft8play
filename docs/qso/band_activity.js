// Band activity: decoded messages, newest slot first, sorted by frequency within a slot.
// Messages addressed to my call are marked strongly; CQ calls lightly.

const MAX_SLOTS = 40;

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
     *          isOwn?: (decode: object, slot: number) => boolean}} options
     *   isOwn: whether a decode is my own transmission
     */
    constructor(root, { onHover = () => {}, onSelect = () => {}, onPick = () => {}, onAnswer = () => {}, isOwn = () => false } = {}) {
        this.root = root;
        this.table = root.querySelector('table');
        this.empty = root.querySelector('.ba-empty');
        this.help = root.querySelector('.help'); // how to answer: until a message is selected
        this.isOwn = isOwn;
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
        this.slots = []; // newest first: { key, title, decodes, tbody }
    }

    setMyCall(call) {
        this.myCall = (call || '').trim().toUpperCase();
        for (const s of this.slots) this.renderSlot(s);
    }

    /**
     * @param {{slot: any, start: number|null, label: string|null, decodes: Array}} result
     */
    addSlot({ slot, start, label, receivedSeconds, decodes }) {
        // A slot is decoded in parts if receiving stopped and started again during it: show it once.
        const same = this.slots.find((s) => s.key === slot);
        if (same) {
            decodes = [...same.decodes, ...decodes.filter((d) => !same.decodes.some((o) => o.text === d.text))]
                .sort((a, b) => a.freqHz - b.freqHz);
            receivedSeconds += same.receivedSeconds;
        }
        const time = start != null ? utcTime(start) : null;
        const count = `${decodes.length} message${decodes.length === 1 ? '' : 's'}`;
        let title = start != null ? `${time} UTC · ${count}` : `${label} · ${count}`;
        // A slot heard only in part (receiving started or stopped during it) can't decode fully.
        if (start != null && receivedSeconds != null && receivedSeconds < 13) {
            title += ` · only ${receivedSeconds.toFixed(0)} s of this slot received`;
        }
        if (decodes.length && !this.hasSelected) this.help.hidden = false;
        if (same) {
            Object.assign(same, { title, decodes, receivedSeconds });
            this.renderSlot(same);
            return;
        }
        const s = { key: slot, title, decodes, receivedSeconds, tbody: document.createElement('tbody') };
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

    renderSlot(s) {
        const rows = [];
        const header = document.createElement('tr');
        header.className = 'ba-slot';
        const th = document.createElement('th');
        th.colSpan = 4;
        th.scope = 'rowgroup';
        th.textContent = s.title;
        header.appendChild(th);
        rows.push(header);

        for (const d of s.decodes) {
            const tr = document.createElement('tr');
            const kind = this.isOwn(d, s.key) ? 'own' : this.classify(d.text);
            if (kind) tr.className = `ba-${kind}`;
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
                    const label = { 'to-me': 'To you', cq: 'Calling CQ', own: 'Sent by you' }[kind];
                    if (label) {
                        const tag = document.createElement('span');
                        tag.className = 'ba-tag';
                        tag.textContent = label;
                        td.append(document.createElement('wbr'), tag); // a tag that doesn't fit wraps by itself
                    }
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
