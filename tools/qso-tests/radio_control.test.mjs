// node --test "tools/qso-tests/*.test.mjs"
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { RadioControl } from '../../docs/qso/radio/radio_control.js';
import { SerialLink } from '../../docs/qso/radio/serial_link.js';
import { FakeKenwoodPort } from '../../docs/qso/radio/fake_kenwood.js';
import { perfToDeviceTime } from '../../docs/qso/slot_clock.js';

/** RadioControl connected to a pretend radio that was in the given state. */
async function connected(state = {}, store = null) {
    const port = Object.assign(new FakeKenwoodPort({ firmware: '1_00_027' }), state);
    const radio = new RadioControl({ fake: true, store });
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

test('while connected, a QMX stops transmitting by itself if commands stop, and VOX and IQ mode are off', async () => {
    const before = { Q3: '1', QB: '0', QC: '120', Q9: '1' };
    const { port, radio } = await connected({ settings: { ...before } });
    assert.deepEqual(port.settings, { Q3: '0', QB: '1', QC: '20', Q9: '0' });
    await radio.ptt(true);
    await radio.disconnect();
    assert.deepEqual(port.settings, before);
    assert.ok(port.log.lastIndexOf('RX;') < port.log.indexOf('QB0;'), 'the timeout is turned off after the radio stops transmitting');

    const same = await connected({ settings: { Q3: '0', QB: '1', QC: '20', Q9: '0' } });
    await same.radio.disconnect();
    assert.ok(!same.port.log.some((c) => /^Q.\d/.test(c)), 'nothing is set if the settings are right already');
});

test('enabling transmit switches a radio in split to VFO A, on the same dial frequency', async () => {
    const { port, radio } = await connected();
    port.split = true;
    await radio.prepareTransmit(); // no refresh() since the change
    assert.equal(port.split, false);
    await radio.ptt(true);
    port.vfoB = true;
    await radio.prepareTransmit();
    assert.equal(port.vfoB, true, 'nothing is sent during a transmission');
    await radio.disconnect();
});

test('enabling transmit on VFO B stays on the frequency in use', async () => {
    const { port, radio } = await connected();
    Object.assign(port, { vfoB: true, vfoAHz: 7074000, vfoBHz: 14074000 });
    await radio.prepareTransmit();
    assert.equal(radio.frequency, 14074000);
    await radio.ptt(true);
    await new Promise((r) => setTimeout(r, 10));
    assert.deepEqual([port.tx, port.vfoB, port.frequency], [true, false, 14074000]);
    await radio.disconnect();
});

test('in split, the dial frequency is the one of VFO A, and enabling transmit keeps it', async () => {
    const { port, radio } = await connected({ split: true, vfoAHz: 14074000, vfoBHz: 21094600 });
    assert.equal(radio.frequency, 14074000, 'after connecting');
    port.split = true;
    await radio.refresh();
    assert.equal(radio.frequency, 14074000, 'while in split');
    await radio.prepareTransmit();
    assert.deepEqual([port.split, port.vfoAHz, radio.frequency], [false, 14074000, 14074000]);
    await radio.disconnect();
});

test('the QMX\'s own settings are restored after a lost connection or a closed page', async () => {
    const before = { Q3: '1', QB: '0', QC: '120', Q9: '1' };
    const saved = {};
    const store = { get: (key) => saved[key] ?? '', set: (key, value) => { saved[key] = value; } };
    const first = await connected({ settings: { ...before } }, store);
    first.port.closeReadable();
    await new Promise((r) => setTimeout(r, 50));
    assert.equal(first.radio.connected, false);
    const second = await connected({ settings: first.port.settings }, store);
    assert.deepEqual(second.port.settings, { Q3: '0', QB: '1', QC: '20', Q9: '0' });
    await second.radio.disconnect();
    assert.deepEqual(second.port.settings, before);

    // Restored once only: these are now the QMX's own settings.
    const own = { Q3: '0', QB: '1', QC: '20', Q9: '0' };
    const third = await connected({ settings: { ...own } }, store);
    await third.radio.disconnect();
    assert.deepEqual(third.port.settings, own);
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

test('a radio that stays on its frequency when told to change band: \'refused\', also after a transmission', async () => {
    const { port, radio } = await connected();
    port.maxHz = 30e6;
    const refused = [], shown = [];
    radio.addEventListener('refused', (e) => refused.push([e.detail.hz, radio.frequency]));
    radio.addEventListener('change', () => { if (radio.frequency === radio.targetHz) shown.push(radio.frequency); });
    assert.equal(await radio.setFrequency(7074000), 7074000);
    assert.deepEqual(refused, []);
    assert.equal(await radio.setFrequency(432174000), 7074000);
    assert.deepEqual(refused, [[432174000, 7074000]]);
    await radio.ptt(true);
    await radio.setFrequency(50313000);
    assert.equal(refused.length, 1, 'not tuned yet');
    await radio.ptt(false);
    assert.deepEqual(refused[1], [50313000, 7074000]);
    // Another choice while the first is being checked: only the last one counts.
    const first = radio.setFrequency(144174000);
    await radio.setFrequency(14074000);
    await first;
    assert.equal(refused.length, 2);
    assert.equal(radio.frequency, 14074000);
    await radio.disconnect();
});

test('a radio that gives its old frequency just after it was tuned has not refused', async () => {
    const { port, radio } = await connected();
    const refused = [];
    radio.addEventListener('refused', (e) => refused.push(e.detail.hz));
    const { handle } = port;
    port.handle = function (cmd) {
        const old = this.vfoAHz;
        const reply = handle.call(this, cmd);
        if (/^FA\d/.test(cmd)) { const hz = this.vfoAHz; this.vfoAHz = old; setTimeout(() => { this.vfoAHz = hz; }, 100); }
        return reply;
    };
    assert.equal(await radio.setFrequency(21074000), 21074000);
    assert.deepEqual(refused, []);
    await radio.disconnect();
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

test('a frequency chosen after a transmission replaces one chosen during it', async () => {
    const { port, radio } = await connected();
    await radio.setFrequency(14074000);
    await radio.ptt(true);
    await radio.setFrequency(7074000);
    assert.deepEqual([radio.frequency, radio.targetHz], [14074000, 7074000], 'tuned when the transmission ends');
    const unkeyed = radio.ptt(false);
    await radio.setFrequency(14074000);
    await unkeyed;
    assert.deepEqual([radio.frequency, radio.targetHz], [14074000, 14074000]);
    assert.equal(port.log.filter((c) => c.startsWith('FA') && c.includes('7074000') && !c.includes('14074000')).length, 0);
    // Without another choice, it is used.
    await radio.ptt(true);
    await radio.setFrequency(7074000);
    await radio.ptt(false);
    assert.deepEqual([radio.frequency, radio.targetHz], [7074000, 7074000]);
    await radio.disconnect();
});
