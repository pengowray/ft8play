// Waterfall message labels: inside their slot and the canvas, without overlaps.
import test from 'node:test';
import assert from 'node:assert/strict';
import { labelsAll, placeLabels } from '../../docs/qso/waterfall.js';

const overlap = (a, b) => a.x0 < b.x1 && b.x0 < a.x1 && a.y0 < b.y1 && b.y0 < a.y1;

test('30 signals on a phone: labels stay in the slot, uncut, and do not overlap', () => {
    const width = 329, top = 50, bottom = 100;
    const signals = Array.from({ length: 30 }, (_, i) => {
        const x0 = (i * 97) % 325;
        return { text: `CQ W${i}XYZ EN37`, x0, x1: x0 + 6, y: top + 6 + (i % 5) - 8 * (i % 2), textWidth: 90 };
    });
    const time = { x0: 0, x1: 55, y0: 85, y1: 100 };
    const labels = placeLabels(signals, { width, top, bottom, taken: [time] });
    assert.ok(labels.length >= 5, `${labels.length} labels`);
    for (const l of labels) {
        assert.ok(l.x0 >= 0 && l.x1 <= width && l.y0 >= top && l.y1 <= bottom, JSON.stringify(l));
        assert.ok(!overlap(l, time));
        for (const other of labels) assert.ok(other === l || !overlap(l, other));
    }
});

test('a label near the right edge ends at the edge; signals out of view have none', () => {
    const s = (x0) => ({ text: String(x0), x0, x1: x0 + 6, y: 10, textWidth: 80 });
    const labels = placeLabels([s(-50), s(310), s(400)], { width: 329, top: 0, bottom: 50 });
    assert.deepEqual(labels.map((l) => [l.text, l.x0, l.x1]), [['310', 244, 329]]);
});

test('a slot too short for a label has none', () => {
    assert.deepEqual(placeLabels([{ text: 'a', x0: 5, x1: 9, y: 0, textWidth: 10 }], { width: 100, top: 0, bottom: 12 }), []);
});

test('a message to my call gets the only space', () => {
    const s = (text, x0, first) => ({ text, x0, x1: x0 + 6, y: 0, textWidth: 80, first });
    const labels = placeLabels([s('CQ', 10), s('to me', 40, true)], { width: 329, top: 0, bottom: 16 });
    assert.deepEqual(labels.map((l) => l.text), ['to me']);
});

test('all messages are labelled on a wide screen, and on a phone only after zooming in', () => {
    assert.equal(labelsAll(1038, 2806), true);
    assert.equal(labelsAll(700, 2806), true);
    assert.equal(labelsAll(314, 2806), false);
    assert.equal(labelsAll(314, 1403), true); // + pressed once
    assert.equal(labelsAll(274, 2806), false);
    assert.equal(labelsAll(274, 1403), true);
});
