// Receive pipeline: stopping and starting again within one slot.
import test from 'node:test';
import assert from 'node:assert/strict';
import { RxPipeline } from '../../docs/qso/rx_pipeline.js';
import { SlotClock } from '../../docs/qso/slot_clock.js';

/** A pipeline whose worker only records what it is sent, and the events the pipeline sends. */
function setUp() {
    const clock = new SlotClock({ now: () => 0 });
    const pipeline = new RxPipeline({ clock });
    const sent = [], events = [];
    pipeline.worker = { postMessage: (m) => sent.push(m) };
    pipeline.geometry = { minFreq: 200, binHz: 3.125 };
    for (const type of ['slot', 'row']) pipeline.addEventListener(type, (e) => events.push([type, e.detail.slot, e.detail.block]));
    return { pipeline, sent, events, start: clock.slotStart(100) };
}
const audio = (seconds) => new Float32Array(Math.round(seconds * 12000));

test('receiving again in the same slot: one slot event, each part decoded with its own length', () => {
    const { pipeline, sent, events, start } = setUp();
    pipeline.pushAudio(audio(2), start + 1000);
    pipeline.flush();
    pipeline.pushAudio(audio(9.5), start + 5000);
    pipeline.pushAudio(audio(1), start + 14500);
    assert.deepEqual(events.filter(([type]) => type === 'slot'), [['slot', 100, undefined], ['slot', 101, undefined]]);
    const decodes = sent.filter((m) => m.type === 'decode');
    assert.deepEqual(decodes.map((m) => [m.slot, Math.round(m.receivedSeconds * 10) / 10]), [[100, 2], [100, 9.5]]);
    assert.deepEqual(decodes.map((m) => m.receivedFrom - start), [1000, 5000]);
    // The decoder is cleared before the slot is fed again from its start.
    assert.deepEqual(sent.map((m) => m.type).slice(0, 5), ['feed', 'feed', 'decode', 'reset', 'feed']);
});

test('stopping after the slot was decoded clears the decoder without decoding again', () => {
    const { pipeline, sent, start } = setUp();
    pipeline.pushAudio(audio(14.6), start);
    pipeline.flush();
    assert.deepEqual(sent.map((m) => m.type).slice(-2), ['decode', 'reset']);
});

test('waterfall rows already sent for the slot are not sent again', () => {
    const { pipeline, events } = setUp();
    const row = (slot, block) => pipeline.onWorkerMessage({ type: 'row', slot, block, row: new Uint8Array(1) });
    for (const b of [0, 1, 2]) row(100, b);
    for (const b of [0, 1, 2, 3, 4]) row(100, b); // started again
    row(101, 0);
    assert.deepEqual(events, [0, 1, 2, 3, 4].map((b) => ['row', 100, b]).concat([['row', 101, 0]]));
});
