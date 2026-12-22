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
