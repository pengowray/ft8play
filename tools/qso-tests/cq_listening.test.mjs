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
    prepare(text) { return { text, sent: text }; }
    async schedule(prepared, { slot, freqHz }) { this.current = { ...prepared, slot, freqHz, slotStart: slot * 15000 }; }
    emit(type, detail) { this.dispatchEvent(new CustomEvent(type, { detail })); }
    end(halted) { const tx = this.current; this.current = null; if (tx) this.emit('done', { ...tx, halted }); }
    halt() { this.end(true); }
}

function setUp({ listen = true, receiving = () => true } = {}) {
    let now = 0;
    const clock = new SlotClock({ now: () => now });
    const tx = new StubTransmitter();
    const qso = new QsoController({ clock, transmitter: tx, receiving });
    qso.listenBetweenCqs = listen;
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

test('Halt TX, and choosing a message, start the count again', async () => {
    const { qso, runSlot } = setUp();
    qso.callCq({ even: true });
    for (let slot = 2; slot <= 10; slot++) await runSlot(slot);
    await runSlot(11, { during: () => qso.choose('tx6') });
    assert.equal(await runSlot(12), 'CQ K1ABC FN42');
    qso.halt();
    assert.equal(qso.cqsInARow, 0);
    assert.equal(qso.listenSlot, null);
});
