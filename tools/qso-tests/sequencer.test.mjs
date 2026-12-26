// node --test "tools/qso-tests/*.test.mjs"
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Sequencer, STATE, formatReport } from '../../docs/qso/sequencer.js';
import { PackJT77, fmtmsg, genft8Message } from '../../docs/wsjtx/packjt77.js';

// A decode as the receive pipeline gives it: text unpacked by the WSJT-X port, plus bits.
const packer = new PackJT77();
function decode(text, snr = -10) {
    const r = genft8Message(packer, fmtmsg(text.padEnd(37)));
    return { text: r.msgsent, bits: r.c77, snr };
}

test('formatReport', () => {
    assert.equal(formatReport(-7.4), '-07');
    assert.equal(formatReport(3), '+03');
    assert.equal(formatReport(-80), '-50');
    assert.equal(formatReport(60), '+49');
});

/** Runs two stations against each other; returns the transcript. */
function runQso(a, b, firstSender, { lose = () => false, maxSlots = 20 } = {}) {
    const transcript = [];
    let sender = firstSender;
    for (let slot = 0; slot < maxSlots; slot++) {
        const receiver = sender === a ? b : a;
        const next = sender.next;
        if (next) {
            transcript.push(`${sender.myCall}: ${next.text}`);
            sender.afterTransmit(next.key);
            if (!lose(slot, next.text)) receiver.onDecodes([decode(next.text, -12)]);
        }
        if (!a.next && !b.next) break;
        sender = receiver;
    }
    return transcript;
}

test('CQ, answer, reports, RR73, 73: both log the QSO', () => {
    const a = new Sequencer({ myCall: 'K1ABC', myGrid: 'FN42' });
    const b = new Sequencer({ myCall: 'W9XYZ', myGrid: 'EN37' });
    a.callCq({ even: true });
    // B hears the CQ and the user answers it.
    assert.ok(b.answer(decode('CQ K1ABC FN42', -15), { slotEven: true }));
    assert.equal(b.next.text, 'K1ABC W9XYZ EN37');
    const t = runQso(a, b, b);
    assert.deepEqual(t, [
        'W9XYZ: K1ABC W9XYZ EN37',
        'K1ABC: W9XYZ K1ABC -12',
        'W9XYZ: K1ABC W9XYZ R-15',
        'K1ABC: W9XYZ K1ABC RR73',
        'W9XYZ: K1ABC W9XYZ 73',
    ]);
    assert.equal(a.state, STATE.DONE);
    assert.equal(b.state, STATE.DONE);
    assert.deepEqual([a.completed.dxCall, a.completed.dxGrid, a.completed.sentReport, a.completed.rcvdReport], ['W9XYZ', 'EN37', '-12', '-15']);
    assert.deepEqual([b.completed.dxCall, b.completed.dxGrid, b.completed.sentReport, b.completed.rcvdReport], ['K1ABC', 'FN42', '-15', '-12']);
    assert.equal(b.txEven, false, 'answer in the opposite slot parity');
});

test('a lost RR73 is sent again when they repeat their R+report', () => {
    const a = new Sequencer({ myCall: 'K1ABC', myGrid: 'FN42' });
    const b = new Sequencer({ myCall: 'W9XYZ', myGrid: 'EN37' });
    a.callCq({ even: true });
    b.answer(decode('CQ K1ABC FN42', -15), { slotEven: true });
    let lost = false;
    const t = runQso(a, b, b, { lose: (slot, text) => (!lost && text.endsWith('RR73') ? (lost = true) : false) });
    assert.deepEqual(t, [
        'W9XYZ: K1ABC W9XYZ EN37',
        'K1ABC: W9XYZ K1ABC -12',
        'W9XYZ: K1ABC W9XYZ R-15',
        'K1ABC: W9XYZ K1ABC RR73',
        'W9XYZ: K1ABC W9XYZ R-15',
        'K1ABC: W9XYZ K1ABC RR73',
        'W9XYZ: K1ABC W9XYZ 73',
    ]);
    assert.equal(a.completed.dxCall, 'W9XYZ');
});

test('answering a station that calls me with a report goes straight to R+report', () => {
    const a = new Sequencer({ myCall: 'K1ABC', myGrid: 'FN42' });
    assert.ok(a.answer(decode('K1ABC W9XYZ -08', -3), { slotEven: false }));
    assert.equal(a.next.text, 'W9XYZ K1ABC R-03');
    assert.equal(a.txEven, true);
});

test('messages from other stations, or to other stations, are ignored', () => {
    const a = new Sequencer({ myCall: 'K1ABC', myGrid: 'FN42' });
    a.callCq({ even: true });
    a.onDecodes([decode('W9XYZ G4ABC -10'), decode('CQ PA9XYZ JO22')]);
    assert.equal(a.state, STATE.CQ);
    a.onDecodes([decode('K1ABC G4ABC IO91', -17)]);
    assert.equal(a.dxCall, 'G4ABC');
    assert.equal(a.next.text, 'G4ABC K1ABC -17');
    a.onDecodes([decode('K1ABC W9XYZ EN37')]); // someone else calls too: stay with G4ABC
    assert.equal(a.dxCall, 'G4ABC');
});

test('gives up after maxRepeats transmissions without a reply', () => {
    const a = new Sequencer({ myCall: 'K1ABC', myGrid: 'FN42', maxRepeats: 3 });
    a.callCq({ even: true });
    for (let i = 0; i < 3; i++) a.afterTransmit('tx6');
    assert.ok(a.gaveUp);
    assert.equal(a.next.key, 'tx6', 'can be sent again');
    a.onDecodes([decode('K1ABC W9XYZ EN37')]); // the reply to the last one
    assert.equal(a.gaveUp, false);
    assert.equal(a.next.text, 'W9XYZ K1ABC -10');
});

test('a message chosen by hand is repeated until a reply comes, and the QSO goes on from it', () => {
    const a = new Sequencer({ myCall: 'K1ABC', myGrid: 'FN42' });
    a.answer(decode('CQ W9XYZ EN37'), { slotEven: true });
    a.choose('tx3');
    a.afterTransmit('tx1'); // was on air when tx3 was chosen
    assert.equal(a.next.key, 'tx3');
    a.afterTransmit('tx3');
    assert.equal(a.next.key, 'tx3');
    a.onDecodes([decode('K1ABC W9XYZ 73')]);
    assert.equal(a.completed.dxCall, 'W9XYZ');
});

/** K1ABC in a QSO with W9XYZ in which these messages were received, each after my last one was sent. */
function inQso(...received) {
    const a = new Sequencer({ myCall: 'K1ABC', myGrid: 'FN42' });
    a.answer(decode('CQ W9XYZ EN37'), { slotEven: true });
    for (const tail of received) {
        a.afterTransmit(a.nextKey);
        a.onDecodes([decode(`K1ABC W9XYZ ${tail}`)]);
    }
    return a;
}

test('whatever is chosen after my R+report, their RR73 or 73 logs the QSO', () => {
    for (const key of ['tx1', 'tx2', 'tx4', 'tx5']) {
        for (const reply of ['RR73', 'RRR', '73']) {
            for (const sent of [false, true]) {
                const a = inQso('-08');
                a.afterTransmit('tx3');
                a.choose(key);
                if (sent) a.afterTransmit(key);
                a.onDecodes([decode(`K1ABC W9XYZ ${reply}`)]);
                assert.deepEqual([a.completed?.dxCall, a.completed?.rcvdReport], ['W9XYZ', '-08'], `${key}, ${reply}`);
                assert.equal(a.next?.key ?? null, reply === '73' ? null : 'tx5');
            }
        }
    }
});

test('a chosen message is sent even if the other station repeats its last one first', () => {
    const a = inQso('-08');
    a.choose('tx5');
    a.onDecodes([decode('K1ABC W9XYZ -08')]);
    assert.equal(a.next.key, 'tx5');
    const b = inQso('-08');
    b.choose('tx2');
    b.afterTransmit('tx2');
    b.onDecodes([decode('K1ABC W9XYZ -08')]); // a repeat after mine was sent: it goes on from there
    assert.equal(b.next.key, 'tx3');
    const c = inQso('-08');
    c.afterTransmit('tx3');
    c.choose('tx2');
    c.onDecodes([decode('K1ABC W9XYZ RR73')]); // something new
    assert.equal(c.next.key, 'tx5');
});

test('a message chosen while RR73 is on air is sent after it, and the QSO is logged once', () => {
    const a = inQso('R-08');
    a.choose('tx2');
    a.afterTransmit('tx4');
    assert.equal(a.completed.dxCall, 'W9XYZ');
    const entry = a.completed;
    assert.equal(a.next.key, 'tx2');
    a.afterTransmit('tx2');
    a.onDecodes([decode('K1ABC W9XYZ R-08')]);
    a.afterTransmit('tx4');
    assert.equal(a.completed, entry);
    assert.equal(a.state, STATE.DONE);
});

test('the same station calls again after a complete QSO: a new QSO, which is logged too', () => {
    const a = inQso('-08', 'RR73');
    a.afterTransmit('tx5');
    const first = a.completed;
    a.onDecodes([{ ...decode('K1ABC W9XYZ RR73'), slotEven: false }]); // a repeat: the same QSO
    assert.equal(a.next.key, 'tx5');
    a.afterTransmit('tx5');
    assert.equal(a.completed, first);
    a.onDecodes([{ ...decode('K1ABC W9XYZ -11', -20), slotEven: false }]);
    assert.equal(a.next.text, 'W9XYZ K1ABC R-20');
    assert.equal(a.txEven, true);
    assert.equal(a.completed, null);
    a.afterTransmit('tx3');
    a.onDecodes([decode('K1ABC W9XYZ 73')]);
    assert.deepEqual([a.completed.sentReport, a.completed.rcvdReport, a.completed.dxGrid], ['-20', '-11', 'EN37']);
});

test('they repeat R+report after I have called CQ again: RR73 again, and no second log entry', () => {
    const last = inQso('R-08');
    last.afterTransmit('tx4');
    const a = new Sequencer({ myCall: 'K1ABC', myGrid: 'FN42', previous: last.completed });
    a.callCq({ even: true });
    a.onDecodes([decode('K1ABC W9XYZ 73')]); // not an answer to my CQ
    assert.equal(a.state, STATE.CQ);
    a.onDecodes([decode('K1ABC W9XYZ R-08')]);
    assert.equal(a.next.text, 'W9XYZ K1ABC RR73');
    a.afterTransmit('tx4');
    assert.equal(a.completed, last.completed, 'the entry that is in the log already');
    // From another station, it is an answer.
    const b = new Sequencer({ myCall: 'K1ABC', myGrid: 'FN42', previous: last.completed });
    b.callCq({ even: true });
    b.onDecodes([decode('K1ABC G4ABC R-08')]);
    b.afterTransmit('tx4');
    assert.equal(b.completed.dxCall, 'G4ABC');
});

test('stations whose messages can\'t be sent are not answered', () => {
    const a = new Sequencer({ myCall: 'K1ABC', myGrid: 'FN42', canSend: (call) => call !== 'G4ABC' });
    assert.equal(a.answer(decode('CQ G4ABC IO91'), { slotEven: true }), false);
    a.callCq({ even: true });
    a.onDecodes([decode('K1ABC G4ABC IO91'), decode('K1ABC PA9XYZ JO22', -17)]);
    assert.equal(a.next.text, 'PA9XYZ K1ABC -17');
});

test('RR73 or 73 counts only after a message of mine has been on air', () => {
    // Another program with the same callsign can make a QSO while this page only listens.
    const a = new Sequencer({ myCall: 'K1ABC', myGrid: 'FN42' });
    a.callCq({ even: true });
    a.onDecodes([decode('K1ABC W9XYZ R-08')]);
    a.onDecodes([decode('K1ABC W9XYZ 73')]);
    assert.equal(a.completed, null);
    assert.equal(a.next.key, 'tx4');
    const b = inQso('-08'); // Tx1 was sent, and my R+report was not
    for (const reply of ['RR73', '73']) b.onDecodes([decode(`K1ABC W9XYZ ${reply}`)]);
    assert.equal(b.completed, null);
    assert.equal(b.next.key, 'tx3');
    b.onTransmitStart('tx3'); // and stopped before its end, but they received it
    b.onDecodes([decode('K1ABC W9XYZ RR73')]);
    assert.equal(b.completed.rcvdReport, '-08');
});

test('their 73 or RR73 after my RR73 ends the QSO, also with another message chosen while the RR73 was on air', () => {
    for (const start of ['EN37', 'R-08']) {
        for (const reply of ['RR73', 'RRR', '73']) {
            const a = inQso(start);
            if (start === 'EN37') { a.afterTransmit('tx2'); a.choose('tx4'); }
            a.onTransmitStart('tx4');
            a.choose('tx2');
            a.afterTransmit('tx4');
            assert.equal(a.next.key, 'tx2');
            a.onDecodes([decode(`K1ABC W9XYZ ${reply}`)]);
            assert.equal(a.next?.key ?? null, reply === '73' ? null : 'tx5', `${start}, ${reply}`);
        }
    }
});

test('a message that is ignored does not start the count of tries again', () => {
    const a = inQso('EN37');
    for (let i = 0; i < 12; i++) {
        a.afterTransmit('tx2');
        a.onDecodes([decode('K1ABC W9XYZ 73')]);
    }
    assert.equal(a.gaveUp, true);
});

test('RR73 received while my RR73 is on air: 73 is still sent', () => {
    const a = inQso('R-08');
    a.onTransmitStart('tx4');
    a.onDecodes([decode('K1ABC W9XYZ RR73')]);
    assert.equal(a.completed.dxCall, 'W9XYZ');
    a.afterTransmit('tx4');
    assert.equal(a.next.key, 'tx5');
});

test('the same station calls again and my 73 was not sent: a new QSO', () => {
    for (const call of ['EN37', '-11']) {
        const a = inQso('-08');
        a.afterTransmit('tx3');
        a.onDecodes([decode('K1ABC W9XYZ RR73')]);
        const first = a.completed, number = a.qsoNumber;
        a.onDecodes([decode(`K1ABC W9XYZ ${call}`)]);
        assert.notEqual(a.qsoNumber, number);
        assert.equal(a.completed, null);
        a.afterTransmit(a.nextKey);
        a.onDecodes([decode(`K1ABC W9XYZ ${call === 'EN37' ? 'R-11' : 'RR73'}`)]);
        if (call === 'EN37') a.afterTransmit('tx4');
        assert.notEqual(a.completed, first);
        assert.equal(a.completed.rcvdReport, '-11');
    }
});

test('the slots follow the other station', () => {
    const a = new Sequencer({ myCall: 'K1ABC', myGrid: 'FN42' });
    a.callCq({ even: false }); // the user has changed them since the CQ that is answered
    a.onDecodes([{ ...decode('K1ABC W9XYZ EN37'), slotEven: false }]);
    assert.equal(a.txEven, true);
    a.onDecodes([{ ...decode('CQ G4ABC IO91'), slotEven: true }, { ...decode('K1ABC G4ABC IO91'), slotEven: true }]);
    assert.equal(a.txEven, true, 'not those of other stations');
    a.onDecodes([{ ...decode('K1ABC W9XYZ EN37'), slotEven: true }]);
    assert.equal(a.txEven, false);
});

test('Answer on a message that the last station repeats: it is answered again, and logged once', () => {
    const last = inQso('R-08');
    last.afterTransmit('tx4');
    for (const [reply, key] of [['R-08', 'tx4'], ['RR73', 'tx5'], ['RRR', 'tx5']]) {
        const a = new Sequencer({ myCall: 'K1ABC', myGrid: 'FN42', previous: last.completed });
        a.answer(decode(`K1ABC W9XYZ ${reply}`), { slotEven: false });
        assert.equal(a.next.key, key);
        assert.equal(a.txEven, true);
        a.afterTransmit(key);
        assert.equal(a.state, STATE.DONE);
        assert.equal(a.completed, last.completed);
    }
    const a = new Sequencer({ myCall: 'K1ABC', myGrid: 'FN42', previous: last.completed });
    a.answer(decode('CQ W9XYZ EN37'), { slotEven: false }); // not a repeat
    assert.equal(a.next.key, 'tx1');
    assert.equal(a.completed, null);
});

test('the log has the last report they sent, also when I have chosen the next message', () => {
    const a = inQso('-08');
    a.choose('tx4');
    a.onDecodes([decode('K1ABC W9XYZ -14')]);
    assert.equal(a.next.key, 'tx4');
    assert.equal(a.exchange.at(-1).text, 'K1ABC W9XYZ -14');
    a.afterTransmit('tx4');
    assert.equal(a.completed.rcvdReport, '-14');
});

test('their 73 completes a QSO that my report was sent in, not one in which only RR73 came', () => {
    const a = inQso('RR73'); // in reply to my Tx1
    assert.equal(a.next.key, 'tx5');
    a.onDecodes([decode('K1ABC W9XYZ 73')]);
    assert.equal(a.completed, null);
    const b = inQso('EN37');
    b.onTransmitStart('tx2');
    b.onDecodes([decode('K1ABC W9XYZ R-08')]);
    b.onDecodes([decode('K1ABC W9XYZ 73')]);
    assert.equal(b.completed.rcvdReport, '-08');
});

test('RR73 that came too early logs the QSO when it is repeated after my R+report was on air', () => {
    const a = inQso('EN37');
    a.afterTransmit('tx2');
    a.onDecodes([decode('K1ABC W9XYZ RR73')]);
    a.choose('tx3');
    a.onDecodes([decode('K1ABC W9XYZ RR73')]);
    assert.equal(a.completed, null);
    a.onTransmitStart('tx3'); // and stopped before its end
    a.onDecodes([decode('K1ABC W9XYZ RR73')]);
    assert.equal(a.completed.dxCall, 'W9XYZ');
    assert.equal(a.next.key, 'tx3', 'the message that the user chose');
});
