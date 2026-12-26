// Runs QSOs: feeds decodes to the sequencer and books the sequencer's next message on the
// transmitter, in the right slots, while transmitting is enabled. No DOM.
//
// Safety rules:
//   - nothing is transmitted unless enabled() is true (the user enables it for each QSO)
//   - nothing starts by itself: a QSO starts only when the user calls CQ or answers a decode
//   - halt() stops the current transmission at once and turns transmitting off
//   - transmitting is turned off when a QSO is complete, or when a call gets no reply
//   - nothing is booked while mayTransmit() is false: transmitting is turned off instead
//
// Events (CustomEvent): 'change' (state, next message or transmitting changed),
// 'logged' (detail: a completed QSO, with the dial and audio frequencies it was made on).

import { Sequencer, STATE } from './sequencer.js';

// A message decided up to this long after its slot began is still sent in that slot (as
// WSJT-X does when the decodes arrive late); later than that, it waits for the next slot.
const LATE_START_SECONDS = 1.5;

export class QsoController extends EventTarget {
    /**
     * @param {{clock: object, transmitter: import('./tx.js').Transmitter, receiving?: () => boolean,
     *   occupiedIn?: (slot: number) => boolean, dialHz?: () => number|null, mayTransmit?: () => boolean}} options
     *   occupiedIn: whether another station was received on my transmit frequency in a slot
     *   dialHz: the dial frequency now, for the log
     *   mayTransmit: false while the page doesn't let the user transmit on these frequencies
     */
    constructor({ clock, transmitter, receiving = () => false, occupiedIn = () => false, dialHz = () => null, mayTransmit = () => true }) {
        super();
        this.clock = clock;
        this.tx = transmitter;
        this.receiving = receiving;
        this.occupiedIn = occupiedIn;
        this.dialHz = dialHz;
        this.mayTransmit = mayTransmit;
        this.myCall = '';
        this.myGrid = '';
        this.txFreqHz = 1500;
        this.enabled = false;
        this.enabling = null;     // an unfinished enableAfter(); null once it ends or is cancelled
        this.seq = null;
        this.override = null;     // { key, text } chosen by the user instead of the sequencer's next
        this.booked = null;       // slot index of a booked transmission
        this.stoppedQso = null;   // station of a QSO the user stopped before it was complete
        this.sent = [];           // my latest transmissions: { slot, text, freqHz, seq, dialHz }
        // While calling CQ, one CQ is left out now and then to receive in that slot: a radio doesn't
        // receive while it transmits, so another station on my frequency would not be noticed.
        this.listenBetweenCqs = false;
        this.cqsBeforeListening = 5;
        this.cqsInARow = 0;
        this.listenSlot = null;   // the slot index to receive in
        this.listenedSlot = null; // the latest listenSlot, until it is decoded
        // Whether to turn transmit off if a station was on my frequency in that slot. The CQ stays
        // ready. Not again on a frequency where the user went on calling after that.
        this.pauseCqIfOccupied = false;
        this.cqPaused = false;
        this.acceptedHz = null;
        this.log = [];
        this.lastError = '';

        this.tx.addEventListener('done', (e) => this.onTxDone(e.detail));
        this.tx.addEventListener('ptton', (e) => {
            const { slot, sent, freqHz, seq } = e.detail;
            this.sent = [...this.sent.slice(-99), { slot, text: sent, freqHz, seq, dialHz: this.dialHz() }];
        });
        for (const type of ['scheduled', 'ptton', 'audiostart', 'pttoff']) this.tx.addEventListener(type, () => this.changed());
    }

    setStation(myCall, myGrid) {
        this.myCall = (myCall || '').trim().toUpperCase();
        this.myGrid = (myGrid || '').trim().toUpperCase();
        if (this.seq && this.seq.myCall !== this.myCall) this.stopQso();
        this.changed();
    }

    /** What must be entered before transmit can be enabled: 'call', 'grid', or null if nothing. */
    blocker() {
        if (!this.myCall) return 'call';
        if (!/^[A-R]{2}\d{2}([A-X]{2})?$/.test(this.myGrid)) return 'grid';
        return null;
    }

    /**
     * Turns transmitting on when prepare() has finished, unless it returned false, or transmitting
     * was stopped in the meantime.
     * @param {(cancelled: () => boolean) => Promise<boolean>} prepare
     */
    async enableAfter(prepare) {
        if (this.enabled || this.enabling) return;
        const request = this.enabling = {};
        const cancelled = () => this.enabling !== request;
        try {
            if (await prepare(cancelled) && !cancelled() && this.next) this.setEnabled(true);
        } finally {
            if (!cancelled()) this.enabling = null;
        }
    }

    setEnabled(on) {
        this.enabling = null;
        this.enabled = on && !this.blocker() && this.mayTransmit();
        if (this.enabled && this.cqPaused) this.acceptedHz = this.txFreqHz;
        this.cqPaused = false;
        if (!this.enabled) { this.restartCqCount(); this.tx.halt(); }
        this.changed();
        if (this.enabled) this.maybeBook();
    }

    get state() { return this.seq?.state ?? STATE.IDLE; }
    get transmitting() { return this.tx.current; }

    /** The message that will be sent next. */
    get next() {
        return this.override ?? this.seq?.next ?? null;
    }

    /** When the next message will be sent: the start of its slot (ms), or null if none will be. */
    get nextTxTime() {
        const now = this.clock.now();
        const tx = this.tx.current;
        if (tx && tx.slotStart > now) return tx.slotStart;
        if (!this.enabled || !this.next) return null;
        let slot = this.clock.slotIndex(now) + 1;
        if (this.clock.isEvenSlot(slot) !== this.seq.txEven) slot++;
        if (this.isListenSlot(slot)) slot += 2;
        return this.clock.slotStart(slot);
    }

    /** Whether the CQ in this slot is left out. A reply to my CQ is still answered in it. */
    isListenSlot(slot) {
        return slot === this.listenSlot && this.state === STATE.CQ && this.listenBetweenCqs && this.receiving();
    }

    /** Whether the next CQ is left out: from the end of the last CQ to the end of the slot without one. */
    get listening() {
        return this.enabled && this.listenSlot != null && this.isListenSlot(this.listenSlot)
            && this.clock.slotIndex() <= this.listenSlot && this.clock.isEvenSlot(this.listenSlot) === this.seq.txEven;
    }

    restartCqCount() {
        this.cqsInARow = 0;
        this.listenSlot = null;
        this.listenedSlot = null;
    }

    /** The station of a QSO that has begun (they have answered me) and is not logged yet, or null. */
    get qsoWith() {
        const { state, seq } = this;
        if (state !== STATE.REPORT_SENT && state !== STATE.ROGER_SENT && state !== STATE.SIGNING_OFF) return null;
        return seq.completed?.dxCall === seq.dxCall ? null : seq.dxCall;
    }

    newSequencer() {
        return new Sequencer({ myCall: this.myCall, myGrid: this.myGrid, now: () => this.clock.now() });
    }

    /** Switches to a new CQ or QSO. A message of the previous one is stopped, even if it is on air. */
    startWith(seq) {
        this.dropQso();
        this.stoppedQso = null;
        this.acceptedHz = null;
        this.seq = seq;
        this.changed();
        this.maybeBook();
    }

    callCq({ even }) {
        if (this.blocker()) return false;
        const seq = this.newSequencer();
        seq.callCq({ even });
        this.startWith(seq);
        return true;
    }

    /** Answer a decode the user picked. If it can't be answered, the current QSO continues. */
    answer(decode) {
        if (this.blocker()) return false;
        const seq = this.newSequencer();
        if (!seq.answer(decode, { slotEven: this.clock.isEvenSlot(decode.slot) })) return false;
        this.startWith(seq);
        return true;
    }

    /** Send one of the standard messages next instead of the sequencer's choice. */
    choose(key) {
        if (!this.seq) return;
        this.override = { key, text: this.seq.messages()[key] };
        this.restartCqCount(); // the chosen message is sent in the next slot
        this.rebookIfChanged();
        this.changed();
        this.maybeBook();
    }

    /** Stop transmitting now, turn transmitting off, and forget the QSO or CQ. */
    stopQso() {
        this.stoppedQso = this.qsoWith;
        this.enabled = false;
        this.enabling = null;
        this.dropQso();
        this.changed();
    }

    dropQso() {
        // Before halting: onTxDone books the next message if there still is one.
        this.seq = null;
        this.override = null;
        this.cqPaused = false;
        this.restartCqCount();
        this.tx.halt();
    }

    /** Whether a decode is one of my own transmissions, heard by this page's receiver. */
    isOwn(decode, slot) {
        // A second receiver can be some tens of Hz off.
        return this.sent.some((t) => t.slot === slot && t.text === decode.text && Math.abs(t.freqHz - decode.freqHz) < 100);
    }

    /** Whether I transmitted in this slot. */
    sentIn(slot) {
        return this.sent.some((t) => t.slot === slot);
    }

    /** Stop transmitting now, and turn transmitting off (like WSJT-X's Halt Tx). */
    halt() {
        // Before halting: while enabled, onTxDone books the message again.
        this.enabled = false;
        this.enabling = null;
        this.cqPaused = false;
        this.restartCqCount();
        this.tx.halt();
        this.changed();
    }

    /** Decodes of one slot, from the receive pipeline. */
    onDecodes(result) {
        if (!this.seq || typeof result.slot !== 'number') return;
        const decodes = result.decodes.map(d => ({ ...d, slot: result.slot }));
        const before = this.state;
        // Ignore my own transmissions heard back.
        if (this.seq.onDecodes(decodes.filter(d => !d.text.split(' ').slice(1, 2).includes(this.myCall)))) {
            this.override = null;
        }
        this.log.push(...this.takeCompleted());
        this.turnOffIfFinished(before);
        this.pauseIfOccupied(result.slot);
        this.rebookIfChanged();
        this.changed();
        this.maybeBook();
    }

    /** After the slot without a CQ is decoded: turns transmitting off if another station was on my frequency. */
    pauseIfOccupied(slot) {
        if (this.state !== STATE.CQ) this.cqPaused = false; // a station answered my CQ
        if (slot !== this.listenedSlot) return;
        this.listenedSlot = null;
        if (!this.enabled || !this.pauseCqIfOccupied || !this.listenBetweenCqs || this.state !== STATE.CQ) return;
        if (this.txFreqHz === this.acceptedHz || !this.occupiedIn(slot)) return;
        this.enabled = false; // rebookIfChanged() cancels a CQ that is booked but not on air yet
        this.cqPaused = true;
        this.restartCqCount();
    }

    /**
     * Turns transmitting off when the QSO has just been completed, or the sequencer has just given
     * up. If the other station then repeats its last message, the sign-off is ready to send again,
     * but the user has to enable transmit.
     */
    turnOffIfFinished(stateBefore) {
        if (this.state === stateBefore || (this.state !== STATE.DONE && this.state !== STATE.IDLE)) return;
        this.enabled = false;
        this.tx.halt(); // a repeat that began before the last decodes arrived
    }

    /** My transmit audio frequency (the lowest tone). A transmission that has started keeps its own. */
    setTxFreq(hz) {
        const changed = hz !== this.txFreqHz, wasPaused = this.cqPaused;
        this.txFreqHz = hz;
        if (changed) {
            this.cqPaused = false;
            this.acceptedHz = null;
            if (wasPaused) this.changed();
        }
        this.rebookIfChanged();
    }

    /** If a booked transmission hasn't started and its message or frequency changed, replace it. */
    rebookIfChanged() {
        const tx = this.tx.current;
        if (!tx || this.clock.now() >= tx.slotStart) return;
        const next = this.next;
        if (!next || next.text !== tx.text || tx.freqHz !== this.txFreqHz || !this.enabled) this.tx.halt();
    }

    takeCompleted() {
        const c = this.seq?.completed;
        if (!c || c.loggedByController) return [];
        c.loggedByController = true;
        // The frequencies of my last transmission in the QSO: the user may have changed them since.
        const last = this.sent.findLast((t) => t.seq === this.seq);
        const detail = { ...c, dialHz: last?.dialHz ?? this.dialHz(), txFreqHz: last?.freqHz ?? this.txFreqHz };
        this.dispatchEvent(new CustomEvent('logged', { detail }));
        return [c];
    }

    /** Books the next message in the next slot of the right parity, if one is due. */
    async maybeBook() {
        if (!this.enabled || !this.seq || this.tx.current) return;
        const next = this.next;
        if (!next) return;
        if (!this.mayTransmit()) { this.halt(); return; }
        const now = this.clock.now();
        const current = this.clock.slotIndex(now);
        let slot;
        if (this.clock.isEvenSlot(current) === this.seq.txEven && this.clock.secondsIntoSlot(now) < LATE_START_SECONDS) {
            slot = current; // late start in the slot that has just begun
        } else {
            slot = current + 1;
            // Book only for the very next slot, so a decision can still change before then.
            if (this.clock.isEvenSlot(slot) !== this.seq.txEven) return;
        }
        if (this.booked === slot || this.isListenSlot(slot)) return;
        try {
            const prepared = this.tx.prepare(next.text);
            this.booked = slot;
            await this.tx.schedule({ ...prepared, key: next.key, seq: this.seq }, { slot, freqHz: this.txFreqHz });
        } catch (err) {
            this.lastError = err.message;
            this.changed();
        }
    }

    onTxDone(tx) {
        this.booked = null;
        if (tx.halted && this.enabled) {
            // Cancelled before it started (the next message changed): book the new one.
            this.changed();
            this.maybeBook();
            return;
        }
        if (!tx.halted && this.seq && tx.seq === this.seq) {
            const before = this.state;
            this.seq.afterTransmit(tx.key);
            this.override = null;
            this.log.push(...this.takeCompleted());
            this.turnOffIfFinished(before);
            if (this.state === STATE.CQ && ++this.cqsInARow >= this.cqsBeforeListening) {
                this.cqsInARow = 0;
                this.listenSlot = this.listenedSlot = tx.slot + 2;
            }
        }
        this.changed();
    }

    /**
     * Call regularly (e.g. every 100 ms). Normally the decodes (at 14.4 s) book the next
     * transmission; this books it near the end of the slot if no decodes arrive (e.g. when
     * receiving is stopped).
     */
    tick() {
        const into = this.clock.secondsIntoSlot();
        if (this.listenSlot != null && this.clock.slotIndex() > this.listenSlot) {
            this.listenSlot = null;
            this.changed();
        }
        if (into > this.clock.mode.decodeAtSeconds + 0.25) this.maybeBook();
    }

    changed() {
        this.dispatchEvent(new CustomEvent('change'));
    }
}
