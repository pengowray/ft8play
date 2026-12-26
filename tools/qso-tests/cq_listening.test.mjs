// Leaving out a CQ now and then, to receive on my transmit frequency.
import test from 'node:test';
import assert from 'node:assert/strict';
import { SlotClock } from '../../docs/qso/slot_clock.js';
import { QsoController } from '../../docs/qso/qso_controller.js';
import { PackJT77, fmtmsg, genft8Message } from '../../docs/wsjtx/packjt77.js';

// A decode as the receive pipeline gives it: text unpacked by the WSJT-X port, plus bits.
const packer = new PackJT77();
function decode(text, snr = -10) {
    const r = genft8Message(packer, fmtmsg(text.padEnd(37)));
    return { text: r.msgsent, bits: r.c77, snr };
}

/** A transmitter that only keeps track of what is booked. */
class StubTransmitter extends EventTarget {
    current = null;
    prepare(text) { return { text, sent: text, c77: decode(text).bits }; }
    async schedule(prepared, { slot, freqHz }) { this.current = { ...prepared, slot, freqHz, slotStart: slot * 15000 }; }
    emit(type, detail) { this.dispatchEvent(new CustomEvent(type, { detail })); }
    end(halted) { const tx = this.current; this.current = null; if (tx) this.emit('done', { ...tx, halted }); }
    halt() { this.end(true); }
}

function setUp({ listen = true, receiving = () => true, pause = false, occupiedIn } = {}) {
    let now = 0;
    const clock = new SlotClock({ now: () => now });
    const tx = new StubTransmitter();
    const qso = new QsoController({ clock, transmitter: tx, receiving, occupiedIn });
    qso.listenBetweenCqs = listen;
    qso.pauseCqIfOccupied = pause;
    qso.setStation('K1ABC', 'FN42');
    /** Runs one slot, as on the page: tick 10 times a second, decodes at 14.4 s. Returns what is sent. */
    const runSlot = async (slot, { decodes = [], during } = {}) => {
        let sent = null;
        for (let ms = 0; ms < 15000; ms += 100) {
            now = slot * 15000 + ms;
            if (ms === 0 && tx.current?.slot === slot) { sent = tx.current.text; tx.emit('ptton', tx.current); }
            if (ms === 5000) during?.();
            if (ms === 13200 && tx.current?.slot === slot) tx.end(false);
            if (ms === 14400) qso.onDecodes({ slot, decodes });
            qso.tick();
            await null;
        }
        return sent;
    };
    now = 1 * 15000 + 10000; // in odd slot 1
    qso.setEnabled(true);
    return { qso, runSlot };
}

/** What is sent in even slots 2, 4, ...: '1' a CQ, '0' nothing. */
async function pattern(count, options) {
    const { qso, runSlot } = setUp(options);
    qso.callCq({ even: true });
    let sent = '';
    for (let slot = 2; slot < 2 + count * 2; slot++) {
        const text = await runSlot(slot);
        if (slot % 2 === 0) sent += text ? '1' : '0'; else assert.equal(text, null);
    }
    return sent;
}

test('one CQ is left out after every 5, and calling stops after 12 CQs', async () => {
    assert.equal(await pattern(16), '1111101111101100');
});

test('no CQ is left out with the setting off, or when not receiving', async () => {
    assert.equal(await pattern(14, { listen: false }), '11111111111100');
    assert.equal(await pattern(14, { receiving: () => false }), '11111111111100');
});

test('the status and the time of the next CQ, before, in and after the slot without one', async () => {
    const { qso, runSlot } = setUp();
    qso.callCq({ even: true });
    for (let slot = 2; slot <= 10; slot++) await runSlot(slot, { during: () => assert.equal(qso.listening, false) });
    for (const slot of [11, 12]) {
        await runSlot(slot, { during: () => { assert.equal(qso.listening, true); assert.equal(qso.nextTxTime, 14 * 15000); } });
    }
    await runSlot(13, { during: () => { assert.equal(qso.listening, false); assert.equal(qso.nextTxTime, 14 * 15000); } });
    assert.equal(await runSlot(14), 'CQ K1ABC FN42');
});

test('a reply to the fifth CQ is answered in the slot that would have been without a CQ', async () => {
    const { qso, runSlot } = setUp();
    qso.callCq({ even: true });
    for (let slot = 2; slot <= 10; slot++) await runSlot(slot);
    await runSlot(11, { decodes: [decode('K1ABC W9XYZ EN37', -5)] });
    assert.equal(qso.listening, false);
    assert.equal(await runSlot(12), 'W9XYZ K1ABC -05');
});

test('Halt TX starts the count again', async () => {
    const { qso, runSlot } = setUp();
    qso.callCq({ even: true });
    for (let slot = 2; slot <= 10; slot++) await runSlot(slot);
    await runSlot(11, { during: () => { qso.halt(); qso.setEnabled(true); } });
    assert.equal(await runSlot(12), 'CQ K1ABC FN42');
    qso.halt();
    assert.equal(qso.cqsInARow, 0);
    assert.equal(qso.listenSlot, null);
});

// Slots 12 and 24 are the ones without a CQ.
async function callUntilPaused(options) {
    const { qso, runSlot } = setUp({ pause: true, occupiedIn: () => true, ...options });
    qso.callCq({ even: true });
    const sent = [];
    const run = async (from, to) => {
        sent.length = 0;
        for (let slot = from; slot <= to; slot++) if (await runSlot(slot)) sent.push(slot);
        return [...sent];
    };
    assert.deepEqual(await run(2, 16), [2, 4, 6, 8, 10]);
    assert.equal(qso.cqPaused, true);
    assert.equal(qso.enabled, false);
    return { qso, run, runSlot };
}

test('CQ is paused if my frequency is occupied; going on there, it is not paused again', async () => {
    const { qso, run } = await callUntilPaused();
    qso.setEnabled(true);
    assert.equal(qso.cqPaused, false);
    assert.deepEqual(await run(17, 31), [18, 20, 22, 24, 26, 30]);
    assert.equal(qso.cqPaused, false);
});

test('paused, then on another frequency: CQ is paused only if that one is occupied too', async () => {
    let occupied = true;
    const { qso, run } = await callUntilPaused({ occupiedIn: () => occupied });
    qso.setTxFreq(2000);
    assert.equal(qso.cqPaused, false);
    assert.equal(qso.enabled, false);
    qso.setEnabled(true);
    occupied = false;
    assert.deepEqual(await run(17, 31), [18, 20, 22, 24, 26, 30]);
    occupied = true;
    qso.stopQso();
    qso.callCq({ even: true });
    qso.setEnabled(true);
    assert.deepEqual(await run(32, 48), [32, 34, 36, 38, 40]);
    assert.equal(qso.cqPaused, true);
});

test('paused, then a station answers my CQ: no longer paused, and still off', async () => {
    const { qso, runSlot } = await callUntilPaused();
    await runSlot(17, { decodes: [decode('K1ABC W9XYZ EN37', -5)] });
    assert.equal(qso.cqPaused, false);
    assert.equal(qso.enabled, false);
});

test('not paused: option off, listening off, or only occupied in other slots', async () => {
    const never = async (options, expected) => {
        const { qso, runSlot } = setUp({ pause: true, occupiedIn: () => true, ...options });
        qso.callCq({ even: true });
        const sent = [];
        for (let slot = 2; slot <= 16; slot++) if (await runSlot(slot)) sent.push(slot);
        assert.deepEqual(sent, expected);
        assert.equal(qso.cqPaused, false);
    };
    await never({ pause: false }, [2, 4, 6, 8, 10, 14, 16]);
    await never({ listen: false }, [2, 4, 6, 8, 10, 12, 14, 16]);
    await never({ occupiedIn: (slot) => slot !== 12 }, [2, 4, 6, 8, 10, 14, 16]);
});

test('occupied, but the fifth CQ was answered: the QSO goes on', async () => {
    const { qso, runSlot } = setUp({ pause: true, occupiedIn: () => true });
    qso.callCq({ even: true });
    for (let slot = 2; slot <= 10; slot++) await runSlot(slot);
    await runSlot(11, { decodes: [decode('K1ABC W9XYZ EN37', -5)] });
    assert.equal(await runSlot(12), 'W9XYZ K1ABC -05');
    assert.equal(qso.enabled, true);
});
