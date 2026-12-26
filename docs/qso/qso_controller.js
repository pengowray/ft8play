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
// 'logged' (detail: a completed QSO, with the dial and audio frequencies it was made on), 'error'
// (detail: an Error, after which transmitting is off).

import { senderOf } from '../ft8_parts.js';
import { MAX_CALL_LENGTH, isCallsign, isStandardCall } from './callsigns.js';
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
        this.booked = null;       // slot index of a booked transmission
        this.sentSlot = null;     // slot index in which `next` was last sent to its end
        this.stoppedQso = null;   // station of a QSO the user stopped before it was complete
        this.sent = [];           // my latest transmissions: { slot, c77, text, freqHz, seq, dialHz }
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
        this.previous = null;     // the last log entry, while its station may repeat its last message
        // The last QSO that the user stopped after a report was sent: { dxCall, sentReport, dxGrid, startTime }
        this.unfinished = null;
        this.sendable = new Map(); // see isSendable()

        this.tx.addEventListener('done', (e) => this.onTxDone(e.detail));
        this.tx.addEventListener('ptton', (e) => {
            const { slot, c77, sent, freqHz, seq } = e.detail;
            this.sent = [...this.sent.slice(-99), { slot, c77, text: sent, freqHz, seq, dialHz: this.dialHz() }];
        });
        // Not at 'ptton': if the radio can't be keyed, nothing is sent.
        this.tx.addEventListener('audiostart', (e) => {
            const { seq, key } = e.detail;
            if (!this.isOfThisQso(e.detail)) return;
            seq.onTransmitStart(key);
            // Reports are exchanged again with the station of the last QSO: its next R+report isn't a repeat.
            if ((key === 'tx2' || key === 'tx3') && !seq.completed && seq.dxCall === this.previous?.dxCall) this.previous = null;
        });
        for (const type of ['scheduled', 'ptton', 'audiostart', 'pttoff']) this.tx.addEventListener(type, () => this.changed());
    }

    /** Whether a transmission belongs to the QSO or CQ of now, and not to one before it. */
    isOfThisQso(tx) {
        return !!this.seq && tx.seq === this.seq && tx.qsoNumber === this.seq.qsoNumber;
    }

    /** Whether this can be sent unchanged, as a message with callsigns (FT8 message type 1, 2 or 4) and not as free text. */
    isSendable(text) {
        if (!this.sendable.has(text)) {
            let ok = false;
            try { ok = /(001|010|100)$/.test(this.tx.prepare(text).c77); } catch { /* it can't be sent at all */ }
            this.sendable.set(text, ok);
        }
        return this.sendable.get(text);
    }

    /**
     * Whether the messages of a QSO with this station can be sent. Not if both callsigns are nonstandard,
     * such as VK3FABC and GB100RSGB, or if one is and the other ends in /P or /R: see callsigns.js.
     */
    canSend(call) {
        // K1ABC and FN42 stand in for a My call or a My grid that the user still has to enter.
        const seq = new Sequencer({ myCall: this.callBlocker() ? 'K1ABC' : this.myCall, myGrid: this.gridBlocker() ? 'FN42' : this.myGrid });
        seq.beginQso(call);
        const { tx6, ...toThem } = seq.messages();
        return Object.values(toThem).every((text) => this.isSendable(text));
    }

    setStation(myCall, myGrid) {
        const callBefore = this.myCall;
        this.myCall = (myCall || '').trim().toUpperCase();
        this.myGrid = (myGrid || '').trim().toUpperCase();
        if (this.seq && this.seq.myCall !== this.myCall) this.stopQso();
        if (this.myCall !== callBefore) this.previous = this.unfinished = null;
        this.changed();
    }

    /** What must be entered or corrected before transmit can be enabled: see callBlocker() and gridBlocker(). */
    blocker() {
        return this.callBlocker() ?? this.gridBlocker();
    }

    /** 'call' if My call is empty, 'shortCall' if it has to be shorter, 'validCall' if it can't be a callsign, or null. */
    callBlocker() {
        const { myCall } = this;
        if (!myCall) return 'call';
        if (!isCallsign(myCall)) return 'validCall';
        if (myCall.length > MAX_CALL_LENGTH) return 'shortCall';
        return this.isSendable(`CQ ${myCall}${isStandardCall(myCall) ? ' AA00' : ''}`) ? null : 'validCall';
    }

    /** 'grid' if My grid is missing or can't be a grid, or null. It can be empty if My call is nonstandard. */
    gridBlocker() {
        const { myGrid } = this;
        // The messages of a station with a nonstandard callsign have no grid, but the log has it.
        if (!myGrid && this.myCallIsNonstandard) return null;
        return /^[A-R]{2}\d{2}([A-X]{2})?$/.test(myGrid) ? null : 'grid';
    }

    /** Whether My call is valid but nonstandard, such as VK3FABC. My grid is then not sent. */
    get myCallIsNonstandard() {
        return !this.callBlocker() && !isStandardCall(this.myCall);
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
        if (this.enabled && this.seq) this.seq.gaveUp = false; // it goes on for another maxRepeats
        if (!this.enabled) { this.restartCqCount(); this.tx.halt(); }
        this.changed();
        if (this.enabled) this.maybeBook();
    }

    get state() { return this.seq?.state ?? STATE.IDLE; }
    get transmitting() { return this.tx.current; }
    /** Whether transmit is on, or being turned on, or the last message is still on air. */
    get transmitOn() { return !!(this.enabled || this.enabling || this.tx.current); }

    /** The message that will be sent next. */
    get next() {
        return this.seq?.next ?? null;
    }

    /** Whether the reply to my last message can still come: until its slot has been decoded. */
    get waitingForReply() {
        if (!this.enabled || this.tx.current || this.sentSlot == null) return false;
        return this.clock.slotIndex() <= this.sentSlot + 1 || this.listening;
    }

    /** When the next message will be sent: the start of its slot (ms), or null if none will be. */
    get nextTxTime() {
        const now = this.clock.now();
        const tx = this.tx.current;
        if (tx && tx.slotStart > now) return tx.slotStart;
        if (!this.enabled || !this.next) return null;
        let slot = this.clock.slotIndex(now) + 1;
        if (this.clock.isEvenSlot(slot) !== this.seq.txEven) slot++;
        if (this.isReplySlot(slot)) slot += 2;
        if (this.isListenSlot(slot)) slot += 2;
        return this.clock.slotStart(slot);
    }

    /** Whether this is the slot after `next` was sent. It is one of mine only if I have changed slots since. */
    isReplySlot(slot) {
        return this.sentSlot != null && slot === this.sentSlot + 1;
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
        return seq.completed ? null : seq.dxCall;
    }

    newSequencer() {
        return new Sequencer({
            // Without a My call that isn't valid: a preview then has "my call" in place of messages that can't be sent.
            myCall: this.callBlocker() ? '' : this.myCall, myGrid: this.myGrid, now: () => this.clock.now(),
            canSend: (call) => this.canSend(call), previous: this.previous,
            unfinished: (call) => {
                if (this.unfinished?.dxCall !== call) return null;
                const { sentReport, dxGrid, startTime } = this.unfinished;
                return { sentReport, dxGrid, startTime };
            },
        });
    }

    /** Switches to a new CQ or QSO. A message of the previous one is stopped, even if it is on air. */
    startWith(seq) {
        this.dropQso();
        this.sentSlot = null;
        this.stoppedQso = null;
        this.acceptedHz = null;
        this.seq = seq;
        this.changed();
        this.maybeBook();
    }

    /** A sequencer that is about to call CQ. Also for showing the steps before the user starts. */
    newCq({ even }) {
        const seq = this.newSequencer();
        seq.callCq({ even });
        return seq;
    }

    /** A sequencer that is about to answer a decode, or null if it can't be answered. Also for the steps. */
    newAnswer(decode) {
        const seq = this.newSequencer();
        return seq.answer(decode, { slotEven: this.clock.isEvenSlot(decode.slot) }) ? seq : null;
    }

    callCq({ even }) {
        if (this.blocker()) return false;
        this.startWith(this.newCq({ even }));
        return true;
    }

    /** Answer a decode the user picked. If it can't be answered, the current QSO continues. */
    answer(decode) {
        if (this.blocker()) return false;
        const seq = this.newAnswer(decode);
        if (!seq) return false;
        this.startWith(seq);
        return true;
    }

    /** The user chose the message to send next, 'tx1' to 'tx5'. */
    choose(key) {
        if (!this.seq) return;
        this.seq.choose(key);
        this.sentSlot = null; // send it in the next slot, without waiting for a reply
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
        const { seq } = this;
        if (seq?.dxCall && !seq.completed && (seq.sentKeys.has('tx2') || seq.sentKeys.has('tx3'))) {
            const { dxCall, sentReport, dxGrid, startTime } = seq;
            this.unfinished = { dxCall, sentReport, dxGrid, startTime };
        }
        // Before halting: onTxDone books the next message if there still is one.
        this.seq = null;
        this.cqPaused = false;
        this.restartCqCount();
        this.tx.halt();
    }

    /** My transmission that this decode is, if this page's receiver has heard it. */
    ownTransmission(decode, slot) {
        // A second receiver can be some tens of Hz off.
        return this.sent.find((t) => t.slot === slot && t.c77 === decode.bits && Math.abs(t.freqHz - decode.freqHz) < 100);
    }

    /** Whether a decode is one of my own transmissions. */
    isOwn(decode, slot) {
        return !!this.ownTransmission(decode, slot);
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
        const decodes = result.decodes.map(d => ({ ...d, slot: result.slot, slotEven: this.clock.isEvenSlot(result.slot) }));
        const before = this.state;
        // Ignore my own transmissions heard back.
        if (this.seq.onDecodes(decodes.filter((d) => senderOf(d) !== this.myCall))) {
            this.sentSlot = null; // the reply has come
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
        this.enabled = false;
        this.tx.halt(); // a CQ that began before these decodes arrived
        this.cqPaused = true;
        this.restartCqCount();
    }

    /**
     * Turns transmitting off when the QSO has just been completed, or the sequencer has just given
     * up. If the other station then repeats its last message, the sign-off is ready to send again,
     * but the user has to enable transmit.
     */
    turnOffIfFinished(stateBefore) {
        if (!this.seq.gaveUp && (this.state === stateBefore || this.state !== STATE.DONE)) return;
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

    /** Transmit in even or odd slots. A transmission that has started is finished. */
    setTxEven(even) {
        if (!this.seq) return;
        if (even !== this.seq.txEven) this.restartCqCount(); // the slot without a CQ would be one of the others
        this.seq.txEven = even;
        this.rebookIfChanged();
        this.changed();
        this.maybeBook();
    }

    /** If a booked transmission hasn't started and its message, frequency or slot changed, replace it. */
    rebookIfChanged() {
        const tx = this.tx.current;
        if (!tx || this.clock.now() >= tx.slotStart) return;
        const next = this.next;
        if (!next || next.text !== tx.text || tx.freqHz !== this.txFreqHz || !this.enabled
            || this.clock.isEvenSlot(tx.slot) !== this.seq.txEven) this.tx.halt();
    }

    takeCompleted() {
        const c = this.seq?.completed;
        if (!c || c.loggedByController) return [];
        c.loggedByController = true;
        this.previous = c;
        if (this.unfinished?.dxCall === c.dxCall) this.unfinished = null;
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
        if (this.booked === slot || this.isReplySlot(slot) || this.isListenSlot(slot)) return;
        let prepared;
        try {
            prepared = this.tx.prepare(next.text);
        } catch (err) { // blocker() and canSend() should have prevented this
            this.halt();
            this.dispatchEvent(new CustomEvent('error', { detail: err }));
            return;
        }
        this.booked = slot;
        try {
            await this.tx.schedule({ ...prepared, key: next.key, seq: this.seq, qsoNumber: this.seq.qsoNumber }, { slot, freqHz: this.txFreqHz });
        } catch {
            this.changed(); // the transmitter has already reported that the audio output failed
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
        if (!tx.halted && this.isOfThisQso(tx)) {
            const before = this.state;
            this.seq.afterTransmit(tx.key, tx.sent);
            this.sentSlot = tx.key === this.seq.nextKey ? tx.slot : null; // not if another message has been chosen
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
