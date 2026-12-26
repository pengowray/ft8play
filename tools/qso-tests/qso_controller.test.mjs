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
    qso.seq.afterTransmit('tx3');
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
    qso.seq.afterTransmit('tx3');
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

test('isOwn: the same slot, message and nearly the same frequency as my transmission', () => {
    const clock = new SlotClock({ now: () => EVEN_SLOT_MS });
    const transmitter = new Transmitter({ clock });
    const qso = new QsoController({ clock, transmitter });
    const bits = (text) => transmitter.prepare(text).c77;
    transmitter.emit('ptton', { slot: 30000, c77: bits('CQ K1ABC FN42'), sent: 'CQ K1ABC FN42', freqHz: 1500 });
    const d = { bits: bits('CQ K1ABC FN42'), freqHz: 1530 };
    assert.equal(qso.isOwn(d, 30000), true);
    assert.equal(qso.ownTransmission(d, 30000).text, 'CQ K1ABC FN42');
    assert.equal(qso.isOwn(d, 30002), false);
    assert.equal(qso.isOwn({ ...d, freqHz: 800 }, 30000), false);
    assert.equal(qso.isOwn({ ...d, bits: bits('CQ G4ABC IO91') }, 30000), false);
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
        for (const type of ['ptton', 'audiostart']) transmitter.emit(type, transmitter.current); // sent by timers at the start of the slot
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

test('what My call has to be before the page can transmit', () => {
    const clock = new SlotClock({ now: () => EVEN_SLOT_MS + 300 });
    const transmitter = new Transmitter({ clock });
    transmitter.output = null;
    const qso = new QsoController({ clock, transmitter });
    for (const [call, blocker] of [
        ['', 'call'], ['K1ABC', null], ['K1ABC/P', null], ['k1abc/r', null], ['VK3AAA', null], ['E51ABC', null], ['VK3FABC', null],
        ['PJ4/K1ABC', null], ['K1ABC/7', null], ['K1ABC/QRP', null], ['GB100RSGB', null], ['YW18FIFA', null],
        ['NOTACALLSIGN', 'validCall'], ['VKPGO', 'validCall'], ['VK3', 'validCall'], ['VK3PGO/', 'validCall'], ['VK3//PGO', 'validCall'], ['VP2E/G4ABC/P', 'shortCall'], ['VK3PGO/MOBILE', 'shortCall'], ['A', 'validCall'], ['FN42', 'validCall'], ['K1ABC FN42', 'validCall'], ['CQ', 'validCall'],
    ]) {
        qso.setStation(call, 'FN42');
        assert.equal(qso.blocker(), blocker, call);
        assert.equal(qso.callCq({ even: true }), blocker == null, call);
        if (blocker) { qso.setEnabled(true); assert.equal(qso.enabled, false); }
    }
    for (const [me, dx, ok] of [
        ['K1ABC', 'WA9XYZ', true], ['K1ABC', 'WA9XYZ/P', true], ['K1ABC/P', 'WA9XYZ/P', true], ['K1ABC', 'YW18FIFA', true], ['K1ABC', 'PJ4/W9XYZ', true],
        ['', 'WA9XYZ', true], ['', 'YW18FIFA', true],
    ]) {
        qso.setStation(me, 'FN42');
        assert.equal(qso.canSend(dx), ok, `${me} to ${dx}`);
    }
    // A station with a nonstandard callsign doesn't send its grid.
    for (const [call, grid, blocker] of [['VK3FABC', '', null], ['VK3FABC', 'QF', 'grid'], ['K1ABC', '', 'grid']]) {
        qso.setStation(call, grid);
        assert.equal(qso.blocker(), blocker, `${call} ${grid}`);
    }
    // Every message of a QSO that is allowed is sent as it is shown.
    for (const [me, dx] of [['K1ABC', 'WA9XYZ'], ['K1ABC/P', 'WA9XYZ'], ['K1ABC/P', 'WA9XYZ/P'], ['VK3AAA', 'E51ABC'], ['VK3FABC', 'E51ABC']]) {
        qso.setStation(me, 'FN42');
        const { bits, text } = { bits: transmitter.prepare(`CQ ${dx} EN52`).c77, text: `CQ ${dx} EN52` };
        assert.equal(qso.answer({ slot: 1, bits, text, snr: -3 }), true, `${me} answers ${dx}`);
        for (const message of Object.values(qso.seq.messages())) assert.equal(transmitter.prepare(message).sent, message);
    }
    qso.halt();
});

test('a message that cannot be sent turns transmit off and is reported', async (t) => {
    const { qso, transmitter } = await callingCq(t, 300);
    qso.halt();
    const errors = [];
    qso.addEventListener('error', (e) => errors.push(e.detail.message));
    qso.seq.dxCall = 'PJ4/WA9XYZ/P'; // 12 characters. The checks before this normally prevent it
    qso.choose('tx2');
    qso.setEnabled(true);
    assert.equal(errors.length, 1);
    assert.match(errors[0], /"<PJ4\/WA9XYZ\/P> K1ABC -10" can't be sent/);
    assert.equal(qso.enabled, false);
    assert.equal(transmitter.current, null);
});

test('waitingForReply: from the end of my message until the reply comes or its slot is over', async () => {
    let now = EVEN_SLOT_MS + 13500;
    const clock = new SlotClock({ now: () => now });
    const transmitter = new Transmitter({ clock });
    const qso = new QsoController({ clock, transmitter });
    qso.setStation('K1ABC', 'FN42');
    qso.callCq({ even: true });
    qso.enabled = true;
    assert.equal(qso.waitingForReply, false, 'nothing has been sent');
    const slot = clock.slotIndex();
    qso.onTxDone({ key: 'tx6', sent: 'CQ K1ABC FN42', slot, seq: qso.seq, qsoNumber: qso.seq.qsoNumber });
    assert.equal(qso.waitingForReply, true);
    now += 15000;
    assert.equal(qso.waitingForReply, true, 'in the slot of the reply');
    qso.seq.onDecodes([]);
    now += 2000;
    assert.equal(qso.waitingForReply, false, 'the next slot of mine has begun');
    qso.seq.choose('tx3'); // while tx6 is on air
    qso.onTxDone({ key: 'tx6', sent: 'CQ K1ABC FN42', slot: clock.slotIndex(), seq: qso.seq, qsoNumber: qso.seq.qsoNumber });
    assert.equal(qso.waitingForReply, false, 'the chosen message has not been sent yet');
    qso.halt();
});

/** A controller with a clock that the test sets: at(slot, seconds), hear(slot, ...texts), send() to the end of the booked message. */
function station(t, options = {}) {
    let now = EVEN_SLOT_MS;
    const clock = new SlotClock({ now: () => now });
    const transmitter = new Transmitter({ clock });
    transmitter.output = null;
    const qso = new QsoController({ clock, transmitter, ...options });
    t.after(() => qso.halt());
    qso.setStation('K1ABC', 'FN42');
    const logged = [];
    qso.addEventListener('logged', (e) => logged.push([e.detail.dxCall, e.detail.sentReport, e.detail.rcvdReport]));
    const base = EVEN_SLOT_MS / 15000;
    const at = (slot, seconds) => { now = (base + slot) * 15000 + seconds * 1000; };
    const decode = (slot, text) => ({ text, bits: transmitter.prepare(text).c77, snr: 0, slot: base + slot, freqHz: 1000 });
    const hear = (slot, ...texts) => qso.onDecodes({ slot: base + slot, decodes: texts.map((text) => decode(slot, text)) });
    const begin = () => {
        assert.ok(transmitter.current, 'booked');
        for (const type of ['ptton', 'audiostart']) transmitter.emit(type, transmitter.current);
        return transmitter.current;
    };
    const send = () => { qso.tick(); const tx = begin(); now = tx.audioEnd + 200; transmitter.finish(tx); return [tx.slot - base, tx.sent]; };
    return { qso, transmitter, clock, base, at, decode, hear, begin, send, logged };
}

/** A QSO up to my RR73, which is logged. It ends in slot 4; transmit is off. */
function loggedQso(t) {
    const s = station(t);
    s.at(-1, 5);
    s.qso.callCq({ even: true });
    s.qso.setEnabled(true);
    s.at(-1, 14.8); s.send();
    s.at(1, 14.6); s.hear(1, 'K1ABC W9XYZ EN37'); s.send();
    s.at(3, 14.6); s.hear(3, 'K1ABC W9XYZ R-08');
    assert.deepEqual(s.send(), [4, 'W9XYZ K1ABC RR73']);
    assert.deepEqual(s.logged, [['W9XYZ', '+00', '-08']]);
    return s;
}

test('a repeated RR73 that is still on air when the station calls again does not complete the new QSO', (t) => {
    const { qso, at, hear, begin, send, logged, transmitter, base } = loggedQso(t);
    at(5, 14.6); hear(5, 'K1ABC W9XYZ R-08');
    at(6, 5); qso.setEnabled(true);
    at(7, 14.8); qso.tick();
    const tx = begin();
    assert.equal(tx.key, 'tx4');
    at(8, 0.9); hear(7, 'K1ABC W9XYZ EN37'); // decoded late
    assert.equal(qso.isOfThisQso(tx), false);
    at(8, 13.3); transmitter.finish(tx);
    assert.equal(logged.length, 1);
    assert.equal(qso.state, 'report');
    assert.equal(qso.enabled, true);
    at(9, 14.6); hear(9);
    assert.deepEqual(send(), [10, 'W9XYZ K1ABC +00']);
    at(11, 14.6); hear(11, 'K1ABC W9XYZ R-11');
    send();
    assert.deepEqual(logged.at(-1), ['W9XYZ', '+00', '-11']);
    assert.equal(base % 2, 0);
});

test('R+report from the last station after Call CQ: a repeat, unless reports were exchanged again since', (t) => {
    const s = loggedQso(t);
    s.at(6, 5); s.qso.callCq({ even: true });
    s.at(7, 14.6); s.hear(7, 'K1ABC W9XYZ R-08');
    s.qso.setEnabled(true);
    assert.deepEqual(s.send(), [8, 'W9XYZ K1ABC RR73']);
    assert.equal(s.logged.length, 1);
    s.at(10, 5); s.qso.callCq({ even: true });
    s.at(11, 14.6); s.hear(11, 'K1ABC W9XYZ EN37'); // a second QSO
    s.qso.setEnabled(true);
    s.send();
    s.qso.stopQso();
    s.at(12, 14); s.qso.callCq({ even: true });
    s.at(13, 14.6); s.hear(13, 'K1ABC W9XYZ R-15');
    s.qso.setEnabled(true);
    s.send();
    assert.deepEqual(s.logged, [['W9XYZ', '+00', '-08'], ['W9XYZ', '+00', '-15']]);
});

test('changing slots: a booked message moves, and the slot of the reply to the last one is left free', (t) => {
    const { qso, at, send, transmitter, base, begin, clock } = station(t);
    at(-1, 5); qso.callCq({ even: true }); qso.setEnabled(true);
    at(-1, 14.8); qso.tick();
    const tx = begin();
    at(0, 5); qso.setTxEven(false);
    assert.equal(transmitter.current, tx, 'the one on air is finished');
    at(0, 13.3); transmitter.finish(tx);
    assert.equal(qso.nextTxTime, clock.slotStart(base + 3));
    at(0, 14.8); qso.tick();
    assert.equal(transmitter.current, null);
    at(1, 0.5); qso.tick();
    assert.equal(transmitter.current, null, 'not late in that slot either');
    at(2, 14.8);
    assert.deepEqual(send(), [3, 'CQ K1ABC FN42']);
    at(4, 14.8); qso.tick();
    assert.equal(transmitter.current.slot, base + 5);
    qso.setTxEven(true);
    assert.equal(transmitter.current, null, 'booked for a slot that is no longer mine');
    at(5, 14.8);
    assert.deepEqual(send(), [6, 'CQ K1ABC FN42']);
});

test('pausing CQ on an occupied frequency stops a CQ that is already on air', (t) => {
    const { qso, at, hear, send, transmitter, begin } = station(t, { receiving: () => true, occupiedIn: () => true });
    qso.listenBetweenCqs = qso.pauseCqIfOccupied = true;
    at(-1, 5); qso.callCq({ even: true }); qso.setEnabled(true);
    for (let slot = 0; slot < 10; slot += 2) { at(slot - 1, 14.8); send(); }
    at(10, 14.6); // slot 10 has no CQ; its decodes arrive after the next CQ has begun
    at(11, 14.8); qso.tick();
    begin();
    at(12, 0.9); hear(10);
    assert.equal(qso.cqPaused, true);
    assert.equal(transmitter.current, null);
});

test('changing slots during CQ listening: the slot without a CQ, now one of the others, does not pause CQ', (t) => {
    const { qso, at, hear, send } = station(t, { receiving: () => true, occupiedIn: () => true });
    qso.listenBetweenCqs = qso.pauseCqIfOccupied = true;
    at(-1, 5); qso.callCq({ even: true }); qso.setEnabled(true);
    for (let slot = 0; slot < 10; slot += 2) { at(slot - 1, 14.8); send(); }
    at(9, 5); qso.setTxEven(false);
    at(10, 14.6); hear(10);
    assert.deepEqual([qso.cqPaused, qso.enabled], [false, true]);
    assert.deepEqual(send(), [11, 'CQ K1ABC FN42']);
});

test('a message that could not be keyed was not on air: RR73 after it does not log the QSO', (t) => {
    const { qso, at, hear, decode, send, transmitter, logged } = station(t);
    at(-1, 5); qso.answer(decode(-1, 'CQ W9XYZ EN37')); qso.setEnabled(true);
    at(-1, 14.8); send();
    at(1, 14.6); hear(1, 'K1ABC W9XYZ -05');
    qso.tick();
    transmitter.emit('ptton', transmitter.current);
    qso.halt(); // as after "PTT failed"
    at(3, 14.6); hear(3, 'K1ABC W9XYZ RR73');
    assert.deepEqual(logged, []);
});

test('R+report from a station whose QSO was abandoned: the log has the report and grid of that QSO', (t) => {
    for (const reply of ['CQ', 'Answer']) {
        const { qso, at, hear, decode, send, logged } = station(t);
        at(-1, 5); qso.callCq({ even: true }); qso.setEnabled(true);
        at(-1, 14.8); send();
        at(1, 14.6);
        const heard = (slot, text, snr) => ({ ...decode(slot, text), snr });
        qso.onDecodes({ slot: decode(1, 'CQ W9XYZ').slot, decodes: [heard(1, 'K1ABC W9XYZ EN37', -15)] });
        assert.deepEqual(send(), [2, 'W9XYZ K1ABC -15']);
        at(2, 14); qso.stopQso();
        if (reply === 'CQ') {
            qso.callCq({ even: true });
            at(3, 14.6); hear(3, 'K1ABC W9XYZ R-05');
        } else {
            at(3, 14.6); qso.answer(decode(3, 'K1ABC W9XYZ R-05'));
        }
        qso.setEnabled(true);
        assert.deepEqual(send(), [4, 'W9XYZ K1ABC RR73']);
        assert.deepEqual(logged, [['W9XYZ', '-15', '-05']], reply);
        assert.equal(qso.seq.completed.dxGrid, 'EN37');
    }
});
