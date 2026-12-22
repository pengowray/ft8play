// node --test "tools/qso-tests/*.test.mjs"
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { CatStreamParser } from '../../docs/qso/radio/cat_stream.js';
import { SerialLink } from '../../docs/qso/radio/serial_link.js';
import { KenwoodRadio } from '../../docs/qso/radio/kenwood.js';
import { TrusdxStream, RX_RATE, TX_RATE } from '../../docs/qso/radio/trusdx_stream.js';
import { FakeTrusdxPort } from '../../docs/qso/radio/fake_trusdx.js';
import { RadioControl } from '../../docs/qso/radio/radio_control.js';
import { TrusdxAudioSource } from '../../docs/qso/sources/trusdx_audio.js';
import { ArrivalClock } from '../../docs/qso/dsp/arrival_clock.js';
import { Resampler } from '../../docs/qso/dsp/resample.js';
import { RxPipeline } from '../../docs/qso/rx_pipeline.js';
import { SlotClock } from '../../docs/qso/slot_clock.js';
import { bitsToTones, genFt8Wave } from '../../docs/qso/ft8_wave.js';
import { PackJT77, fmtmsg, genft8Message } from '../../docs/wsjtx/packjt77.js';
import { loadFt8libModule, FT8Receiver } from '../../docs/ft8_rx.js';

const sleep = (ms) => new Promise(r => setTimeout(r, ms));
const ascii = (s) => new TextEncoder().encode(s);
const join = (...parts) => Uint8Array.from(parts.flatMap(p => [...(typeof p === 'string' ? ascii(p) : p)]));

/** Receive audio for the fake radio: a chunk of silence every 20 ms. */
const quiet = (onBytes) => {
    const timer = setInterval(() => onBytes(new Uint8Array(156).fill(0x80)), 20);
    return () => clearInterval(timer);
};

/** Connects to a fake radio, and disconnects when the test ends, whether or not it passed. */
async function connected(t, options = {}) {
    const port = new FakeTrusdxPort({ signals: quiet, ...options });
    const link = new SerialLink(port);
    const faults = [];
    const stream = new TrusdxStream(link, { onSilent: () => faults.push('silent'), onTxRejected: () => faults.push('rejected') });
    await stream.start();
    t.after(async () => { await stream.stop(); await link.close(); });
    return { port, link, stream, faults };
}

async function decode(audio) {
    const rx = new FT8Receiver(await loadFt8libModule(), { sampleRate: 12000 });
    for (let i = 0; i + rx.blockSize <= audio.length; i += rx.blockSize) rx.feed(audio.subarray(i, i + rx.blockSize));
    return rx.decode().map(d => ({ bits: d.bits, freqHz: d.freqHz, dt: rx.dt(d) }));
}

const message = (text) => genft8Message(new PackJT77(), fmtmsg(text.padEnd(37))).c77;

test('CAT replies and audio are separated, however the bytes are split', () => {
    const bytes = join('ID020;US', [0x80, 0x41, 0x55, 0x53, 0x0d], ';FA00014074000;US', [1, 2, 255], ';?;',
        [0x81, 0x46], ';MD2;');
    for (const size of [1, 2, 3, 7, 100]) {
        const replies = [], audio = [];
        const p = new CatStreamParser({ onReply: r => replies.push(r), onAudio: b => audio.push(...b) });
        for (let i = 0; i < bytes.length; i += size) p.feed(bytes.subarray(i, i + size));
        assert.deepEqual(replies, ['ID020;', 'FA00014074000;', '?;', 'MD2;'], `chunks of ${size}`);
        assert.deepEqual(audio, [0x80, 0x41, 0x55, 0x53, 0x0d, 1, 2, 255, 0x81, 0x46], `chunks of ${size}`);
    }
});

test('CAT commands are answered while audio is arriving', async (t) => {
    const { link, stream } = await connected(t, { frequency: 7074000 });
    let bytes = 0;
    stream.onAudio = (b) => { bytes += b.length; assert.ok(b.every(v => v === 0x80), 'only samples in the audio'); };
    const radio = new KenwoodRadio(link);
    await radio.connect({ model: '(tr)uSDX' });
    assert.equal(radio.frequency, 7074000);
    assert.equal(await radio.setFrequency(14074000), 14074000);
    await sleep(100);
    assert.ok(bytes > 0);
});

test('arrival times: late chunks are ignored, dropped samples and pauses are followed', () => {
    const rate = 7812.5, n = 625, chunkMs = n / rate * 1000; // 80 ms
    const clock = new ArrivalClock(rate);
    let t = 1000;
    const errors = [];
    const late = [0, 12, 3, 40, 7, 90, 1, 20];
    for (let i = 0; i < 200; i++) { t += chunkMs; errors.push(clock.add(n, t + late[i % 8]) - (t - chunkMs)); }
    assert.ok(errors.slice(8).every(e => e >= 0 && e <= 25), `late by at most 25 ms: ${Math.max(...errors.slice(8))}`);
    // The radio drops 60 ms of samples: after a few seconds the times are right again.
    t += 60;
    for (let i = 0; i < 100; i++) t += chunkMs, errors.push(clock.add(n, t) - (t - chunkMs));
    assert.ok(Math.abs(errors.at(-1)) <= 25, `${errors.at(-1)}`);
    // A 13 s pause (a transmission): right from the first chunk.
    t += 13000 + chunkMs;
    assert.ok(Math.abs(clock.add(n, t) - (t - chunkMs)) < 1);
    // A sample rate 0.2 % below nominal doesn't add up to a growing error.
    const slow = new ArrivalClock(rate);
    let worst = 0, u = 0;
    for (let i = 0; i < 3000; i++) { u += chunkMs * 1.002; worst = Math.max(worst, Math.abs(slow.add(n, u) - (u - chunkMs))); }
    assert.ok(worst < 40, `${worst} ms`);
});

test('a time that steps back just after a slot starts stays in that slot', () => {
    const clock = new SlotClock({ now: () => 0 });
    const pipeline = new RxPipeline({ clock });
    pipeline.worker = { postMessage() {} };
    const slots = [];
    pipeline.addEventListener('slot', (e) => slots.push(e.detail.slot));
    const start = clock.slotStart(100);
    pipeline.pushAudio(new Float32Array(1200), start - 50);
    pipeline.pushAudio(new Float32Array(1200), start - 10);
    assert.deepEqual(slots, [99, 100]);
});

test('(tr)uSDX receive audio decodes with the right text, frequency and DT', async () => {
    const c77 = message('CQ K1ABC FN42');
    const wave = genFt8Wave(bitsToTones(c77), { sampleRate: RX_RATE, f0: 1500, amplitude: 0.1 });
    const bytes = new Uint8Array(Math.round(15 * RX_RATE)).fill(0x84); // with a constant offset
    const at = Math.round(0.5 * RX_RATE);
    for (let i = 0; i < wave.length; i++) bytes[at + i] = Math.round(0x84 + 128 * wave[i]);
    const clock = new SlotClock({ now: () => 0 });
    const audio = new Float32Array(15 * 12000);
    const source = new TrusdxAudioSource({
        clock, stream: {},
        onAudio: (samples, time) => {
            const from = Math.round(time * 12);
            samples.forEach((v, i) => { if (from + i >= 0 && from + i < audio.length) audio[from + i] = v; });
        },
    });
    for (let i = 0; i < bytes.length; i += 500) source.onBytes(bytes.subarray(i, i + 500), Math.min(i + 500, bytes.length) / RX_RATE * 1000);
    const [d, ...others] = await decode(audio);
    assert.equal(others.length, 0);
    assert.equal(d.bits, c77);
    assert.ok(Math.abs(d.freqHz - 1500) < 3, `${d.freqHz} Hz`);
    assert.ok(Math.abs(d.dt) < 0.1, `DT ${d.dt}`);
});

test('a transmission: keyed with TX0, audio on time without pauses, unkeyed, receiving again', { timeout: 30000 }, async (t) => {
    const { port, stream, faults } = await connected(t);
    const c77 = message('W9XYZ K1ABC -11');
    const samples = genFt8Wave(bitsToTones(c77), { sampleRate: TX_RATE, f0: 1200 });
    const startsAt = Date.now() + 500;
    stream.book({ samples, startsAt, level: () => 0.5 });
    await stream.key(true);
    assert.ok(port.tx && port.txAcceptsAudio);
    await sleep(startsAt + samples.length / TX_RATE * 1000 + 100 - Date.now());
    await stream.key(false);
    assert.equal(port.tx, false, 'back to receive');
    await sleep(200);
    assert.ok(Date.now() - stream.lastAudio < 100, 'receive audio is back');
    assert.deepEqual(faults, []);

    const [sent] = port.transmissions;
    assert.equal(sent.gaps, 0, 'no pauses');
    assert.ok(!sent.bytes.includes(0x3b), 'no ; in the audio');
    assert.ok(sent.bytes.every(b => Math.abs(b - 128) <= 64), 'level 0.5');
    // What a receiver hears, from 0.5 s before the audio was due.
    const heard = new Resampler(TX_RATE, 12000).process(Float32Array.from(sent.bytes, b => (b - 128) / 128));
    const audio = new Float32Array(15 * 12000);
    audio.set(heard, Math.max(0, Math.round((sent.startedAt - (startsAt - 500)) * 12)));
    const [d] = await decode(audio);
    assert.equal(d.bits, c77);
    assert.ok(Math.abs(d.freqHz - 1200) < 3, `${d.freqHz} Hz`);
    assert.ok(Math.abs(d.dt) < 0.1, `DT ${d.dt}`);
});

test('halting stops the audio and unkeys within a second', async (t) => {
    const { port, stream } = await connected(t);
    const tone = new Float32Array(Math.round(12 * TX_RATE)).fill(0.5);
    stream.book({ samples: tone, startsAt: Date.now() + 100, level: () => 1 });
    await stream.key(true);
    await sleep(600);
    const halted = Date.now();
    await stream.key(false);
    assert.ok(Date.now() - halted < 1000, `${Date.now() - halted} ms`);
    assert.equal(port.tx, false);
    // Halted straight after keying, before any audio.
    const keying = stream.key(true);
    await stream.key(false);
    await keying;
    await sleep(100);
    assert.equal(port.tx, false);
});

test('streaming that stops is switched on again', async (t) => {
    const { port, stream, faults } = await connected(t);
    port.streaming = false;
    await sleep(2200);
    assert.ok(port.streaming);
    assert.ok(Date.now() - stream.lastAudio < 200);
    assert.deepEqual(faults, []);
});

test('the radio is not keyed when it is not sending audio', async (t) => {
    const { port, stream } = await connected(t);
    port.stopSignals();
    await sleep(1100);
    await assert.rejects(stream.key(true), /not switched to transmit/);
    assert.equal(port.transmissions.length, 0);
});

test('transmit audio that the radio answers with E; is reported once', async (t) => {
    const { port, stream, faults } = await connected(t);
    stream.book({ samples: new Float32Array(5000), startsAt: 0, level: () => 1 });
    const handle = port.handle.bind(port);
    port.handle = (command, at) => { handle(command, at); port.txAcceptsAudio = false; };
    await stream.key(true);
    await sleep(300);
    assert.deepEqual(faults, ['rejected']);
});

test('radio control: connects, holds tuning during a transmission, reports an unplugged cable', async () => {
    const clock = new SlotClock();
    const radio = new RadioControl({ fake: true, clock });
    const faults = [];
    radio.addEventListener('fault', (e) => faults.push(e.detail));
    await radio.connect('trusdx');
    const { port } = radio;
    assert.equal(radio.label, '(tr)uSDX (simulated)');
    assert.equal(radio.frequency, 14074000);
    assert.equal(port.mode, 2);

    await radio.ptt(true);
    await radio.setFrequency(7074000);
    await radio.refresh();
    assert.equal(port.frequency, 14074000, 'not during the transmission');
    await radio.ptt(false);
    assert.equal(port.frequency, 7074000);
    assert.equal(radio.frequency, 7074000);

    port.unplug();
    await sleep(20);
    assert.equal(radio.link, null);
    assert.equal(faults.length, 1);
    assert.equal(faults[0].receiving, false);
});

test('disconnecting during a transmission unkeys the radio and turns streaming off', async () => {
    const radio = new RadioControl({ fake: true, clock: new SlotClock() });
    await radio.connect('trusdx');
    const { port } = radio;
    await radio.ptt(true);
    await radio.disconnect();
    await sleep(50);
    assert.equal(port.tx, false);
    assert.equal(port.streaming, false);
    assert.equal(port.log.at(-1), 'UA0;');
});
