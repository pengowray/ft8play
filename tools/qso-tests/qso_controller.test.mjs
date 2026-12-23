// QSO controller: stopping a transmission must not book it again.
import test from 'node:test';
import assert from 'node:assert/strict';
import { SlotClock } from '../../docs/qso/slot_clock.js';
import { SOUND_CARD, Transmitter } from '../../docs/qso/tx.js';
import { QsoController } from '../../docs/qso/qso_controller.js';

const EVEN_SLOT_MS = 30000 * 1000;

/** A controller calling CQ in even slots, `into` ms after an even slot began. */
async function callingCq(t, into) {
    const clock = new SlotClock({ now: () => EVEN_SLOT_MS + into });
    const transmitter = new Transmitter({ clock });
    transmitter.output = null;
    const keyed = [];
    transmitter.addEventListener('scheduled', () => keyed.push('scheduled'));
    transmitter.addEventListener('pttoff', () => keyed.push('pttoff'));
    const qso = new QsoController({ clock, transmitter });
    t.after(() => qso.halt());
    qso.setStation('K1ABC', 'FN42');
    qso.setEnabled(true);
    qso.callCq({ even: true });
    await Promise.resolve();
    assert.ok(transmitter.current, 'transmitting');
    return { qso, transmitter, keyed };
}

// 300 ms into the slot, where a message can still be booked for the same slot, and just before
// the slot, when it is booked but not started.
for (const into of [300, -400]) {
    for (const [name, stop] of [
        ['Halt TX', (qso) => qso.halt()],
        ['Stop QSO', (qso) => qso.stopQso()],
        ['turning transmit off', (qso) => qso.setEnabled(false)],
        ['clearing My call', (qso) => qso.setStation('', 'FN42')],
    ]) {
        test(`${name} ${into} ms into the slot stops the transmission for good`, async (t) => {
            const { qso, transmitter, keyed } = await callingCq(t, into);
            stop(qso);
            qso.tick();
            await new Promise((r) => setTimeout(r, 20));
            assert.equal(transmitter.current, null);
            assert.deepEqual(keyed, ['scheduled', 'pttoff']);
        });
    }
}

test('halting while the audio output is starting: no audio is played', async () => {
    const clock = new SlotClock({ now: () => EVEN_SLOT_MS + 300 });
    const transmitter = new Transmitter({ clock });
    transmitter.output = SOUND_CARD;
    let started;
    transmitter.ensureAudio = () => new Promise((resolve) => { started = resolve; });
    let sources = 0;
    transmitter.context = {
        sampleRate: 48000, currentTime: 0, baseLatency: 0,
        createBuffer: () => ({ copyToChannel() {} }),
        createBufferSource: () => { sources++; return { connect() {}, start() {}, stop() {} }; },
        createConstantSource: () => ({ offset: {}, connect() {}, start() {}, stop() {} }),
    };
    const booked = transmitter.schedule(transmitter.prepare('CQ K1ABC FN42'), { slot: clock.slotIndex(clock.now()), freqHz: 1500 });
    transmitter.halt();
    started();
    await booked;
    assert.equal(sources, 0);
    assert.equal(transmitter.current, null);
});

test('nextTxTime: the start of the next slot of the right parity, only while transmit is enabled', () => {
    let now = EVEN_SLOT_MS + 5000; // too late to send in this slot
    const clock = new SlotClock({ now: () => now });
    const transmitter = new Transmitter({ clock });
    transmitter.output = null;
    const qso = new QsoController({ clock, transmitter });
    qso.setStation('K1ABC', 'FN42');
    qso.callCq({ even: true });
    assert.equal(qso.nextTxTime, null, 'transmit is off');
    qso.setEnabled(true);
    assert.equal(qso.nextTxTime, EVEN_SLOT_MS + 30000);
    qso.seq.txEven = false;
    assert.equal(qso.nextTxTime, EVEN_SLOT_MS + 15000);
    now = EVEN_SLOT_MS + 14800;
    qso.tick(); // books the slot at 15 s
    assert.ok(transmitter.current);
    assert.equal(qso.nextTxTime, EVEN_SLOT_MS + 15000);
    now = EVEN_SLOT_MS + 16000; // sending; the one after it is two slots later
    assert.equal(qso.nextTxTime, EVEN_SLOT_MS + 45000);
    qso.halt();
    assert.equal(qso.nextTxTime, null);
});

test('transmit turns off when a QSO is complete, and again after the sign-off is repeated', async () => {
    let now = EVEN_SLOT_MS + 5000;
    const clock = new SlotClock({ now: () => now });
    const transmitter = new Transmitter({ clock });
    transmitter.output = null;
    const qso = new QsoController({ clock, transmitter });
    qso.setStation('K1ABC', 'FN42');
    const decode = (text) => ({ text, bits: transmitter.prepare(text).c77, snr: 0 });
    const hear = (text) => { qso.onDecodes({ slot: clock.slotIndex(now), decodes: [decode(text)] }); };
    const send = () => { // the booked message, to its end
        qso.tick();
        assert.ok(transmitter.current, 'booked');
        const { text } = transmitter.current;
        now = transmitter.current.audioEnd + 200;
        transmitter.finish(transmitter.current);
        return text;
    };
    qso.callCq({ even: false });
    qso.setEnabled(true);
    now = EVEN_SLOT_MS + 14800;
    assert.equal(send(), 'CQ K1ABC FN42');
    now = EVEN_SLOT_MS + 44800;
    hear('K1ABC WA9XYZ EN52');
    assert.equal(send(), 'WA9XYZ K1ABC +00');
    now = EVEN_SLOT_MS + 74800;
    hear('K1ABC WA9XYZ R-05');
    assert.equal(qso.enabled, true);
    assert.equal(send(), 'WA9XYZ K1ABC RR73');
    assert.equal(qso.enabled, false, 'off after RR73');
    now = EVEN_SLOT_MS + 104800;
    hear('K1ABC WA9XYZ R-05'); // they missed it
    qso.tick();
    assert.equal(transmitter.current, null, 'not sent by itself');
    assert.equal(qso.next.text, 'WA9XYZ K1ABC RR73');
    qso.setEnabled(true);
    assert.equal(send(), 'WA9XYZ K1ABC RR73');
    assert.equal(qso.enabled, false);
    qso.setEnabled(true); // enabled before choosing the next station: stays on
    now = EVEN_SLOT_MS + 134800;
    hear('CQ W9XYZ EN37');
    assert.equal(qso.enabled, true);
    qso.halt();
});

test('transmit turns off when calling gets no reply', () => {
    const clock = new SlotClock({ now: () => EVEN_SLOT_MS + 300 });
    const transmitter = new Transmitter({ clock });
    transmitter.output = null;
    const qso = new QsoController({ clock, transmitter });
    qso.setStation('K1ABC', 'FN42');
    qso.callCq({ even: true });
    qso.seq.maxRepeats = 1;
    qso.setEnabled(true);
    transmitter.finish(transmitter.current);
    assert.equal(qso.seq.gaveUp, true);
    assert.equal(qso.enabled, false);
});

test('a repeat that is already being sent stops when the QSO is complete', () => {
    let now = EVEN_SLOT_MS + 14800;
    const clock = new SlotClock({ now: () => now });
    const transmitter = new Transmitter({ clock });
    transmitter.output = null;
    const qso = new QsoController({ clock, transmitter });
    qso.setStation('K1ABC', 'FN42');
    qso.callCq({ even: false });
    Object.assign(qso.seq, { state: 'roger', dxCall: 'WA9XYZ', sentReport: '+00', rcvdReport: '-05', nextKey: 'tx3' });
    qso.setEnabled(true);
    assert.ok(transmitter.current);
    now = EVEN_SLOT_MS + 15800; // on air when their 73 is decoded late
    const text = 'K1ABC WA9XYZ 73';
    qso.onDecodes({ slot: clock.slotIndex(now) - 1, decodes: [{ text, bits: transmitter.prepare(text).c77, snr: 0 }] });
    assert.equal(qso.state, 'done');
    assert.equal(qso.enabled, false);
    assert.equal(transmitter.current, null);
});

for (const [name, start, dxCall] of [
    ['answering another station', (qso, decode) => qso.answer(decode), 'G4ABC'],
    ['calling CQ', (qso) => qso.callCq({ even: true }), null],
]) {
    test(`${name} while RR73 is being sent stops the RR73 and logs nothing`, async () => {
        let now = EVEN_SLOT_MS + 14800;
        const clock = new SlotClock({ now: () => now });
        const transmitter = new Transmitter({ clock });
        transmitter.output = null;
        const qso = new QsoController({ clock, transmitter });
        const logged = [];
        qso.addEventListener('logged', (e) => logged.push(e.detail.dxCall));
        qso.setStation('K1ABC', 'FN42');
        qso.callCq({ even: false });
        Object.assign(qso.seq, { state: 'signoff', dxCall: 'WA9XYZ', sentReport: '+00', rcvdReport: '-05', nextKey: 'tx4' });
        qso.setEnabled(true);
        now = EVEN_SLOT_MS + 18000; // on air
        const old = transmitter.current;
        assert.equal(old.key, 'tx4');
        const text = 'CQ G4ABC IO91';
        start(qso, { slot: clock.slotIndex(now) - 1, text, bits: transmitter.prepare(text).c77, snr: 0 });
        assert.notEqual(transmitter.current, old);
        qso.onTxDone({ ...old, halted: false }); // even if it had just ended
        assert.deepEqual(logged, []);
        assert.equal(qso.seq.dxCall, dxCall);
        assert.equal(qso.enabled, true);
        qso.halt();
    });
}

test('a message that cannot be answered leaves the current QSO as it is', () => {
    const clock = new SlotClock({ now: () => EVEN_SLOT_MS + 5000 });
    const transmitter = new Transmitter({ clock });
    transmitter.output = null;
    const qso = new QsoController({ clock, transmitter });
    qso.setStation('K1ABC', 'FN42');
    qso.callCq({ even: true });
    const { seq } = qso;
    assert.equal(qso.answer({ slot: 1, text: 'TNX 73 GL', bits: transmitter.prepare('TNX 73 GL').c77, snr: 0 }), false);
    assert.equal(qso.seq, seq);
});

test('qsoWith: from the first reply until the QSO is logged', () => {
    const clock = new SlotClock({ now: () => EVEN_SLOT_MS + 5000 });
    const transmitter = new Transmitter({ clock });
    const qso = new QsoController({ clock, transmitter });
    qso.setStation('K1ABC', 'FN42');
    const decode = (text) => qso.onDecodes({ slot: 1, decodes: [{ text, bits: transmitter.prepare(text).c77, snr: 0 }] });
    const seen = [qso.qsoWith];
    qso.callCq({ even: true });
    seen.push(qso.qsoWith);
    decode('K1ABC WA9XYZ EN52');
    seen.push(qso.qsoWith);
    decode('K1ABC WA9XYZ R-05');
    seen.push(qso.qsoWith);
    qso.seq.afterTransmit('tx4');
    seen.push(qso.qsoWith);
    decode('K1ABC WA9XYZ R-05'); // they missed my RR73
    assert.equal(qso.state, 'signoff');
    seen.push(qso.qsoWith);
    assert.deepEqual(seen, [null, null, 'WA9XYZ', 'WA9XYZ', null, null]);
});

test('a QSO is logged once, when their RR73 is received, even if my 73 is never sent', () => {
    const clock = new SlotClock({ now: () => EVEN_SLOT_MS + 5000 });
    const transmitter = new Transmitter({ clock });
    const qso = new QsoController({ clock, transmitter });
    const logged = [];
    qso.addEventListener('logged', (e) => logged.push(e.detail.dxCall));
    qso.setStation('K1ABC', 'FN42');
    const decode = (text) => ({ slot: 1, text, bits: transmitter.prepare(text).c77, snr: 0 });
    qso.answer(decode('CQ WA9XYZ EN52'));
    qso.onDecodes({ slot: 1, decodes: [decode('K1ABC WA9XYZ -05')] });
    assert.equal(qso.qsoWith, 'WA9XYZ');
    assert.deepEqual(logged, []);
    qso.onDecodes({ slot: 1, decodes: [decode('K1ABC WA9XYZ RR73')] });
    assert.equal(qso.next.text, 'WA9XYZ K1ABC 73');
    assert.equal(qso.qsoWith, null);
    assert.equal(qso.seq.signedOff, false);
    assert.deepEqual(logged, ['WA9XYZ']);
    qso.seq.afterTransmit('tx5');
    qso.onDecodes({ slot: 1, decodes: [] });
    assert.equal(qso.seq.signedOff, true);
    qso.answer(decode('CQ G4ABC IO91'));
    assert.deepEqual(logged, ['WA9XYZ']);
});

test('Stop QSO turns transmit off and remembers the unfinished QSO; a new QSO clears it', () => {
    const clock = new SlotClock({ now: () => EVEN_SLOT_MS + 5000 });
    const transmitter = new Transmitter({ clock });
    transmitter.output = null;
    const qso = new QsoController({ clock, transmitter });
    qso.setStation('K1ABC', 'FN42');
    qso.callCq({ even: true });
    qso.setEnabled(true);
    qso.stopQso();
    assert.deepEqual([qso.enabled, qso.stoppedQso, qso.state], [false, null, 'idle']);
    qso.callCq({ even: true });
    const text = 'K1ABC WA9XYZ EN52';
    qso.onDecodes({ slot: 1, decodes: [{ text, bits: transmitter.prepare(text).c77, snr: 0 }] });
    qso.stopQso();
    assert.equal(qso.stoppedQso, 'WA9XYZ');
    qso.callCq({ even: true });
    assert.equal(qso.stoppedQso, null);
});

test('isOwn: the same slot, text and nearly the same frequency as my transmission', () => {
    const clock = new SlotClock({ now: () => EVEN_SLOT_MS });
    const transmitter = new Transmitter({ clock });
    const qso = new QsoController({ clock, transmitter });
    transmitter.emit('ptton', { slot: 30000, sent: 'CQ K1ABC FN42', freqHz: 1500 });
    const d = { text: 'CQ K1ABC FN42', freqHz: 1530 };
    assert.equal(qso.isOwn(d, 30000), true);
    assert.equal(qso.isOwn(d, 30002), false);
    assert.equal(qso.isOwn({ ...d, freqHz: 800 }, 30000), false);
    assert.equal(qso.isOwn({ ...d, text: 'CQ G4ABC IO91' }, 30000), false);
});

test('a new TX frequency applies to a booked transmission, but not to one that has started', async (t) => {
    const booked = await callingCq(t, -400);
    booked.qso.setTxFreq(1800);
    await new Promise((r) => setTimeout(r, 20));
    assert.equal(booked.transmitter.current?.freqHz, 1800);
    const started = await callingCq(t, 300);
    started.qso.setTxFreq(1800);
    await new Promise((r) => setTimeout(r, 20));
    assert.equal(started.transmitter.current?.freqHz, 1500);
    assert.deepEqual(started.keyed, ['scheduled']);
});

test('stopping while transmit is being enabled cancels it', async (t) => {
    for (const stop of ['stopQso', 'halt', null]) {
        const { qso, transmitter } = await callingCq(t, 300);
        qso.halt();
        let ready;
        const enabled = qso.enableAfter(() => new Promise((r) => { ready = r; }));
        await qso.enableAfter(() => assert.fail('a second press starts nothing'));
        if (stop) qso[stop]();
        ready(true);
        await enabled;
        assert.equal(qso.enabled, !stop, String(stop));
        assert.equal(qso.enabling, null);
        qso.halt();
        assert.equal(transmitter.current, null);
        qso.callCq({ even: true });
        await qso.enableAfter(async () => false);
        assert.equal(qso.enabled, false, 'not ready');
    }
});

test('a QSO is logged on the frequencies of my last transmission, not on those set since', () => {
    let now = EVEN_SLOT_MS + 14800, dialHz = 14074000;
    const clock = new SlotClock({ now: () => now });
    const transmitter = new Transmitter({ clock });
    transmitter.output = null;
    const qso = new QsoController({ clock, transmitter, dialHz: () => dialHz });
    const logged = [];
    qso.addEventListener('logged', (e) => logged.push([e.detail.dxCall, e.detail.dialHz, e.detail.txFreqHz]));
    qso.setStation('K1ABC', 'FN42');
    qso.setTxFreq(1200);
    const hear = (text) => qso.onDecodes({ slot: clock.slotIndex(now), decodes: [{ text, bits: transmitter.prepare(text).c77, snr: 0 }] });
    const send = () => {
        qso.tick();
        assert.ok(transmitter.current, 'booked');
        transmitter.emit('ptton', transmitter.current); // sent by a timer at the start of the slot
        now = transmitter.current.audioEnd + 200;
        transmitter.finish(transmitter.current);
    };
    qso.answer({ text: 'CQ WA9XYZ EN52', bits: transmitter.prepare('CQ WA9XYZ EN52').c77, snr: 0, slot: clock.slotIndex(now) });
    qso.setEnabled(true);
    send();
    now = EVEN_SLOT_MS + 44800;
    hear('K1ABC WA9XYZ -05');
    send();
    dialHz = 7074000; // the user changes band and TX frequency before the last decodes arrive
    qso.setTxFreq(2000);
    now = EVEN_SLOT_MS + 74800;
    hear('K1ABC WA9XYZ RR73');
    assert.deepEqual(logged, [['WA9XYZ', 14074000, 1200]]);
    qso.halt();
});
