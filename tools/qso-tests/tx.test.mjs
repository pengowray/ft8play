// node --test "tools/qso-tests/*.test.mjs"
// The transmitter with a sound card, using a pretend AudioContext.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { SlotClock } from '../../docs/qso/slot_clock.js';
import { MODES } from '../../docs/qso/modes.js';
import { Transmitter } from '../../docs/qso/tx.js';

const LATENCY = 0.25; // s

class FakeAudioContext {
    constructor() {
        FakeAudioContext.last = this;
        this.t0 = performance.now();
        this.sampleRate = 12000;
        this.state = 'running';
        this.sinkId = '';
        this.stoppedAt = null; // the clock's time when the output failed
    }
    get currentTime() { return this.stoppedAt ?? (performance.now() - this.t0) / 1000; }
    getOutputTimestamp() { return { contextTime: this.currentTime - LATENCY, performanceTime: performance.now() }; }
    async setSinkId(id) {
        if (id === 'missing') throw new Error('Requested device not found');
        this.sinkId = id;
    }
    createGain() { return { gain: {}, connect() {} }; }
    createBuffer() { return { copyToChannel() {} }; }
    createBufferSource() { return { connect() {}, start: (at) => { this.audioAt = at; }, stop() {} }; }
    createConstantSource() {
        const node = { offset: {}, connect() {}, start() {} };
        node.stop = (at = 0) => setTimeout(() => { if (this.stoppedAt == null) node.onended?.(); }, Math.max(0, at - this.currentTime) * 1000);
        return node;
    }
}
globalThis.AudioContext = FakeAudioContext;

/** A transmitter 100 ms before a slot starts, with symbols of 0.01 s, so a message lasts 0.79 s. */
function setUp() {
    const mode = { ...MODES.FT8, symbolSeconds: 0.01, txStartSeconds: 0.1 };
    let step = 0;
    const base = 15000 * 1e8 - 100 - Date.now();
    const clock = new SlotClock({ mode, now: () => Date.now() + step });
    clock.offsetMs = base;
    const tx = new Transmitter({ clock });
    const events = [];
    const start = clock.slotStart(1e8);
    for (const type of ['ptton', 'audiostart', 'stalled', 'pttoff']) tx.addEventListener(type, () => events.push([type, Math.round(clock.now() - start)]));
    return { tx, clock, events, book: () => tx.schedule(tx.prepare('CQ VK3PGO QF22'), { slot: 1e8, freqHz: 1500 }), stepClock: (ms) => { step = ms; } };
}
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const near = (value, expected) => assert.ok(value >= expected - 5 && value < expected + 80, `${value}, expected ${expected}`);

test('PTT is on from the slot start until the audio has been heard, whatever the output latency', async () => {
    const { tx, clock, events, book } = setUp();
    const { audioEnd, slotStart } = await book();
    await wait(audioEnd - clock.now() + 300);
    assert.deepEqual(events.map(([type]) => type), ['ptton', 'audiostart', 'pttoff']);
    near(events[0][1], 0);
    near(events[2][1], audioEnd - slotStart + 100);
    assert.equal(tx.current, null);
});

test('the audio output stops during a transmission: PTT off comes all the same', async () => {
    const { tx, clock, events, book } = setUp();
    const { audioEnd, slotStart } = await book();
    await wait(300);
    FakeAudioContext.last.stoppedAt = FakeAudioContext.last.currentTime;
    await wait(audioEnd - clock.now() + 750);
    assert.deepEqual(events.map(([type]) => type), ['ptton', 'audiostart', 'stalled', 'pttoff']);
    near(events[3][1], audioEnd - slotStart + 600);
    assert.equal(tx.current, null);
});

test('no PTT when the slot has passed, as after the computer was asleep', async () => {
    const { events, book, stepClock } = setUp();
    await book();
    stepClock(60000);
    await wait(250);
    assert.deepEqual(events.map(([type]) => type), ['stalled', 'pttoff']);
});

test('a clock correction of more than 1 s after booking doesn\'t stop the transmission', async () => {
    for (const output of [undefined, null]) {
        const { tx, clock, events, book } = setUp();
        if (output === null) tx.output = null;
        await book();
        clock.offsetMs += 1200;
        await wait(200);
        assert.equal(events[0][0], 'ptton');
        tx.halt();
    }
});

test('an output that can\'t be opened when booking: the transmission is stopped', async () => {
    const { tx, events, book } = setUp();
    tx.outputDeviceId = 'missing';
    await assert.rejects(book(), /not found/);
    assert.deepEqual(events.map(([type]) => type), ['stalled', 'pttoff']);
    assert.equal(tx.current, null);
});

test('an output that can\'t be opened fails every time, and is not replaced by the default output', async () => {
    const { tx } = setUp();
    tx.outputDeviceId = 'missing';
    await assert.rejects(tx.ensureAudio(), /not found/);
    await assert.rejects(tx.ensureAudio(), /not found/);
    await tx.setOutputDevice('qmx');
    await tx.ensureAudio();
    assert.equal(FakeAudioContext.last.sinkId, 'qmx');
});
