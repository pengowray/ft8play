// The steps of a QSO, for the Transmit panel: the messages sent and received, the current step and
// the messages expected after it. No DOM. The texts here are the ones that the user sees.

import { STATE } from './sequencer.js';
import { utcTime } from './band_activity.js';
import { callsInMessage, sendsGrid } from './callsigns.js';

// The list has room for 6 rows (see qso.css): an expected QSO has 5 messages or fewer, and the row
// that says when the QSO is logged. If a QSO takes more, the oldest rows are left out, and then the
// last ones if the current row would be left out too.
const MAX_STEPS = 6;

// What normally follows each of my messages.
const EXPECTED_AFTER = {
    tx6: ['grid', 'tx2', 'R-report', 'tx4'],
    tx1: ['report', 'tx3', 'RR73', 'tx5'],
    tx2: ['R-report', 'tx4'],
    tx3: ['RR73', 'tx5'],
    tx4: [],
    tx5: [],
};

const LISTENING_FOR = { grid: 'a reply', report: 'a report', 'R-report': 'R and a report', RR73: 'RR73' };

const isMine = (key) => key.startsWith('tx');
const unknown = (text) => ({ text, unknown: true });
const R_REPORT = ['R', unknown('report')]; // such as R-12

/** The words of a message that has not been sent or received yet. */
function expectedWords(key, seq) {
    const me = { call: seq.myCall, name: 'my call' }, dx = { call: seq.dxCall ?? '', name: 'their call' };
    const calls = (to, from, hasGridOrReport) => callsInMessage(to.call, from.call, hasGridOrReport).map((text, i) => {
        const { call, name } = [to, from][i];
        return call ? text : unknown(text ? `<${name}>` : name);
    });
    const myGrid = sendsGrid(me.call) ? [seq.myGrid || unknown('my grid')] : [];
    const theirGrid = sendsGrid(dx.call) ? [unknown('their grid')] : [];
    const report = seq.sentReport;
    return {
        tx6: ['CQ', me.call || unknown(me.name), ...myGrid],
        grid: [...calls(me, dx, theirGrid.length > 0), ...theirGrid],
        tx1: [...calls(dx, me, myGrid.length > 0), ...myGrid],
        report: [...calls(me, dx, true), unknown('report')],
        tx2: [...calls(dx, me, true), report ?? unknown('report')],
        'R-report': [...calls(me, dx, true), ...R_REPORT],
        tx3: [...calls(dx, me, true), ...(report ? [`R${report}`] : R_REPORT)],
        RR73: [...calls(me, dx, false), 'RR73'],
        tx4: [...calls(dx, me, false), 'RR73'],
        tx5: [...calls(dx, me, false), '73'],
    }[key].map((w) => (typeof w === 'string' ? { text: w } : w));
}

/** Whether the QSO is logged after this message, if it isn't yet (see Sequencer.record()). RR73 here is always the reply to my R+report. */
const completesQso = ({ key, ofLastQso }) => !ofLastQso && (key === 'tx4' || key === 'tx5' || key === 'RR73');

/**
 * Which CQ or QSO the steps show: the one that Enable transmit would send a message of; or else
 * what the Answer button would start; or else the QSO that has just ended; or else what Call CQ
 * would start.
 * @param {{seq: object|null, next: object|null, sending: object|null, answerPreview: object|null, cqPreview: object}} from
 *   answerPreview: QsoController.newAnswer(decode) while a newly selected message can be answered, or null
 * @returns {{seq: object, preview: boolean}}
 */
export function stepsSubject({ seq, next, sending, answerPreview, cqPreview }) {
    if (seq && (next || sending)) return { seq, preview: false };
    if (answerPreview) return { seq: answerPreview, preview: true };
    if (seq) return { seq, preview: false };
    return { seq: cqPreview, preview: true };
}

/**
 * @param {import('./sequencer.js').Sequencer} seq the QSO, or one that has not been started (preview)
 * @param {{preview?: boolean, enabled?: boolean, canEnable?: boolean, sending?: {key: string, text: string, ofLastQso?: boolean}|null, waitingForReply?: boolean,
 *          nextTxTime?: number|null, receiving?: boolean, skippingCq?: boolean, cqPaused?: boolean,
 *          occupied?: boolean, slotSeconds?: number}} now
 *   preview: Answer or Call CQ has not been pressed yet
 *   canEnable: Enable transmit can be pressed
 *   sending: the message on air now, or null. It can be another one than the next: a reply has come, or
 *     the user has chosen another message, since it began. ofLastQso: it belongs to the QSO before this one.
 *   waitingForReply, nextTxTime, cqPaused: see QsoController; skippingCq: its `listening`
 *   occupied: another station is on my TX frequency
 * @returns {{heading: string, duration: string, steps: Array<{key: string, who: 'me'|'them'|'log', words: Array<{text: string, unknown?: true}>,
 *            when: 'done'|'now'|'later', label?: string, tries?: string}>}}
 *   key: 'tx1' to 'tx6' for my messages; 'grid', 'report', 'R-report', 'RR73' or '73' for theirs; 'logged'
 *   duration: of a preview, or empty
 *   label, tries: only on the current step
 */
export function qsoSteps(seq, now = {}) {
    const { nextKey, exchange } = seq;
    const { preview = false, enabled = false, sending = null, waitingForReply = false, slotSeconds = 15 } = now;
    const done = ({ key, who, text }) => ({ key, who, words: [{ text: who === 'log' ? 'QSO logged' : text }], when: 'done' });
    const later = (key) => ({ key, who: isMine(key) ? 'me' : 'them', words: expectedWords(key, seq), when: 'later' });
    const indexOf = (key) => exchange.findIndex((m) => m.key === key);

    const expected = nextKey ? [nextKey, ...EXPECTED_AFTER[nextKey]].map(later) : [];
    let steps, current;
    if (sending && (sending.key !== nextKey || sending.ofLastQso)) {
        // The next message has changed since this one began.
        current = { key: sending.key, who: 'me', words: [{ text: sending.text }], when: 'later', ofLastQso: sending.ofLastQso };
        const at = indexOf(sending.key);
        const before = at < 0 ? exchange : exchange.slice(0, at), after = at < 0 ? [] : exchange.slice(at + 1);
        steps = [...before.map(done), current, ...after.map(done), ...expected];
    } else if (waitingForReply && !sending && expected.length > 1) {
        steps = [...exchange.map(done), ...expected.slice(1)]; // the next message has been sent
        current = expected[1];
    } else {
        // If it is sent again, it takes the place of the one sent before.
        const at = indexOf(nextKey);
        const past = at < 0 ? exchange : exchange.filter((m, i) => i < at || m.who === 'log');
        steps = [...past.map(done), ...expected];
        current = expected[0];
    }
    if (current && !preview) Object.assign(current, { when: 'now' }, currentLabel(current, seq, now));

    if (!seq.completed) {
        const last = steps.findIndex((s) => s.when !== 'done' && completesQso(s));
        if (last >= 0) steps.splice(last + 1, 0, { key: 'logged', who: 'log', words: [{ text: 'QSO will be logged' }], when: 'later' });
    }
    const first = Math.max(0, Math.min(steps.length - MAX_STEPS, preview || !current ? Infinity : steps.indexOf(current)));
    return {
        heading: heading(seq, { preview, enabled }),
        // One message in each slot, if none has to be repeated.
        duration: preview ? `takes at least ${expected.length * slotSeconds} s` : '',
        steps: steps.slice(first, first + MAX_STEPS),
    };
}

const noReply = (seq) => `No reply after ${seq.maxRepeats} tries. Transmit is off.`;
/** The last message received in the QSO, or undefined. */
const lastReceived = (seq) => seq.exchange.findLast((m) => m.who === 'them');

/** What is happening at the current step, and how many times the message has been tried. */
function currentLabel({ who, key }, seq, { enabled, canEnable = true, sending, nextTxTime, receiving = true, skippingCq, cqPaused, occupied }) {
    const tries = (n) => (n > 1 ? { tries: `try ${n} of ${seq.maxRepeats}` } : {});
    if (who === 'them') {
        if (!receiving) return { label: 'Not receiving: press Start receiving' };
        return { label: skippingCq ? 'Skipping 1 CQ to listen' : `Listening for ${LISTENING_FOR[key]}`, ...tries(seq.repeats) };
    }
    const next = key === seq.nextKey ? tries(seq.repeats + 1) : {};
    if (sending) return { label: 'Sending now', ...next };
    if (enabled) return { label: nextTxTime == null ? 'Next to send' : `Sending at ${utcTime(nextTxTime)} UTC`, ...next };
    if (cqPaused) return { label: `CQ paused: TX frequency ${occupied ? 'is' : 'was'} occupied` };
    if (seq.gaveUp) return { label: noReply(seq) };
    if (!canEnable) return { label: 'Transmit is off' };
    return { label: `Press Enable transmit to send${seq.sentKeys.has(key) ? ' again' : ''}` };
}

function heading(seq, { preview, enabled }) {
    const { state, dxCall } = seq;
    if (state === STATE.CQ) return preview ? 'If you call CQ' : enabled ? 'Calling CQ' : 'Your CQ';
    if (preview) return `If you answer ${dxCall}`;
    if (state === STATE.CALLING) return `${enabled ? 'Calling' : 'Call to'} ${dxCall}`;
    if (state === STATE.DONE) return `QSO with ${dxCall} complete`;
    return sentAgain(seq) ?? `QSO with ${dxCall}`;
}

/** If the station has repeated its call, R+report or RR73 after the QSO was complete: what it did. Otherwise null. */
function sentAgain(seq) {
    const received = lastReceived(seq);
    if (!seq.signedOff || !received?.again || received.key === '73') return null;
    if (received.key === 'grid') return `${seq.dxCall} called you again`;
    return `${seq.dxCall} sent ${received.text.split(' ').at(-1)} again`;
}

/**
 * What a screen reader announces: replies and results. The texts stay the same while a message is
 * repeated, so that nothing is announced every 15 s.
 * @returns {Array<{text: string, about?: object}>} sentences. One with the same text and the same
 *   `about` (a received message, or a log entry) as before is not news: see StepsList.announce().
 */
export function qsoNews(seq, { enabled = false, canEnable = true, cqPaused = false, occupied = false } = {}) {
    if (!seq) return [];
    if (cqPaused) return [{ text: `CQ paused: TX frequency ${occupied ? 'is' : 'was'} occupied. Transmit is off.` }];
    if (seq.gaveUp && !enabled) return [{ text: noReply(seq) }];
    const received = lastReceived(seq), again = sentAgain(seq);
    const news = [];
    if (received) news.push({ text: again ? `${again}.` : `Received ${received.text}.`, about: received });
    if (again && seq.next && !enabled && canEnable) {
        news.push({ text: `Press Enable transmit to send ${seq.next.text.split(' ').at(-1)}.`, about: received });
    }
    if (seq.completed) news.push({ text: `QSO with ${seq.dxCall} logged.`, about: seq.completed });
    return news;
}
