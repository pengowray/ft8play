// QSOs with a nonstandard callsign, such as VK3FABC: every message goes through the WSJT-X packer, and each
// station unpacks it with only the callsigns that it has received itself.
import test from 'node:test';
import assert from 'node:assert/strict';
import { PackJT77, fmtmsg, genft8Message } from '../../docs/wsjtx/packjt77.js';
import { callsInMessage, isCallsign, isStandardCall } from '../../docs/qso/callsigns.js';
import { Sequencer, canAnswer } from '../../docs/qso/sequencer.js';
import { qsoSteps } from '../../docs/qso/qso_steps.js';
import { SlotClock } from '../../docs/qso/slot_clock.js';
import { Transmitter } from '../../docs/qso/tx.js';
import { QsoController } from '../../docs/qso/qso_controller.js';
import { RxPipeline } from '../../docs/qso/rx_pipeline.js';

const transmitter = new Transmitter({ clock: new SlotClock({ now: () => 0 }) });
const encode = (text) => transmitter.prepare(text).c77; // throws if it can't be sent as it is

/** A station with its own receiver. */
function station(call, grid) {
    const packer = new PackJT77();
    packer.mycall13 = call;
    const seq = new Sequencer({ myCall: call, myGrid: grid, now: () => 0 });
    const receive = (bits, snr = -10) => ({ text: packer.unpack77(bits, 1).msg.trim(), bits, snr });
    return { call, seq, receive };
}

/** `cq` calls CQ and `other` answers it. Returns the messages as they were sent, and the two log entries. */
function wholeQso(cq, other) {
    const sent = [];
    const send = (from, to) => {
        const { key, text } = from.seq.next;
        const bits = encode(text);
        sent.push(text);
        from.seq.onTransmitStart(key);
        from.seq.afterTransmit(key, text);
        return to.receive(bits);
    };
    cq.seq.callCq({ even: true });
    assert.ok(other.seq.answer(send(cq, other), { slotEven: true }));
    for (let i = 0; i < 6 && (cq.seq.next || other.seq.next); i++) {
        const [from, to] = i % 2 ? [cq, other] : [other, cq];
        if (from.seq.next) to.seq.onDecodes([send(from, to)]);
    }
    const log = ({ completed: c }) => c && [c.dxCall, c.dxGrid, c.sentReport, c.rcvdReport];
    return { sent, logs: [log(cq.seq), log(other.seq)] };
}

test('a whole QSO: the station that calls CQ has a nonstandard callsign', () => {
    for (const call of ['VK3FABC', 'GB100RSGB', 'PJ4/K1ABC', 'VK3FABC/P', 'K1ABC/7', '3DA0XYZ', 'ABC1DEFGHIJ']) {
        const { sent, logs } = wholeQso(station(call, 'QF22'), station('W9XYZ', 'EN37'));
        assert.deepEqual(sent, [
            `CQ ${call}`,
            `<${call}> W9XYZ EN37`,
            `W9XYZ <${call}> -10`,
            `<${call}> W9XYZ R-10`,
            `<W9XYZ> ${call} RR73`,
            `${call} <W9XYZ> 73`,
        ]);
        assert.deepEqual(logs, [['W9XYZ', 'EN37', '-10', '-10'], [call, null, '-10', '-10']]);
    }
});

test('a whole QSO: the station that answers has a nonstandard callsign', () => {
    for (const call of ['VK3FABC', 'GB100RSGB', 'PJ4/K1ABC', 'VK3FABC/P', 'ABC1DEFGHIJ']) {
        const { sent, logs } = wholeQso(station('W9XYZ', 'EN37'), station(call, 'QF22'));
        assert.deepEqual(sent, [
            'CQ W9XYZ EN37',
            `<W9XYZ> ${call}`,
            `<${call}> W9XYZ -10`,
            `W9XYZ <${call}> R-10`,
            `${call} <W9XYZ> RR73`,
            `<W9XYZ> ${call} 73`,
        ]);
        assert.deepEqual(logs, [[call, null, '-10', '-10'], ['W9XYZ', 'EN37', '-10', '-10']]);
    }
});

/** What WSJT-X sends in FT8: MainWindow::genStdMsgs and genCQMsg, for all except two nonstandard callsigns. */
function wsjtxMessages(myCall, myGrid, hisCall, report) {
    const stdCall = (c) => /^\s*([A-Z]{0,2}|[A-Z][0-9]|[0-9][A-Z])([0-9][A-Z]{0,3})(\/R|\/P)?\s*$/.test(c);
    const bMyCall = stdCall(myCall), bHisCall = stdCall(hisCall);
    let t0 = `${hisCall} ${myCall} `;
    const t0a = `<${hisCall}> ${myCall} `, t0b = `${hisCall} <${myCall}> `;
    let tx1 = t0 + myGrid, t = t0;
    if (!bMyCall) { t = t0b; tx1 = t0a; }
    if (!bHisCall) { t = t0a; tx1 = t0a + myGrid; }
    if (!bHisCall && bMyCall) t0 = `${hisCall} <${myCall}> `;
    if (bHisCall && !bMyCall) t0 = `<${hisCall}> ${myCall} `;
    return { tx1, tx2: t + report, tx3: `${t}R${report}`, tx4: `${t0}RR73`, tx5: `${t0}73`, tx6: `CQ ${myCall}${bMyCall ? ` ${myGrid}` : ''}` };
}

test('the messages are the ones that WSJT-X sends', () => {
    const standard = ['K1ABC', 'VK3PGO', 'E51WL', '4U1UN', 'G4A', 'A25RU'], nonstandard = ['VK3FABC', 'GB100RSGB', 'PJ4/K1ABC', 'K1ABC/7', 'YW18FIFA', 'W1AW/MM'];
    const pairs = [...standard.flatMap((a) => [...standard, 'K1ABC/P', 'W9XYZ/R'].map((b) => [a, b])),
        ...standard.flatMap((a) => nonstandard.flatMap((b) => [[a, b], [b, a]]))];
    for (const [me, dx] of pairs) {
        const seq = new Sequencer({ myCall: me, myGrid: 'QF22' });
        seq.beginQso(dx, -7);
        const messages = seq.messages();
        const wsjtx = Object.fromEntries(Object.entries(wsjtxMessages(me, 'QF22', dx, '-07')).map(([key, text]) => [key, text.trim()]));
        assert.deepEqual(messages, wsjtx, `${me} to ${dx}`);
        for (const text of Object.values(messages)) encode(text);
    }
});

test('isStandardCall agrees with the packer, on random callsigns', () => {
    let seed = 1;
    const random = (n) => { seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0; return Math.floor(seed / 2 ** 32 * n); };
    const pick = (chars) => chars[random(chars.length)];
    const LETTERS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ', DIGITS = '0123456789';
    let standards = 0;
    for (let i = 0; i < 4000; i++) {
        const prefix = pick(['L', 'LL', 'LD', 'DL', 'LLD', 'DLL', 'LLL', 'LDD']);
        const form = `${prefix}D${'L'.repeat(1 + random(4))}`;
        const call = [...form].map((c) => pick(c === 'L' ? LETTERS : DIGITS)).join('') + pick(['', '', '/P', '/R', '/7']);
        if (call.startsWith('Q')) continue; // the packer refuses these, and no country uses them
        const { success, msgsent } = genft8Message(new PackJT77(), fmtmsg(`CQ ${call} FN42`.padEnd(37)));
        const packed = success && msgsent === `CQ ${call} FN42`;
        assert.equal(isStandardCall(call), packed, `${call}: sent as "${msgsent}"`);
        if (packed) standards++;
    }
    assert.ok(standards > 500 && standards < 3500, `${standards} standard`);
});

test('the callsign that is sent as a code', () => {
    assert.deepEqual(callsInMessage('K1ABC', 'W9XYZ', true), ['K1ABC', 'W9XYZ']);
    assert.deepEqual(callsInMessage('', 'VK3FABC', true), ['', '<VK3FABC>'], 'a callsign that is not known counts as standard');
    assert.deepEqual(callsInMessage('', 'VK3FABC', false), ['<>', 'VK3FABC']);
});

test('what can be a callsign', () => {
    for (const call of ['K1ABC', 'VK3FABC', 'PJ4/K1ABC', 'A25R', '4U1UN', 'VP2E/G4ABC/P']) assert.ok(isCallsign(call), call);
    for (const call of ['', 'K1', 'VKPGO', 'NOTACALLSIGN', '12345', 'K1ABC FN42', 'K1ABC-7', 'VK3PGO/', '/VK3PGO', 'VK3//PGO']) assert.ok(!isCallsign(call), call);
});

test('the steps before a QSO show the messages that are sent and received in it', () => {
    const words = (step) => step.words.map((w) => (w.unknown ? '_' : w.text)).join(' ').replace(/<_>/g, '<_>');
    const matches = (step, text) => {
        const pattern = step.words.map((w) => (!w.unknown ? w.text.replace(/[+/]/g, '\\$&') : w.text.startsWith('<') ? '<[^>]+>' : '[^ <>]+')).join(' ');
        assert.match(text, new RegExp(`^${pattern.replace(/R \[/, 'R[')}$`), words(step));
    };
    for (const [cqCall, otherCall] of [['VK3FABC', 'W9XYZ'], ['W9XYZ', 'VK3FABC'], ['K1ABC', 'W9XYZ']]) {
        const cq = station(cqCall, 'QF22'), other = station(otherCall, 'EN37');
        const before = station(cqCall, 'QF22').seq;
        before.callCq({ even: true });
        const answering = station(otherCall, 'EN37');
        assert.ok(answering.seq.answer(answering.receive(encode(before.next.text)), { slotEven: true }));
        const { sent } = wholeQso(cq, other);
        const messages = (seq) => qsoSteps(seq, { preview: true }).steps.filter((s) => s.who !== 'log');
        messages(answering.seq).forEach((step, i) => matches(step, sent[i + 1]));
        // Before anyone has answered my CQ, their callsign is taken to be a standard one.
        if (isStandardCall(otherCall)) messages(before).forEach((step, i) => matches(step, sent[i]));
    }
});

test('the steps when my callsign is nonstandard, and when it is not entered', () => {
    const texts = (seq) => qsoSteps(seq, { preview: true }).steps.map((s) => s.words.map((w) => w.text).join(' '));
    const { seq } = station('VK3FABC', 'QF22');
    seq.callCq({ even: true });
    assert.deepEqual(texts(seq), ['CQ VK3FABC', '<VK3FABC> their call their grid', 'their call <VK3FABC> report', '<VK3FABC> their call R report', '<their call> VK3FABC RR73', 'QSO will be logged']);
    const none = new Sequencer({ myCall: '' });
    none.answer({ text: 'CQ VK3FABC', bits: encode('CQ VK3FABC'), snr: -5 }, { slotEven: true });
    assert.deepEqual(texts(none), ['<VK3FABC> my call my grid', 'my call <VK3FABC> report', '<VK3FABC> my call R-05', '<my call> VK3FABC RR73', 'QSO will be logged', 'VK3FABC <my call> 73']);
});

test('a message with <...> in place of the sender can\'t be answered, and isn\'t taken for a station', () => {
    const me = station('K1ABC', 'FN42');
    const unknown = me.receive(encode('K1ABC <VK3FABC> -10')); // VK3FABC has not been received in full
    assert.equal(unknown.text, 'K1ABC <...> -10');
    assert.equal(canAnswer(unknown), false);
    me.seq.callCq({ even: true });
    assert.equal(me.seq.onDecodes([unknown]), false);
    assert.equal(me.seq.dxCall, null);
    me.receive(encode('CQ VK3FABC'));
    const known = me.receive(encode('K1ABC <VK3FABC> -10'));
    assert.equal(known.text, 'K1ABC <VK3FABC> -10');
    assert.equal(canAnswer(known), true);
    assert.equal(me.seq.onDecodes([known]), true);
    assert.equal(me.seq.next.text, '<VK3FABC> K1ABC R-10');
});

test('another station with the same code as mine: a message from the station of my QSO is still for me', () => {
    const LETTERS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ';
    const pipeline = new RxPipeline({ clock: transmitter.clock });
    pipeline.setMyCall('K1ABC');
    const read = (bits) => pipeline.packer.unpack77(bits, 1).msg.trim();
    const code = (call) => encode(`<${call}> VK3FABC RR73`).slice(0, 12);
    let same;
    for (let i = 0; !same; i++) {
        const call = `N${i % 10}${[1, 10, 260].map((n) => LETTERS[Math.floor(i / n) % 26]).join('')}`;
        if (code(call) === code('K1ABC')) same = call;
    }
    read(encode('CQ VK3FABC'));
    read(encode(`CQ ${same} EM10`));
    const bits = encode('<K1ABC> VK3FABC RR73');
    assert.equal(read(bits), `<${same}> VK3FABC RR73`);
    pipeline.setDxCall('VK3FABC');
    assert.equal(read(bits), '<K1ABC> VK3FABC RR73');
});

test('My call is cleared, a slot is decoded, and the same My call is entered again: its code is still recognised', () => {
    const pipeline = new RxPipeline({ clock: transmitter.clock });
    const read = (text) => pipeline.packer.unpack77(encode(text), 1).msg.trim();
    for (const cleared of ['', 'K', 'K1']) {
        pipeline.setMyCall('K1ABC');
        read('CQ VK3FABC');
        pipeline.setMyCall(cleared);
        assert.equal(read('<K1ABC> VK3FABC RR73'), '<...> VK3FABC RR73');
        pipeline.setMyCall('K1ABC');
        assert.equal(read('<K1ABC> VK3FABC RR73'), '<K1ABC> VK3FABC RR73', `after "${cleared}"`);
    }
});

test('after a QSO with a station, its code is still shown as its callsign, and a second QSO works too', () => {
    const pipeline = new RxPipeline({ clock: transmitter.clock });
    pipeline.setMyCall('K1ABC');
    const { packer } = pipeline;
    const read = (bits) => packer.unpack77(bits, 1).msg.trim();
    // A message of a DXpedition, which has its own callsign as a code of 10 bits.
    const bits = new PackJT77().pack77('W9XYZ RR73; W1DEF <KH7Z> -08').c77;
    read(encode('CQ KH7Z AL18'));
    const before = read(bits);
    assert.match(before, /<KH7Z>/);
    for (const call of ['KH7Z', '', 'KH7Z', undefined]) {
        pipeline.setDxCall(call);
        assert.equal(read(bits), before, `station of the QSO: "${call}"`);
    }
});

test('while My grid is missing, a station that My call can\'t work is still refused', () => {
    const qso = new QsoController({ clock: transmitter.clock, transmitter });
    for (const [me, grid, dx, ok] of [
        ['K1ABC/P', '', 'VK3FABC', false], ['VK3FABC', 'QF', 'GB100RSGB', false], ['VK3FABC', 'QF2', 'K1DEF/P', false],
        ['K1ABC', '', 'VK3FABC', true], ['K1ABC/P', 'FN4', 'W9XYZ', true], ['VK3FABC', 'QF', 'W9XYZ', true],
        ['', '', 'VK3FABC', true], ['VP2E/G4ABC/P', '', 'VK3FABC', true], // My call has to be changed first
    ]) {
        qso.setStation(me, grid);
        assert.equal(qso.canSend(dx), ok, `${me} ${grid} to ${dx}`);
    }
});

test('two callsigns that no message has room for: the station is not answered', () => {
    const qso = new QsoController({ clock: transmitter.clock, transmitter });
    for (const [me, dx, ok] of [
        ['K1ABC', 'YW18FIFA', true], ['VK3FABC', 'K1ABC', true], ['VK3FABC', 'GB100RSGB', false],
        ['K1ABC/P', 'VK3FABC', false], ['VK3FABC', 'K1ABC/P', false], ['K1ABC/R', 'PJ4/W9XYZ', false],
    ]) {
        qso.setStation(me, 'FN42');
        assert.equal(qso.canSend(dx), ok, `${me} to ${dx}`);
        const decode = { slot: 1, text: `CQ ${dx}`, bits: encode(isStandardCall(dx) ? `CQ ${dx} EN37` : `CQ ${dx}`), snr: -3 };
        assert.equal(qso.answer(decode), ok, `${me} answers ${dx}`);
    }
    qso.halt();
});
