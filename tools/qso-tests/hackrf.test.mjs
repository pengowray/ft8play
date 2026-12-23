// HackRF over WebUSB, with a pretend device.
import test from 'node:test';
import assert from 'node:assert/strict';
import { SlotClock } from '../../docs/qso/slot_clock.js';
import { Transmitter } from '../../docs/qso/tx.js';
import { HackRf, Ft8Iq, SAMPLE_RATE, OFFSET_HZ } from '../../docs/qso/radio/hackrf.js';
import { HackRfOutput } from '../../docs/qso/radio/hackrf_output.js';
import { HackRfSource } from '../../docs/qso/sources/hackrf.js';
import { FakeHackRfDevice } from '../../docs/qso/sources/fake_hackrf.js';
import { IqToUsbAudio } from '../../docs/qso/dsp/iq_to_audio.js';
import { loadFt8libModule, FT8Receiver } from '../../docs/ft8_rx.js';
import { wsjtxDecode } from '../../docs/wsjtx/wsjtx_engine.js';

const DIAL = 14074000;
const wait = (ms) => new Promise((r) => { setTimeout(r, ms); });
const until = async (fn, what) => { for (let i = 0; !fn(); i++) { assert.ok(i < 400, `waiting for ${what}`); await wait(5); } };

/** A receiving HackRfSource with a pretend device, and its transmit output. */
async function receiving(t, options = {}) {
    const clock = new SlotClock();
    const device = new FakeHackRfDevice({ clock, ...options });
    const audio = [];
    const source = new HackRfSource({
        clock, hackrf: new HackRf(device), dialHz: DIAL, gainDb: 40,
        onAudio: (samples, start) => audio.push({ samples, start }),
    });
    const errors = [];
    source.hackrf.onError = (err) => errors.push(err);
    await source.start();
    t.after(() => source.stop().catch(() => {}));
    const output = new HackRfOutput();
    output.source = source;
    return { clock, device, source, audio, errors, output };
}

const { tones } = new Transmitter({ clock: new SlotClock() }).prepare('CQ K1ABC FN42');
const booking = (inMs = 500) => ({ tones, freqHz: 1500, symbolSeconds: 0.16, startsAt: Date.now() + inMs });

test('opening the HackRF stops it if it was transmitting, and keeps the amplifier and antenna power off', async (t) => {
    const { device } = await receiving(t, { mode: 2 });
    assert.equal(device.log[0], 'mode 0');
    assert.ok(device.log.includes('6 2400000 1') && device.log.includes('7 1750000'), 'sample rate and filter');
    assert.ok(device.log.includes('17 0') && device.log.includes('23 0'), 'amplifier and antenna power');
    assert.equal(device.hz, DIAL + OFFSET_HZ);
    assert.equal(device.mode, 1);
    assert.deepEqual([device.gains[19], device.gains[20]], [24, 16]);
});

test('received samples become audio at 12 kHz, with the time they were received', async (t) => {
    t.mock.timers.enable({ apis: ['Date'], now: 1e12 });
    const audio = [];
    const source = new HackRfSource({
        clock: new SlotClock(), hackrf: { receive() {} }, dialHz: DIAL, gainDb: 40,
        onAudio: (samples, start) => audio.push({ samples, start }),
    });
    await source.receive();
    // A tone 1000 Hz above the dial frequency begins 100 ms after the first sample.
    const n = 120000, begins = 240000; // samples; 50 ms in each block
    for (let block = 0; block < 6; block++) {
        const iq = new Int8Array(2 * n);
        for (let i = 0; i < n; i++) {
            const at = block * n + i;
            if (at < begins) continue;
            const phase = 2 * Math.PI * (1000 - OFFSET_HZ) * at / SAMPLE_RATE;
            iq[2 * i] = 64 * Math.cos(phase);
            iq[2 * i + 1] = 64 * Math.sin(phase);
        }
        t.mock.timers.tick(50);
        source.convert(iq);
    }
    assert.ok(Math.abs(source.level + 6) < 0.2, `level ${source.level}`);
    const all = audio.flatMap((a) => [...a.samples]);
    assert.equal(all.length, 3600);
    const time = (i) => audio[0].start - 1e12 + i / 12;
    const peak = Math.max(...all.slice(2400).map(Math.abs));
    const first = all.findIndex((v) => Math.abs(v) > peak / 2);
    assert.ok(Math.abs(time(first) - 100) < 2, `the tone begins at ${time(first)} ms`);
    let crossings = 0;
    for (let i = 2401; i < 3600; i++) if (all[i - 1] < 0 && all[i] >= 0) crossings++;
    assert.ok(Math.abs(crossings - 100) <= 1, `${crossings} cycles in 0.1 s`);
});

test('a transmitted message decodes at its frequency and time', async (t) => {
    const { device, output, source } = await receiving(t, { paced: false });
    output.confirm(true);
    output.book(booking(500));
    await output.ptt(true);
    assert.equal(device.mode, 2);
    assert.equal(device.hz, DIAL + OFFSET_HZ);
    const n = Math.round((0.5 + 79 * 0.16) * SAMPLE_RATE * 2 / 65536);
    await until(() => device.sent.length >= n - 1, 'the whole message');
    const { sent } = device;

    const converter = new IqToUsbAudio({ inputRate: SAMPLE_RATE, offsetHz: OFFSET_HZ });
    const rx = new FT8Receiver(await loadFt8libModule(), { sampleRate: 12000 });
    const silence = new Int8Array(65536);
    const all = [];
    for (let i = 0; i < Math.ceil(15 * SAMPLE_RATE * 2 / 65536); i++) all.push(...converter.processI8(sent[i] ?? silence));
    // Some noise, because the decoder compares signals with it.
    let seed = 1;
    const noise = () => { seed = (Math.imul(seed, 1103515245) + 12345) >>> 0; return seed / 2 ** 32 - 0.5; };
    const audio = Float32Array.from(all, (v) => v * 0.1 + 0.01 * noise());
    for (let i = 0; i + rx.blockSize <= audio.length; i += rx.blockSize) rx.feed(audio.subarray(i, i + rx.blockSize));
    const decodes = rx.decode();
    assert.deepEqual(decodes.map((d) => wsjtxDecode(d.bits).msg), ['CQ K1ABC FN42']);
    assert.ok(Math.abs(decodes[0].freqHz - 1500) < 4, `${decodes[0].freqHz} Hz`);

    await output.ptt(false);
    assert.equal(device.mode, 1, 'receiving again');
    assert.equal(source.transmitting, false);
    assert.ok(sent.slice(-1)[0].every((v) => v === 0), 'silence at the end');
});

test('stopping a transmission early drops the samples that are waiting', async (t) => {
    const { device, output, audio, errors } = await receiving(t);
    output.confirm(true);
    output.book(booking(0));
    await output.ptt(true);
    await until(() => device.sent.length >= 3, 'samples');
    await output.ptt(false);
    assert.equal(device.mode, 1);
    const before = audio.length;
    await until(() => audio.length > before + 2, 'audio after the transmission');
    const { transmissions } = device;
    await wait(100);
    assert.equal(device.transmissions, transmissions);
    // The next one starts with its own silence, not with what was left of this one.
    output.book(booking(2000));
    await output.ptt(true);
    await until(() => device.sent.length >= 2, 'the next transmission');
    assert.ok(device.sent[0].every((v) => v === 0));
    await output.ptt(false);
    assert.deepEqual(errors, []);
});

test('a transmission stopped while it is starting never goes into transmit mode', async (t) => {
    const { device, output } = await receiving(t);
    output.confirm(true);
    output.book(booking());
    const starting = output.ptt(true);
    await output.ptt(false);
    await starting;
    assert.equal(device.transmissions, 0);
    assert.equal(device.mode, 1);
});

test('transmitting needs a confirmed load or filter, for the band in use', async (t) => {
    const { device, output, source } = await receiving(t);
    output.book(booking());
    await assert.rejects(output.ptt(true), /not ready to transmit \(load\)/);
    output.confirm(true);
    assert.equal(output.blocker, null);
    await source.setDial(7074000);
    output.tuned();
    assert.equal(output.blocker, 'load', 'a filter for 20 m is not one for 40 m');
    await assert.rejects(output.ptt(true), /not ready to transmit \(load\)/);
    await source.setDial(DIAL);
    output.tuned();
    assert.equal(output.blocker, 'load', 'back on 20 m, something else may be connected');
    await source.setDial(27e6);
    assert.equal(output.blocker, 'band');
    output.source = null;
    assert.equal(output.blocker, 'stopped', 'disconnected');
    assert.equal(device.transmissions, 0);
});

test('a new dial frequency chosen during a transmission applies after it', async (t) => {
    const { device, output, source } = await receiving(t);
    output.confirm(true);
    output.book(booking());
    await output.ptt(true);
    await source.setDial(14080000);
    assert.equal(device.hz, DIAL + OFFSET_HZ);
    assert.equal(device.mode, 2);
    await output.ptt(false);
    assert.equal(device.hz, 14080000 + OFFSET_HZ);
});

test('a stopped transmission is not sent later when releasing the interface does not cancel transfers', async (t) => {
    const { device, output, audio, errors } = await receiving(t, { releaseCancels: false });
    output.confirm(true);
    output.book(booking(0));
    await output.ptt(true);
    await until(() => device.sent.length >= 3, 'samples');
    await output.ptt(false);
    const before = audio.length;
    await until(() => audio.length > before, 'audio after the transmission');
    output.book(booking(2000));
    await output.ptt(true);
    await until(() => device.sent.length >= 2, 'the next transmission');
    assert.ok(device.sent.slice(0, 2).every((block) => block.every((v) => v === 0)), 'silence first');
    await output.ptt(false);
    assert.deepEqual(errors, []);
});

test('firmware that repeats the last samples can receive but not transmit', async (t) => {
    const { device, output, audio } = await receiving(t, { version: [1, 0, 4] });
    assert.ok(!device.log.includes('read 61'), 'the buffer size is only known to newer firmware');
    await until(() => audio.length, 'audio');
    output.confirm(true);
    assert.equal(output.blocker, 'firmware');
    output.book(booking());
    await assert.rejects(output.ptt(true));
    assert.equal(device.transmissions, 0);
    const newer = await receiving(t);
    assert.ok(newer.device.log.includes('read 61'));
});

test('gains can be changed at any time', async (t) => {
    const { device, output, source } = await receiving(t);
    output.confirm(true);
    output.book(booking());
    const starting = output.ptt(true);
    const gains = [];
    for (let i = 0; i < 12; i++) { gains.push(source.setGain(60), output.setGain(30)); await wait(1); }
    await Promise.all([starting, ...gains]);
    assert.deepEqual([device.gains[19], device.gains[20], device.gains[21]], [32, 28, 30]);
    await output.setGain(12);
    assert.equal(device.gains[21], 12, 'during the transmission');
    await output.ptt(false);
});

test('a lost connection during a transmission is reported, and closing says that it may still be transmitting', async (t) => {
    const { device, output, source, errors } = await receiving(t);
    output.confirm(true);
    output.book(booking(0));
    await output.ptt(true);
    await until(() => device.sent.length, 'samples');
    device.fail();
    await until(() => errors.length, 'the error');
    assert.equal(errors.length, 1);
    await assert.rejects(source.stop(), /disconnected/);
    assert.equal(device.opened, false);
    // While receiving, there is nothing to warn about.
    const other = await receiving(t);
    other.device.fail();
    await other.source.stop();
});

test('closing during a transmission stops it', async (t) => {
    const { device, output, source, errors } = await receiving(t);
    output.confirm(true);
    output.book(booking(0));
    await output.ptt(true);
    await source.stop();
    assert.deepEqual(device.log.slice(-2), ['mode 0', 'close']);
    assert.equal(device.opened, false);
    assert.deepEqual(errors, []);
});

test('the browser asks for the device only when no HackRF, or more than one, was allowed before', async () => {
    const hackrf = { vendorId: 0x1d50, productId: 0x6089 }, other = { vendorId: 0x0bda, productId: 0x2838 };
    const asked = {};
    const usb = (devices) => ({ getDevices: async () => devices, requestDevice: async () => asked });
    assert.equal((await HackRf.choose(usb([other, hackrf]))).device, hackrf);
    assert.equal((await HackRf.choose(usb([other]))).device, asked);
    assert.equal((await HackRf.choose(usb([hackrf, { ...hackrf }]))).device, asked);
});

test('the IQ signal is the same whatever the block size, and never clips', () => {
    const make = (size) => {
        const wave = new Ft8Iq(tones, { f0: 1500 - OFFSET_HZ, lead: 1234 });
        const out = new Int8Array(2 * 960000);
        for (let at = 0; at < out.length; at += 2 * size) out.set(wave.block(size).subarray(0, out.length - at), at);
        return out;
    };
    const a = make(32768), b = make(1777);
    let worst = 0, peak = 0;
    for (let i = 0; i < a.length; i++) { worst = Math.max(worst, Math.abs(a[i] - b[i])); peak = Math.max(peak, Math.abs(a[i])); }
    assert.ok(worst <= 1, `differs by ${worst}`);
    assert.equal(peak, 100);
    assert.ok(a.subarray(0, 2 * 1234).every((v) => v === 0));
});
