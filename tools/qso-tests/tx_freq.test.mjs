// Finding a transmit frequency without other signals in it.
import test from 'node:test';
import assert from 'node:assert/strict';
import { findClearTxFreq, isOccupied, occupantOf, slotsToCheck, snapTxFreq } from '../../docs/qso/tx_freq.js';

const MIN = 200, BIN = 3.125, BINS = 900;

let seed = 1;
const random = () => { seed = (seed * 16807) % 2147483647; return seed / 2147483647; };

/** One slot of white noise with FT8-like signals: { hz, snr: dB relative to the noise in 50 Hz }. */
function slot(signals = [], { decoded = false, gain = () => 1 } = {}) {
    const rows = Array.from({ length: 93 }, (_, r) => {
        const tones = signals.map((s) => Math.floor(random() * 8) * 6.25 + s.hz);
        return Uint8Array.from({ length: BINS }, (_, b) => {
            const hz = MIN + b * BIN;
            let power = -Math.log(random() + 1e-9);
            signals.forEach((s, i) => { if (r < 82 && hz >= tones[i] && hz < tones[i] + 6.25) power += 8 * 10 ** (s.snr / 10); });
            return Math.max(0, Math.min(255, Math.round(2 * (60 + 10 * Math.log10(power * gain(hz))))));
        });
    });
    return { rows, decodes: decoded ? signals.map((s) => ({ freqHz: s.hz, from: s.from ?? null })) : [] };
}
const find = (slots, current) => findClearTxFreq({ slots, minFreq: MIN, binHz: BIN, current });
const overlaps = (hz, signals) => signals.some((s) => Math.abs(s.hz - hz) < 50);

test('no slots: null', () => assert.equal(find([], 1500), null));

test('noise only: a frequency with space on both sides is kept, in every one of 20 tries', () => {
    for (let i = 0; i < 20; i++) assert.deepEqual(find([slot(), slot(), slot(), slot()], 1500), { hz: 1500, result: 'kept' });
});

test('a signal on my frequency moves it to the middle of the widest gap', () => {
    const { hz, result } = find([slot([{ hz: 1500, snr: 10 }]), slot()], 1500);
    assert.equal(result, 'moved');
    // The gap is 300 to 1500 Hz, so a 50 Hz signal in its middle starts near 875 Hz; 1550 to 2700 Hz is narrower.
    assert.ok(Math.abs(hz - 875) <= 30, `${hz}`);
    assert.equal(hz % 10, 0);
});

test('a weak signal that was not decoded counts, and so does a decoded one with no visible power', () => {
    // 0 dB relative to the noise in 50 Hz is about -17 dB in FT8 reports (noise in 2500 Hz).
    for (let i = 0; i < 10; i++) assert.equal(find([slot([{ hz: 1500, snr: 0 }]), slot(), slot(), slot()], 1500).result, 'moved');
    assert.equal(find([slot([{ hz: 1500, snr: -30 }], { decoded: true })], 1500).result, 'moved');
});

test('busy band: the result avoids every signal, and pressing again keeps it', () => {
    const signals = [320, 400, 480, 560, 700, 780, 860, 940, 1100, 1250, 1330, 1410, 1500, 1560, 1640, 1900, 1980, 2060, 2200, 2280, 2450, 2600]
        .map((hz, i) => ({ hz, snr: 1 + (i * 7) % 20 }));
    const slots = [slot(signals.filter((_, i) => i % 2)), slot(signals.filter((_, i) => i % 2 === 0))];
    const { hz, result } = find(slots, 1500);
    assert.equal(result, 'moved');
    assert.ok(!overlaps(hz, signals), `${hz}`);
    assert.deepEqual(find([...slots, slot(signals)], hz), { hz, result: 'kept' });
});

test('30 strong signals per slot: the only gap is found', () => {
    const signals = [];
    for (let hz = 250; hz < 2720; hz += 44) if (hz <= 1350 || hz >= 1600) signals.push({ hz, snr: 10 + (hz % 31) });
    const half = (n) => slot(signals.filter((_, i) => i % 2 === n));
    for (const current of [500, 1500]) {
        const { hz, result } = find([half(0), half(1), slot(signals), half(1)], current);
        assert.notEqual(result, 'busy');
        assert.ok(!overlaps(hz, signals), `${hz}`);
    }
});

test('no gap of 50 Hz: the frequency with the weakest signals', () => {
    const signals = Array.from({ length: 50 }, (_, i) => ({ hz: 250 + i * 50, snr: i === 20 ? 6 : 20 }));
    const { hz, result } = find([slot(signals, { decoded: true })], 1500);
    assert.equal(result, 'busy');
    assert.ok(Math.abs(hz - 1250) <= 10, `${hz}`);
});

test('outside a narrow receive filter is not clear', () => {
    const filter = { gain: (hz) => (hz < 500 || hz > 2000 ? 0.05 : 1) };
    const { hz, result } = find([slot([{ hz: 1200, snr: 10 }], filter)], 2400);
    assert.equal(result, 'moved');
    assert.ok(hz >= 480 && hz <= 1960 && !overlaps(hz, [{ hz: 1200 }]), `${hz}`);
});

test('a steady carrier on my frequency counts', () => {
    const carrier = { gain: (hz) => (hz >= 1520 && hz < 1523.2 ? 200 : 1) };
    assert.equal(find([slot([], carrier), slot([], carrier)], 1500).result, 'moved');
});

test('a noise level that slopes across the band is not taken for signals', () => {
    const slope = { gain: (hz) => 10 ** (-(hz - 300) / 2400 * 0.6) }; // 6 dB
    assert.equal(find([slot([], slope), slot([], slope)], 700).result, 'kept');
});

const occupied = (slots, hz) => isOccupied({ slots, minFreq: MIN, binHz: BIN }, hz);

test('occupied: a decoded signal that overlaps by more than 10 Hz, or an undecoded one at the frequency', () => {
    const decoded = [slot([{ hz: 1500, snr: 0 }], { decoded: true }), slot()];
    for (const hz of [1465, 1500, 1503, 1535]) assert.equal(occupied(decoded, hz), true, `${hz}`);
    for (const hz of [1400, 1440, 1560, 2000]) assert.equal(occupied(decoded, hz), false, `${hz}`);
    const undecoded = [slot([{ hz: 1500, snr: 10 }]), slot()];
    for (const hz of [1490, 1500, 1510]) assert.equal(occupied(undecoded, hz), true, `${hz}`);
    for (const hz of [1400, 1440, 1560, 2000]) assert.equal(occupied(undecoded, hz), false, `${hz}`);
    assert.equal(occupied([], 1500), false);
});

test('occupied: not in noise, at any frequency', () => {
    for (let i = 0; i < 3; i++) {
        const slots = [slot(), slot()];
        for (let hz = 200; hz <= 2950; hz += 50) assert.equal(occupied(slots, hz), false, `${hz}`);
    }
});

test('occupied: near the ends of the range, decoded signals count', () => {
    const slots = [slot([{ hz: 2900, snr: 10 }, { hz: 210, snr: 10 }], { decoded: true })];
    assert.equal(occupied(slots, 2900), true);
    assert.equal(occupied(slots, 200), true);
    assert.equal(occupied(slots, 2800), false);
});

test('a frequency that is kept is not occupied in any of the same slots', () => {
    const signals = [420, 700, 1010, 1240, 1600, 1950, 2300].map((hz, i) => ({ hz, snr: i * 4 }));
    const slots = [slot(signals.slice(0, 4), { decoded: true }), slot(signals.slice(4))];
    for (let hz = 300; hz <= 2650; hz += 10) {
        if (find(slots, hz).result === 'kept') for (const s of slots) assert.equal(occupied([s], hz), false, `${hz}`);
    }
});

test('a click sets multiples of 10 Hz inside the limits', () => {
    assert.deepEqual([1623, 3000, 100].map(snapTxFreq), [1620, 2950, 200]);
});

test('occupantOf: the latest station that was decoded on the frequency', () => {
    const slots = [[{ freqHz: 1530, from: 'G4ABC' }, { freqHz: 1510, from: 'W1DEF' }], [{ freqHz: 1500, from: 'K1XYZ' }]].map((decodes) => ({ decodes }));
    assert.equal(occupantOf(slots, 1500), 'W1DEF');
    assert.equal(occupantOf(slots, 1465), 'K1XYZ');
    assert.equal(occupantOf(slots, 1600), null);
    assert.equal(occupantOf([{ decodes: [{ freqHz: 1500, from: null }] }], 1500), null);
});

test('slotsToCheck: while I call CQ, the slot I listened in is used until the next one', () => {
    // I send in even slots, and leave out every sixth of them: 12, 24 and 36.
    const sent = Array.from({ length: 25 }, (_, i) => i * 2).filter((s) => s % 12 !== 0 || s === 0);
    for (let latest = 12; latest <= 47; latest++) {
        const recent = (count) => Array.from({ length: count }, (_, i) => ({ key: latest - i })).filter((s) => s.key >= 0);
        const { toFind, inMySlots } = slotsToCheck(recent, { sent, isMine: (s) => s % 2 === 0 });
        assert.equal(inMySlots[0].key, Math.floor(latest / 12) * 12, `${latest}`);
        assert.ok(toFind.includes(inMySlots[0]));
        assert.ok(toFind.every((s) => !sent.includes(s.key)));
    }
});
