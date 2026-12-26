// QSO sequencer: decides what to send next, following WSJT-X's auto-sequencing for a
// standard FT8 QSO. No DOM; the page (or a simulated station) drives it.
//
// The six standard messages (WSJT-X Tx1 to Tx6), for my call M, my grid G, DX call D and the
// report R (D's signal-to-noise ratio as I measured it):
//   tx1  D M G       answer a CQ with my grid
//   tx2  D M R       send a report
//   tx3  D M R+R     acknowledge their report, send mine
//   tx4  D M RR73    acknowledge, and sign off
//   tx5  D M 73      sign off
//   tx6  CQ M G      call CQ
// With a nonstandard callsign, one of the two is in < >, and M may have no grid: see callsigns.js.
//
// Calling CQ:     tx6 ... they call me (grid) -> tx2 -> they send R+report -> tx4 -> done
//                 (they may skip their grid and send a report straight away -> tx3)
// Answering a CQ: tx1 -> they send a report -> tx3 -> they send RR73/RRR -> tx5 -> done
//                                            they send 73 -> done (no reply needed)
// A QSO is logged when it is complete: after sending RR73 (tx4), or on hearing their RR73, RRR
// or 73 after my R+report has been on air. My 73 (tx5) is still sent after an RR73 or RRR.

import { parseMessageParts, senderOf } from '../ft8_parts.js';
import { callsInMessage, sendsGrid } from './callsigns.js';

export const STATE = {
    IDLE: 'idle',             // not transmitting
    CQ: 'cq',                 // calling CQ, waiting for a reply
    CALLING: 'calling',       // answering D's CQ (tx1), waiting for a report
    REPORT_SENT: 'report',    // sent tx2, waiting for R+report
    ROGER_SENT: 'roger',      // sent tx3, waiting for RR73/RRR/73
    SIGNING_OFF: 'signoff',   // about to send tx4 (QSO complete once sent) or tx5
    DONE: 'done',             // QSO complete; nothing more to send
};

/** Report text as WSJT-X writes it: sign and two digits, -50 to +49. */
export function formatReport(snr) {
    const r = Math.max(-50, Math.min(49, Math.round(snr)));
    return `${r < 0 ? '-' : '+'}${String(Math.abs(r)).padStart(2, '0')}`;
}

const stripHash = (call) => (call || '').replace(/[<>]/g, '');

/** Whether a decoded message can be answered: the sender's callsign must be known. */
export const canAnswer = (decode) => senderOf(decode) != null;

// What the other station's messages to me are called here, by their last part (see ft8_parts.js).
const RECEIVED_AS = { grid: 'grid', none: 'grid', report: 'report', 'R-report': 'R-report', RRR: 'RR73', RR73: 'RR73', 73: '73' };

export class Sequencer {
    /**
     * @param {{myCall: string, myGrid?: string, maxRepeats?: number, now?: () => number,
     *   canSend?: (call: string) => boolean, previous?: object, unfinished?: (call: string) => object|null}} options
     *   maxRepeats: transmissions without an answer before giving up (WSJT-X's default
     *   watchdog is 6 minutes, 12 FT8 transmissions)
     *   now: the time in ms, for the log (the page passes its corrected clock)
     *   canSend: whether messages to a station with this callsign can be sent
     *   previous: log entry of the QSO before this one, if its station may still repeat its last message
     *   unfinished: { sentReport, dxGrid, startTime } of a QSO with this station that the user stopped
     *   after I had sent a report, or null
     */
    constructor({ myCall, myGrid = '', maxRepeats = 12, now = () => Date.now(), canSend = () => true, previous = null, unfinished = () => null }) {
        Object.assign(this, { now, canSend, previous, unfinished });
        this.myCall = myCall.toUpperCase();
        this.myGrid = (myGrid || '').toUpperCase().slice(0, 4);
        this.maxRepeats = maxRepeats;
        this.reset();
    }

    reset() {
        this.gaveUp = false;
        this.state = STATE.IDLE;
        this.nextKey = null;        // 'tx1'..'tx6'
        this.txEven = null;         // transmit in even (true) or odd (false) slots
        this.repeats = 0;           // transmissions since the last reply
        this.beginQso(null);
    }

    /** Forgets the last QSO, and begins one with this station. */
    beginQso(dxCall, snr = null) {
        this.dxCall = dxCall;
        this.dxGrid = null;
        this.startTime = this.now(); // ms
        this.sentReport = dxCall && formatReport(snr ?? -10); // report I send, e.g. '-11'
        this.rcvdReport = null;     // report they sent me
        this.lastReceived = null;   // their last message: see RECEIVED_AS
        this.chosen = null;         // a message that the user chose and that hasn't been sent yet
        this.sentKeys = new Set();  // the messages that have been on air, at least in part
        this.exchange = [];         // the QSO so far, for qso_steps.js: see note()
        this.completed = null;      // the log entry, once the QSO is logged
        this.signedOff = false;     // the QSO has reached DONE (it can return to SIGNING_OFF)
        // A message that is still on air when the next QSO begins belongs to the one before: see QsoController.
        this.qsoNumber = (this.qsoNumber ?? 0) + 1;
    }

    /**
     * Begins a QSO with a station that sent me a message. If that is R+report, it answers the report that
     * I sent in a QSO that the user stopped: this QSO goes on from there.
     */
    beginReply(from, key, snr) {
        this.beginQso(from, snr);
        if (key === 'R-report') Object.assign(this, this.unfinished(from));
    }

    /** Whether my R+report, RR73 or 73 has been on air: their RR73 or 73 then completes the QSO. */
    get acknowledged() {
        return ['tx3', 'tx4', 'tx5'].some((key) => this.sentKeys.has(key));
    }

    /** Whether the QSO is logged and they or I have signed off. If they then call me, it is a new QSO. */
    get over() {
        return this.signedOff || (!!this.completed && this.lastReceived === 'RR73');
    }

    /**
     * Whether this is the last message of the previous QSO again: they didn't hear my RR73 or 73. It is
     * answered again, and the QSO is logged already.
     */
    isRepeatOfPrevious(from, key) {
        return this.previous?.dxCall === from && (key === 'R-report' || key === 'RR73');
    }

    /** Goes back to the previous QSO, to answer this message from them again. */
    resumePrevious(key) {
        const { previous } = this;
        this.beginQso(previous.dxCall);
        Object.assign(this, { dxGrid: previous.dxGrid, sentReport: previous.sentReport, completed: previous, signedOff: true });
        this.sentKeys.add(key === 'RR73' ? 'tx5' : 'tx4');
        this.exchange = [{ who: 'them', key }, { who: 'log', key: 'logged' }];
    }

    /** The standard messages for the current DX station. */
    messages() {
        const D = this.dxCall ?? '', M = this.myCall, R = this.sentReport ?? '-10';
        const G = sendsGrid(M) ? this.myGrid : '';
        const text = (end, hasGridOrReport) => [...callsInMessage(D, M, hasGridOrReport), end].join(' ').trim();
        return {
            tx1: text(G, !!G),
            tx2: text(R, true),
            tx3: text(`R${R}`, true),
            tx4: text('RR73', false),
            tx5: text('73', false),
            tx6: `CQ ${M} ${G}`.trim(),
        };
    }

    /** What to send next: { key, text } or null. */
    get next() {
        if (!this.nextKey || this.state === STATE.IDLE || this.state === STATE.DONE) return null;
        return { key: this.nextKey, text: this.messages()[this.nextKey] };
    }

    /** Start calling CQ in even or odd slots. */
    callCq({ even }) {
        this.reset();
        this.state = STATE.CQ;
        this.nextKey = 'tx6';
        this.txEven = even;
    }

    /**
     * Answer a decoded message (the user chose it). Works for a CQ, or for a station that
     * is already calling me.
     * @param {{text: string, bits: string, snr: number|null}} decode
     * @param {{slotEven: boolean}} where decode.slot parity: I transmit in the other parity
     * @returns {boolean} false if the message can't be answered (e.g. not a standard message)
     */
    answer(decode, { slotEven }) {
        if (!canAnswer(decode)) return false;
        const p = parseMessageParts(decode.bits, decode.text);
        const from = senderOf(decode);
        if (!this.canSend(from)) return false;
        const key = this.isToMe(p) ? RECEIVED_AS[p.tail] : null;
        this.reset();
        if (this.isRepeatOfPrevious(from, key)) this.resumePrevious(key);
        else this.beginReply(from, key, decode.snr);
        this.txEven = !slotEven;
        if (p.grid && (p.tail === 'grid' || p.kind === 'cq')) this.dxGrid = p.grid;
        if (key) {
            this.onDirected(p, decode);
            if (this.state === STATE.IDLE) { this.state = STATE.CALLING; this.nextKey = 'tx1'; }
        } else {
            this.state = STATE.CALLING;
            this.nextKey = 'tx1';
        }
        return true;
    }

    /**
     * The user chose the message to send next, 'tx1' to 'tx5'. It is repeated until a reply comes, like
     * the messages the sequencer chooses. This changes only what is sent: the QSO is still in the same
     * state, so their RR73 logs it whatever I send.
     */
    choose(key) {
        this.nextKey = this.chosen = key;
        this.repeats = 0;
        this.gaveUp = false;
    }

    /**
     * Adds a message to the exchange. Each message is in it once: when one is repeated, the QSO has
     * gone back to it, so the messages after it are removed. If the QSO is logged by then, that stays.
     * @param {'me'|'them'|'log'} who 'log' (key 'logged'): the QSO was logged at this point
     * @param {string} key 'tx1' to 'tx6', or for theirs 'grid', 'report', 'R-report', 'RR73' or '73'
     */
    note(who, key, text = '') {
        const at = this.exchange.findIndex((m) => m.key === key);
        if (at >= 0) this.exchange = [...this.exchange.slice(0, at), ...this.exchange.slice(at).filter((m) => m.who === 'log')];
        this.exchange.push({ who, key, text, again: at >= 0 });
    }

    isToMe(p) {
        return p.to && stripHash(p.to.text) === this.myCall;
    }

    /** Whether a decode is a message to me from the station of this QSO. */
    isFromDx(decode) {
        const p = parseMessageParts(decode.bits, decode.text);
        return !!p && !!this.dxCall && this.isToMe(p) && senderOf(decode) === this.dxCall;
    }

    /**
     * New decodes from one slot. Returns true if the next message changed.
     * @param {Array<{text: string, bits: string, snr: number|null, slotEven?: boolean}>} decodes
     */
    onDecodes(decodes) {
        if (this.state === STATE.IDLE) return false;
        const before = `${this.state}/${this.nextKey}/${this.dxCall}`;
        for (const d of decodes) {
            const p = parseMessageParts(d.bits, d.text);
            if (!p || !this.isToMe(p)) continue;
            const key = RECEIVED_AS[p.tail], from = senderOf(d);
            if (!key || !from) continue;
            if (this.state === STATE.CQ) {
                // The first station to answer my CQ. An RR73 or 73 is not an answer: the QSO is complete for
                // them. But if the previous station repeats its R+report, it hasn't received my RR73.
                if (key === 'RR73' || key === '73' || !this.canSend(from)) continue;
                const { exchange } = this;
                if (this.isRepeatOfPrevious(from, key)) {
                    this.resumePrevious(key);
                } else {
                    this.beginReply(from, key, d.snr);
                    this.exchange = exchange; // my CQ
                }
            } else if (from !== this.dxCall) {
                continue;
            } else if (this.over && (key === 'grid' || key === 'report') && key !== this.lastReceived) {
                const { dxGrid } = this;
                this.beginQso(from, d.snr);
                this.dxGrid = dxGrid;
            }
            // I send in the slots in which they don't, also if one of us has changed slots.
            if (d.slotEven != null) this.txEven = !d.slotEven;
            this.onDirected(p, d);
        }
        return `${this.state}/${this.nextKey}/${this.dxCall}` !== before;
    }

    /** A message from the DX station to me. */
    onDirected(p, d) {
        const key = RECEIVED_AS[p.tail];
        if (!key) return;
        const repeated = key === this.lastReceived;
        this.lastReceived = key;
        if (p.grid && p.tail === 'grid') this.dxGrid = p.grid;
        if (p.report) this.rcvdReport = p.report; // it can differ from the one they sent before
        const { state, acknowledged, sentKeys } = this;
        if (repeated && this.chosen) { // the user has decided how to go on after this message
            this.exchange = this.exchange.map((m) => (m.key === key ? { ...m, text: d.text } : m));
            // They can have sent it before my R+report as well, when it didn't complete the QSO.
            if (acknowledged && (key === 'RR73' || key === '73')) this.record();
            return;
        }
        const next = (nextState, nextKey) => {
            this.note('them', key, d.text);
            this.state = nextState;
            this.nextKey = nextKey;
            this.chosen = null;
            this.repeats = 0;
            this.gaveUp = false;
        };
        switch (key) {
            case 'grid':
                // They called me (with or without a grid): send a report.
                next(STATE.REPORT_SENT, 'tx2');
                break;
            case 'report':
                next(STATE.ROGER_SENT, 'tx3');
                break;
            case 'R-report':
                // Also when already done: they didn't hear my RR73, so send it again.
                next(STATE.SIGNING_OFF, 'tx4');
                break;
            case 'RR73':
                // Also when already done: they didn't hear my 73, so send it again.
                if (!acknowledged && state !== STATE.DONE && !(state === STATE.CALLING && sentKeys.size)) break;
                next(STATE.SIGNING_OFF, 'tx5');
                if (acknowledged) this.record();
                break;
            case '73':
                // They signed off. The QSO is complete if I had sent my R+report or RR73, or had sent my
                // report and received their R+report. Not if another program with my callsign made the QSO.
                if (!acknowledged && state !== STATE.DONE && !(sentKeys.size && this.exchange.some((m) => m.key === 'R-report'))) break;
                this.note('them', key, d.text);
                this.complete();
                break;
        }
    }

    /** Call when the audio of a transmission begins. Even if it is stopped, they may have received the message. */
    onTransmitStart(key) {
        this.sentKeys.add(key);
    }

    /**
     * Call after each transmission, with the message and its text as it was sent. After maxRepeats
     * without a reply, gaveUp is true: the caller stops transmitting. The message stays the next one,
     * and a reply still counts.
     */
    afterTransmit(key, text = this.messages()[key]) {
        // If the reply came, or the user chose another message, while this one was on air again, it is
        // in the exchange already.
        if (key === this.nextKey || !this.exchange.some((m) => m.key === key)) this.note('me', key, text);
        this.sentKeys.add(key);
        if (key === this.chosen) this.chosen = null;
        if (key === 'tx4' || key === 'tx5') {
            // If a reply came or the user chose another message in the meantime, that one is still to be sent.
            if (key === this.nextKey) this.complete(); else this.record();
            return;
        }
        if (key !== this.nextKey) return;
        this.repeats++;
        this.gaveUp = this.repeats >= this.maxRepeats;
        if (this.gaveUp) this.repeats = 0;
    }

    complete() {
        if (this.state === STATE.DONE) return;
        this.state = STATE.DONE;
        this.nextKey = this.chosen = null;
        this.signedOff = true;
        this.record();
    }

    /** Makes the log entry, once per QSO. */
    record() {
        if (this.completed) return;
        this.note('log', 'logged');
        this.completed = {
            dxCall: this.dxCall,
            dxGrid: this.dxGrid,
            sentReport: this.sentReport,
            rcvdReport: this.rcvdReport,
            startTime: this.startTime,
            endTime: this.now(),
        };
    }
}
