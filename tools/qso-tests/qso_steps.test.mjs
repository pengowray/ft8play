// The steps of a QSO in the Transmit panel, for each kind of QSO and each state.
import test from 'node:test';
import assert from 'node:assert/strict';
import { Sequencer } from '../../docs/qso/sequencer.js';
import { qsoNews, qsoSteps, stepsSubject } from '../../docs/qso/qso_steps.js';
import { StepsList } from '../../docs/qso/ui/steps_list.js';
import { PackJT77, fmtmsg, genft8Message } from '../../docs/wsjtx/packjt77.js';

const packer = new PackJT77();
function decode(text, snr = 0) {
    const r = genft8Message(packer, fmtmsg(text.padEnd(37)));
    return { text: r.msgsent, bits: r.c77, snr };
}
const AT = Date.UTC(2026, 11, 26, 23, 19, 30);
const ON = { enabled: true, nextTxTime: AT };
const ONAIR = { key: 'tx1', text: 'WA9XYZ K1ABC FN42' };
const LISTENING = { enabled: true, waitingForReply: true };

const newSeq = () => new Sequencer({ myCall: 'K1ABC', myGrid: 'FN42', now: () => 0 });
function answering(text, snr) {
    const seq = newSeq();
    assert.ok(seq.answer(decode(text, snr), { slotEven: false }));
    return seq;
}
function callingCq() {
    const seq = newSeq();
    seq.callCq({ even: true });
    return seq;
}

/** The steps as lines: "x" done, ">" current, "-" later; unknown words in _underscores_. */
function lines(seq, now) {
    return qsoSteps(seq, now).steps.map(({ key, who, words, when }) => [
        { done: 'x', now: '>', later: '-' }[when],
        ...(who === 'log' ? [] : [who === 'me' ? key : 'rx']),
        ...words.map((w) => (w.unknown ? `_${w.text}_` : w.text)),
    ].join(' '));
}
const label = (seq, now) => {
    const step = qsoSteps(seq, now).steps.find((s) => s.when === 'now');
    return step && [step.key, step.label, ...(step.tries ? [step.tries] : [])].join(' | ');
};
const heading = (seq, now) => qsoSteps(seq, now).heading;

test('answering a CQ: the steps before, during and after the QSO', () => {
    const seq = answering('CQ WA9XYZ EN52');
    assert.equal(heading(seq, { preview: true }), 'If you answer WA9XYZ');
    assert.deepEqual(lines(seq, { preview: true }), [
        '- tx1 WA9XYZ K1ABC FN42',
        '- rx K1ABC WA9XYZ _report_',
        '- tx3 WA9XYZ K1ABC R+00',
        '- rx K1ABC WA9XYZ RR73', '- QSO will be logged',
        '- tx5 WA9XYZ K1ABC 73',
    ]);
    seq.afterTransmit('tx1');
    seq.onDecodes([decode('K1ABC WA9XYZ -08')]);
    seq.afterTransmit('tx3');
    assert.equal(heading(seq, LISTENING), 'QSO with WA9XYZ');
    assert.deepEqual(lines(seq, LISTENING), [
        'x tx1 WA9XYZ K1ABC FN42',
        'x rx K1ABC WA9XYZ -08',
        'x tx3 WA9XYZ K1ABC R+00',
        '> rx K1ABC WA9XYZ RR73', '- QSO will be logged',
        '- tx5 WA9XYZ K1ABC 73',
    ]);
    seq.onDecodes([decode('K1ABC WA9XYZ RRR')]);
    assert.deepEqual(lines(seq, ON).slice(3), ['x rx K1ABC WA9XYZ RRR', 'x QSO logged', '> tx5 WA9XYZ K1ABC 73']);
    seq.afterTransmit('tx5');
    assert.equal(heading(seq, {}), 'QSO with WA9XYZ complete');
    assert.ok(lines(seq, {}).every((l) => l.startsWith('x')));
});

test('calling CQ: their call and grid are not known until they answer', () => {
    const seq = callingCq();
    assert.equal(heading(seq, { preview: true }), 'If you call CQ');
    assert.equal(qsoSteps(seq, { preview: true, slotSeconds: 15 }).duration, 'takes at least 75 s', '5 messages');
    assert.deepEqual(lines(seq, { preview: true }), [
        '- tx6 CQ K1ABC FN42',
        '- rx K1ABC _their call_ _their grid_',
        '- tx2 _their call_ K1ABC _report_',
        '- rx K1ABC _their call_ R _report_',
        '- tx4 _their call_ K1ABC RR73', '- QSO will be logged',
    ]);
    seq.afterTransmit('tx6');
    seq.onDecodes([decode('K1ABC W9XYZ EN37', -5)]);
    assert.deepEqual(lines(seq, ON), [
        'x tx6 CQ K1ABC FN42',
        'x rx K1ABC W9XYZ EN37',
        '> tx2 W9XYZ K1ABC -05',
        '- rx K1ABC W9XYZ R _report_',
        '- tx4 W9XYZ K1ABC RR73', '- QSO will be logged',
    ]);
    seq.afterTransmit('tx2');
    seq.onDecodes([decode('K1ABC W9XYZ R-08')]);
    seq.afterTransmit('tx4');
    assert.deepEqual(lines(seq, {}).slice(-2), ['x tx4 W9XYZ K1ABC RR73', 'x QSO logged']);
    seq.onDecodes([decode('K1ABC W9XYZ 73')]); // not waited for, but shown: they received my RR73
    // 7 rows, of which the latest 6 are listed
    assert.deepEqual(lines(seq, {}).map((l) => l.slice(0, 5)), ['x rx ', 'x tx2', 'x rx ', 'x tx4', 'x QSO', 'x rx ']);
    assert.equal(lines(seq, {}).at(-1), 'x rx K1ABC W9XYZ 73');
});

test('other paths: the steps after the message that was received change', () => {
    const noGrid = callingCq();
    noGrid.afterTransmit('tx6');
    noGrid.onDecodes([decode('K1ABC W9XYZ -08', -5)]);
    assert.deepEqual(lines(noGrid, ON), [
        'x tx6 CQ K1ABC FN42', 'x rx K1ABC W9XYZ -08', '> tx3 W9XYZ K1ABC R-05', '- rx K1ABC W9XYZ RR73', '- QSO will be logged', '- tx5 W9XYZ K1ABC 73',
    ]);
    const short = answering('CQ WA9XYZ EN52');
    short.afterTransmit('tx1');
    short.onDecodes([decode('K1ABC WA9XYZ -08')]);
    short.afterTransmit('tx3');
    short.onDecodes([decode('K1ABC WA9XYZ 73')]); // instead of RR73: my 73 isn't needed
    assert.deepEqual(lines(short, {}).slice(2), ['x tx3 WA9XYZ K1ABC R+00', 'x rx K1ABC WA9XYZ 73', 'x QSO logged']);
    const long = callingCq();
    long.afterTransmit('tx6');
    long.onDecodes([decode('K1ABC W9XYZ EN37', -5)]);
    long.afterTransmit('tx2');
    long.onDecodes([decode('K1ABC W9XYZ -08')]); // a report without R: 8 rows, of which the latest 6 are listed
    assert.deepEqual(lines(long, ON).map((l) => l.slice(0, 5)), ['x tx2', 'x rx ', '> tx3', '- rx ', '- QSO', '- tx5']);
});

test('answering a station that is calling me: its message is the first step', () => {
    const steps = (text) => lines(answering(text, -5), { preview: true });
    assert.deepEqual(steps('K1ABC W9XYZ EN37'), ['x rx K1ABC W9XYZ EN37', '- tx2 W9XYZ K1ABC -05', '- rx K1ABC W9XYZ R _report_', '- tx4 W9XYZ K1ABC RR73', '- QSO will be logged']);
    assert.deepEqual(steps('K1ABC W9XYZ -08'), ['x rx K1ABC W9XYZ -08', '- tx3 W9XYZ K1ABC R-05', '- rx K1ABC W9XYZ RR73', '- QSO will be logged', '- tx5 W9XYZ K1ABC 73']);
    assert.deepEqual(steps('K1ABC W9XYZ R-08'), ['x rx K1ABC W9XYZ R-08', '- tx4 W9XYZ K1ABC RR73', '- QSO will be logged']);
});

test('without My call and My grid', () => {
    const seq = new Sequencer({ myCall: '' });
    seq.callCq({ even: true });
    assert.equal(lines(seq, { preview: true })[0], '- tx6 CQ _my call_ _my grid_');
});

test('the current step: sending, listening, trying again, and giving up', () => {
    const seq = answering('CQ WA9XYZ EN52');
    assert.equal(label(seq, { preview: true }), undefined, 'a preview has no current step');
    assert.equal(label(seq, {}), 'tx1 | Press Enable transmit to send');
    assert.equal(label(seq, { canEnable: false }), 'tx1 | Transmit is off');
    assert.equal(heading(seq, {}), 'Call to WA9XYZ');
    assert.equal(label(seq, ON), 'tx1 | Sending at 23:19:30 UTC');
    assert.equal(label(seq, { enabled: true, sending: ONAIR }), 'tx1 | Sending now');
    assert.equal(heading(seq, ON), 'Calling WA9XYZ');
    seq.afterTransmit('tx1');
    assert.equal(label(seq, LISTENING), 'report | Listening for a report');
    assert.equal(label(seq, { ...LISTENING, receiving: false }), 'report | Not receiving: press Start receiving');
    assert.equal(label(seq, ON), 'tx1 | Sending at 23:19:30 UTC | try 2 of 12');
    assert.equal(label(seq, { enabled: true, sending: ONAIR }), 'tx1 | Sending now | try 2 of 12');
    assert.equal(label(seq, {}), 'tx1 | Press Enable transmit to send again', 'after Halt TX');
    for (let i = 2; i <= 11; i++) seq.afterTransmit('tx1');
    assert.equal(label(seq, LISTENING), 'report | Listening for a report | try 11 of 12');
    seq.afterTransmit('tx1');
    assert.equal(label(seq, {}), 'tx1 | No reply after 12 tries. Transmit is off.');
    seq.onDecodes([decode('K1ABC WA9XYZ -08')]); // the reply to the last one
    assert.equal(label(seq, {}), 'tx3 | Press Enable transmit to send');
});

test('the current step while calling CQ: one CQ skipped, and paused', () => {
    const seq = callingCq();
    assert.equal(heading(seq, {}), 'Your CQ');
    assert.equal(heading(seq, ON), 'Calling CQ');
    for (let i = 0; i < 5; i++) seq.afterTransmit('tx6');
    assert.equal(label(seq, LISTENING), 'grid | Listening for a reply | try 5 of 12');
    assert.equal(label(seq, { ...LISTENING, skippingCq: true }), 'grid | Skipping 1 CQ to listen | try 5 of 12');
    assert.equal(label(seq, { cqPaused: true, occupied: true, txFreqHz: 1500 }), 'tx6 | CQ paused: TX frequency is occupied');
    assert.equal(label(seq, { cqPaused: true, occupied: false, txFreqHz: 1500 }), 'tx6 | CQ paused: TX frequency was occupied');
});

test('they call again after I signed off without a report', () => {
    for (const call of ['K1ABC W9XYZ EN37', '<K1ABC> VK3FABC']) {
        const seq = callingCq();
        seq.afterTransmit('tx6');
        seq.onDecodes([decode(call)]);
        seq.choose('tx5');
        seq.onTransmitStart('tx5');
        seq.afterTransmit('tx5', seq.next.text);
        seq.onDecodes([decode(call)]);
        assert.equal(heading(seq, {}), `${seq.dxCall} called you again`);
    }
});

test('they repeat their last message: the QSO goes back to mine, and stays logged', () => {
    const seq = answering('K1ABC W9XYZ R-08');
    seq.afterTransmit('tx4');
    seq.onDecodes([decode('K1ABC W9XYZ R-08')]);
    assert.equal(heading(seq, {}), 'W9XYZ sent R-08 again');
    assert.deepEqual(lines(seq, {}), ['x QSO logged', 'x rx K1ABC W9XYZ R-08', '> tx4 W9XYZ K1ABC RR73']);
    assert.equal(label(seq, {}), 'tx4 | Press Enable transmit to send again');
    seq.choose('tx5');
    assert.equal(label(seq, {}), 'tx5 | Press Enable transmit to send', 'not sent before');
    // Their first RR73, after my RR73, is not a repeat.
    const other = answering('K1ABC W9XYZ R-08');
    other.afterTransmit('tx4');
    other.onDecodes([decode('K1ABC W9XYZ RR73')]);
    assert.equal(heading(other, {}), 'QSO with W9XYZ');
});

test('a message chosen by hand: the steps go on from it', () => {
    const seq = answering('CQ WA9XYZ EN52');
    seq.choose('tx3'); // while tx1 is on air
    assert.deepEqual(lines(seq, { enabled: true, sending: ONAIR }), [
        '> tx1 WA9XYZ K1ABC FN42', '- tx3 WA9XYZ K1ABC R+00', '- rx K1ABC WA9XYZ RR73', '- QSO will be logged', '- tx5 WA9XYZ K1ABC 73',
    ]);
    seq.afterTransmit('tx1');
    assert.equal(label(seq, ON), 'tx3 | Sending at 23:19:30 UTC');
    seq.afterTransmit('tx3');
    assert.equal(label(seq, LISTENING), 'RR73 | Listening for RR73');
    seq.choose('tx5');
    assert.deepEqual(lines(seq, ON).slice(-2), ['> tx5 WA9XYZ K1ABC 73', '- QSO will be logged']);
});

test('the message on air has its own row, with the text that is sent, when the next one has changed', () => {
    const seq = answering('CQ WA9XYZ EN52');
    seq.afterTransmit('tx1');
    const sending = { enabled: true, sending: ONAIR };
    seq.onDecodes([decode('K1ABC WA9XYZ -08')]); // received while tx1 is repeated
    assert.deepEqual(lines(seq, sending), [
        '> tx1 WA9XYZ K1ABC FN42', 'x rx K1ABC WA9XYZ -08', '- tx3 WA9XYZ K1ABC R+00', '- rx K1ABC WA9XYZ RR73', '- QSO will be logged', '- tx5 WA9XYZ K1ABC 73',
    ]);
    assert.equal(label(seq, sending), 'tx1 | Sending now');
    // Any message on air, and any other chosen: one current row, never more than 6 rows.
    for (const start of ['CQ WA9XYZ EN52', 'K1ABC WA9XYZ EN52', 'K1ABC WA9XYZ -08', 'K1ABC WA9XYZ R-08']) {
        for (const [key, text] of Object.entries(seq.messages())) {
            for (const chosen of ['tx1', 'tx2', 'tx3', 'tx4', 'tx5']) {
                const other = answering(start);
                other.afterTransmit(other.nextKey);
                if (!other.next) continue;
                other.choose(chosen);
                const { steps } = qsoSteps(other, { enabled: true, sending: { key, text } });
                const current = steps.filter((s) => s.when === 'now');
                assert.deepEqual([current.length, current[0]?.label, steps.length <= 6], [1, 'Sending now', true], `${start}, ${key} on air, ${chosen} chosen`);
                assert.equal(current[0].words.map((w) => w.text).join(' '), text);
            }
        }
    }
});

test('a message of the last QSO on air does not log the new one', () => {
    const seq = answering('K1ABC W9XYZ R-08');
    seq.afterTransmit('tx4');
    seq.onDecodes([decode('K1ABC W9XYZ EN37')]);
    assert.deepEqual(lines(seq, { enabled: true, sending: { key: 'tx4', text: 'W9XYZ K1ABC RR73', ofLastQso: true } }), [
        'x rx K1ABC W9XYZ EN37', '> tx4 W9XYZ K1ABC RR73', '- tx2 W9XYZ K1ABC +00', '- rx K1ABC W9XYZ R _report_', '- tx4 W9XYZ K1ABC RR73', '- QSO will be logged',
    ]);
});

test('the texts of the steps are the messages of the sequencer', () => {
    const seq = answering('CQ WA9XYZ EN52', -7);
    const cq = callingCq();
    const text = (s) => qsoSteps(s, {}).steps.find((step) => step.when === 'now').words.map((w) => w.text).join(' ');
    assert.equal(text(cq), cq.messages().tx6);
    for (const key of ['tx1', 'tx2', 'tx3', 'tx4', 'tx5']) {
        seq.choose(key);
        assert.equal(text(seq), seq.messages()[key]);
    }
});

/** What a screen reader hears: each text written to the element that announces. */
function listener(seq) {
    const heard = [];
    const element = { set textContent(text) { if (text) heard.push(text); } };
    globalThis.document = { getElementById: () => element };
    const list = new StepsList();
    return { heard, listen: (now) => list.announce(qsoNews(seq, now)) };
}

test('announcements: replies and results, and nothing while a message is repeated', () => {
    const seq = answering('CQ WA9XYZ EN52');
    const { heard, listen } = listener(seq);
    for (let i = 0; i < 5; i++) { listen(ON); seq.afterTransmit('tx1'); listen(ON); }
    seq.onDecodes([decode('K1ABC WA9XYZ -08')]); listen(ON);
    seq.afterTransmit('tx3'); listen(ON);
    seq.onDecodes([decode('K1ABC WA9XYZ -08')]); listen(ON);
    seq.onDecodes([decode('K1ABC WA9XYZ RR73')]); listen(ON);
    seq.afterTransmit('tx5'); listen({});
    assert.deepEqual(heard, ['Received K1ABC WA9XYZ -08.', 'Received K1ABC WA9XYZ RR73. QSO with WA9XYZ logged.']);
    assert.deepEqual(qsoNews(null), []);
});

test('announcements: each received message once, and a repeat after the QSO, which needs a press', () => {
    const seq = callingCq();
    const { heard, listen } = listener(seq);
    const step = (now) => { listen(now); return heard.splice(0); };
    seq.afterTransmit('tx6');
    seq.onDecodes([decode('K1ABC WA9XYZ EN52')]);
    assert.deepEqual(step(ON), ['Received K1ABC WA9XYZ EN52.']);
    seq.afterTransmit('tx2');
    seq.onDecodes([decode('K1ABC WA9XYZ R-08')]);
    assert.deepEqual(step(ON), ['Received K1ABC WA9XYZ R-08.']);
    seq.afterTransmit('tx4');
    assert.deepEqual(step({}), ['QSO with WA9XYZ logged.']);
    for (let i = 0; i < 2; i++) {
        seq.onDecodes([decode('K1ABC WA9XYZ R-08')]);
        assert.deepEqual(step({}), ['WA9XYZ sent R-08 again. Press Enable transmit to send RR73.']);
        seq.onDecodes([decode('K1ABC WA9XYZ R-08')]);
        assert.deepEqual(step({}), [], 'again, and nothing has been sent since');
        assert.deepEqual(step(ON), []);
        seq.afterTransmit('tx4');
        assert.deepEqual(step({}), []);
    }
    seq.onDecodes([decode('K1ABC WA9XYZ 73')]);
    assert.deepEqual(step({}), ['Received K1ABC WA9XYZ 73.']);
});

test('announcements: no reply, each time, and then the same message received again', () => {
    const seq = answering('CQ WA9XYZ EN52');
    const { heard, listen } = listener(seq);
    const step = (now) => { listen(now); return heard.splice(0); };
    const send = () => { for (let i = 0; i < 12; i++) seq.afterTransmit(seq.nextKey); };
    seq.onDecodes([decode('K1ABC WA9XYZ -08')]);
    step(ON);
    for (let i = 0; i < 2; i++) {
        send();
        assert.deepEqual(step({}), ['No reply after 12 tries. Transmit is off.']);
        seq.gaveUp = false; // Enable transmit
        assert.deepEqual(step(ON), []);
    }
    send(); step({});
    seq.onDecodes([decode('K1ABC WA9XYZ -08')]);
    assert.deepEqual(step({}), ['Received K1ABC WA9XYZ -08.']);
});

test('which CQ or QSO the steps show', () => {
    const cqPreview = callingCq(), answerPreview = answering('CQ G4ABC IO91');
    const none = { seq: null, next: null, sending: null, answerPreview: null, cqPreview };
    assert.deepEqual(stepsSubject(none), { seq: cqPreview, preview: true });
    assert.deepEqual(stepsSubject({ ...none, answerPreview }), { seq: answerPreview, preview: true });
    // A CQ or QSO with a message to send is shown, also while Answer is offered for another station.
    const seq = answering('CQ WA9XYZ EN52');
    assert.deepEqual(stepsSubject({ ...none, seq, next: seq.next, answerPreview }), { seq, preview: false });
    seq.afterTransmit('tx1');
    seq.onDecodes([decode('K1ABC WA9XYZ RR73')]);
    seq.afterTransmit('tx5');
    // The QSO that has ended stays until a message is selected.
    assert.deepEqual(stepsSubject({ ...none, seq, next: seq.next }), { seq, preview: false });
    assert.deepEqual(stepsSubject({ ...none, seq, next: seq.next, answerPreview }), { seq: answerPreview, preview: true });
    // WA9XYZ repeats its RR73: Enable transmit would send my 73 to WA9XYZ.
    seq.onDecodes([decode('K1ABC WA9XYZ RR73')]);
    assert.deepEqual(stepsSubject({ ...none, seq, next: seq.next, answerPreview }), { seq, preview: false });
    assert.equal(heading(seq, {}), 'WA9XYZ sent RR73 again');
});
