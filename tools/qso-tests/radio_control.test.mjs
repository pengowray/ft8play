// node --test "tools/qso-tests/*.test.mjs"
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { RadioControl } from '../../docs/qso/radio/radio_control.js';
import { SerialLink } from '../../docs/qso/radio/serial_link.js';
import { FakeKenwoodPort } from '../../docs/qso/radio/fake_kenwood.js';
import { perfToDeviceTime } from '../../docs/qso/slot_clock.js';

/** RadioControl connected to a pretend radio that was in the given state. */
async function connected(state = {}) {
    const port = Object.assign(new FakeKenwoodPort({ firmware: '1_00_027' }), state);
    const radio = new RadioControl({ fake: true });
    radio.openPort = async () => port;
    await radio.connect('cat');
    return { port, radio };
}

test('connecting to a radio that is transmitting switches it to receive', async () => {
    const { port, radio } = await connected({ tx: true });
    assert.equal(port.tx, false);
    assert.equal(port.log[1], 'RX;');
    assert.ok(radio.isQmx);
    assert.equal(port.mode, 6);
    port.tx = true; // as if an earlier RX; had not arrived
    await radio.disconnect();
    assert.equal(port.tx, false);
});

test('VFO B or split: shows the frequency in use, and refuses to transmit', async () => {
    const { port, radio } = await connected();
    port.vfoB = true;
    await radio.refresh();
    await assert.rejects(radio.ptt(true), /VFO B or in split/);
    assert.equal(port.tx, false);
    assert.equal(radio.pttOn, false);
    port.vfoB = false;
    await radio.refresh();
    await radio.ptt(true);
    await new Promise((r) => setTimeout(r, 10));
    assert.equal(port.tx, true);
    await radio.disconnect();
    assert.equal(port.tx, false);
});

test('a QMX is told to stop transmitting by itself if commands stop, after longer than one message', async () => {
    const { port, radio } = await connected();
    assert.equal(port.timeoutOn, true);
    assert.ok(port.timeoutS > 14 && port.timeoutS <= 30);
    await radio.disconnect();
});

test('connecting, and choosing a dial frequency, switch the radio to VFO A without split', async () => {
    for (const state of [{ vfoB: true }, { split: true }]) {
        const { port, radio } = await connected(state);
        assert.deepEqual([port.vfoB, port.split, radio.radio.otherVfo], [false, false, false]);
        Object.assign(port, state); // changed on the radio
        await radio.refresh();
        assert.equal(radio.radio.otherVfo, true);
        await radio.setFrequency(14074000);
        assert.deepEqual([port.vfoB, port.split, radio.radio.otherVfo], [false, false, false]);
        assert.equal(radio.frequency, 14074000);
        await radio.disconnect();
    }
    const { port, radio } = await connected();
    assert.ok(!port.log.includes('FR0;'), 'nothing is sent to a radio that is on VFO A already');
    await radio.disconnect();
});

test('losing the connection during a transmission warns that the radio may still be transmitting', async () => {
    const cases = [
        ['receiving', false, async () => {}],
        ['transmitting', true, (radio) => radio.ptt(true)],
        // The page notices the lost sound card first, and halts.
        ['halted just before', true, async (radio) => { await radio.ptt(true); await radio.ptt(false); }],
        ['stopped long before', false, async (radio) => { await radio.ptt(true); await radio.ptt(false); radio.keyedUntil -= 1000; }],
    ];
    for (const [name, warns, before] of cases) {
        const { port, radio } = await connected();
        const faults = [];
        radio.addEventListener('fault', (e) => faults.push(e.detail.message));
        await before(radio);
        port.closeReadable();
        await new Promise((r) => setTimeout(r, 50));
        assert.equal(radio.connected, false, name);
        assert.equal(/may still be transmitting/.test(radio.error), warns, name);
        assert.deepEqual(faults, [radio.error], name);
    }
});

test('after a failed write, the next command goes out on the port\'s new stream', async () => {
    const sent = [];
    const stream = (fail) => new WritableStream({ write(bytes) { if (fail) throw new Error('write failed'); sent.push(new TextDecoder().decode(bytes)); } });
    const port = { readable: new ReadableStream(), writable: stream(true) };
    const link = new SerialLink(port);
    await assert.rejects(link.send('RX;'), /write failed/);
    port.writable = stream(false);
    await link.send('RX;');
    assert.deepEqual(sent, ['RX;']);
    await link.close();
});

test('audio times follow the device clock when it is set', (t) => {
    const perf = performance.now();
    const before = perfToDeviceTime(perf);
    const { now } = Date;
    t.after(() => { Date.now = now; });
    Date.now = () => now() + 5000;
    assert.ok(Math.abs(perfToDeviceTime(perf) - before - 5000) < 25);
});
