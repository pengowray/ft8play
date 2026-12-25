// node --test "tools/qso-tests/*.test.mjs"
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { LogBook } from '../../docs/qso/logbook.js';
import { adifRecord, parseAdif, toAdif } from '../../docs/qso/adif.js';
import { adifBand, bandName, FT8_DIAL_FREQUENCIES } from '../../docs/qso/bands.js';
import { placeName } from '../../docs/qso/ui/dom.js';

/** Enough of the Storage interface for LogBook. */
function memoryStorage() {
    const items = new Map();
    return {
        getItem: (k) => items.has(k) ? items.get(k) : null,
        setItem: (k, v) => items.set(k, String(v)),
        removeItem: (k) => items.delete(k),
    };
}

const qso = (overrides = {}) => ({
    startTime: Date.parse('2026-10-29T07:12:15Z'),
    endTime: Date.parse('2026-10-29T07:13:30Z'),
    dxCall: 'W9XYZ', dxGrid: 'EN37', sentReport: '-11', rcvdReport: '-07',
    myCall: 'K1ABC', myGrid: 'FN42', dialHz: 14074000, txFreqHz: 1500, mode: 'FT8',
    ...overrides,
});

test('bands from frequencies', () => {
    assert.equal(adifBand(14075500), '20m');
    assert.equal(adifBand(7074000), '40m');
    assert.equal(adifBand(144174000), '2m');
    assert.equal(adifBand(15000000), null);
    assert.equal(bandName(28074000), '10 m');
    assert.equal(bandName(null), null);
});

test('FT8 dial frequencies: each is in a band, and those with a heading come last', () => {
    for (const { hz } of FT8_DIAL_FREQUENCIES) {
        assert.ok(bandName(hz), `${hz} Hz is in a band`);
        assert.equal(bandName(hz + 3000), bandName(hz), `the audio above ${hz} Hz is in the same band`);
    }
    const headings = FT8_DIAL_FREQUENCIES.map((f) => f.usedIn);
    const first = headings.findIndex(Boolean);
    assert.ok(headings.slice(first).every(Boolean), 'no frequency without a heading after one with a heading');
    assert.deepEqual(FT8_DIAL_FREQUENCIES.slice(0, first).map((f) => bandName(f.hz)),
        ['160 m', '80 m', '40 m', '30 m', '20 m', '17 m', '15 m', '12 m', '10 m', '6 m', '2 m', '70 cm']);
    assert.deepEqual(FT8_DIAL_FREQUENCIES.slice(first).map((f) => bandName(f.hz)),
        ['60 m', '4 m', '1.25 m', '70 cm', '80 m', '40 m', '2 m', '70 cm']);
});

test('a dial frequency is named by its band, unless another one could be meant', () => {
    assert.equal(placeName(14074000, [7074000, null]), '20 m');
    assert.equal(placeName(14074500, [14074000]), '20 m', 'nearly the same frequency');
    assert.equal(placeName(14090000, [14074000]), '14.090\u00a0MHz');
    assert.equal(placeName(432174000, [14074000]), '70 cm');
    assert.equal(placeName(432174000, [14074000, 432313000]), '432.174\u00a0MHz');
    assert.equal(placeName(15000000, []), '15.000\u00a0MHz', 'outside the bands');
});

test('ADIF export and import keep the dial and audio frequency for every FT8 dial frequency', () => {
    const sorted = FT8_DIAL_FREQUENCIES.map((f) => f.hz).sort((a, b) => a - b);
    sorted.slice(1).forEach((hz, i) => assert.ok(hz - sorted[i] > 3000, `${sorted[i]} and ${hz} Hz overlap`));
    for (const { hz } of FT8_DIAL_FREQUENCIES) {
        for (const txFreqHz of [200, 1500, 2950]) {
            const text = toAdif([qso({ dialHz: hz, txFreqHz })]);
            const [entry] = parseAdif(text).entries;
            assert.deepEqual([entry.dialHz, entry.txFreqHz], [hz, txFreqHz]);
            const band = adifBand(hz);
            assert.ok(text.includes(`<BAND:${band.length}>${band}`), text);
        }
    }
});

test('ADIF record has the fields logging programs need', () => {
    const r = adifRecord(qso());
    for (const f of ['<CALL:5>W9XYZ', '<GRIDSQUARE:4>EN37', '<MODE:3>FT8', '<RST_SENT:3>-11', '<RST_RCVD:3>-07',
        '<QSO_DATE:8>20261029', '<TIME_ON:6>071215', '<QSO_DATE_OFF:8>20261029', '<TIME_OFF:6>071330',
        '<BAND:3>20m', '<FREQ:9>14.075500', '<STATION_CALLSIGN:5>K1ABC', '<MY_GRIDSQUARE:4>FN42']) {
        assert.ok(r.includes(f), `${f} in ${r}`);
    }
    assert.ok(r.endsWith('<EOR>'));
});

test('ADIF record without a dial frequency or grid leaves those fields out', () => {
    const r = adifRecord(qso({ dialHz: null, dxGrid: null }));
    assert.ok(!/BAND|FREQ|GRIDSQUARE:/.test(r.replace('MY_GRIDSQUARE', '')), r);
    assert.ok(r.includes('<CALL:5>W9XYZ'));
});

test('ADIF file has a header', () => {
    const text = toAdif([qso(), qso({ dxCall: 'G4ABC' })], { now: Date.parse('2026-10-29T08:00:00Z') });
    const [header, body] = text.split('<EOH>');
    const records = body.trim().split('\n');
    assert.ok(!header.startsWith('<'), 'header text must not start with <');
    assert.ok(header.includes('<ADIF_VER:5>3.1.4'));
    assert.ok(header.includes('<CREATED_TIMESTAMP:15>20261029 080000'));
    assert.equal(records.length, 2);
});

test('log is saved, test-mode QSOs are not', () => {
    const storage = memoryStorage();
    const a = new LogBook({ storage });
    a.add(qso());
    a.add(qso({ dxCall: 'WA9XYZ', test: true, endTime: Date.parse('2026-10-29T07:20:00Z') }));
    assert.deepEqual(a.entries.map(e => e.dxCall), ['WA9XYZ', 'W9XYZ'], 'newest first, test included');

    const b = new LogBook({ storage });
    assert.deepEqual(b.entries.map(e => e.dxCall), ['W9XYZ'], 'after a reload');
    assert.ok(!a.toAdif().includes('WA9XYZ'), 'test-mode QSOs are not exported');
});

test('a QSO logged in another tab is kept', () => {
    const storage = memoryStorage();
    const tab1 = new LogBook({ storage });
    const tab2 = new LogBook({ storage });
    tab1.add(qso({ dxCall: 'G4ABC' }));
    tab2.add(qso({ dxCall: 'VK2XYZ' }));
    assert.deepEqual(new LogBook({ storage }).entries.map(e => e.dxCall).sort(), ['G4ABC', 'VK2XYZ']);
});

test('clear deletes the saved log; a failed save is reported', () => {
    const storage = memoryStorage();
    const log = new LogBook({ storage });
    log.add(qso());
    log.add(qso({ dxCall: 'WA9XYZ', test: true }));
    const ids = log.saved.map((e) => e.id);
    log.add(qso({ dxCall: 'G4ABC' })); // logged while the user is asked
    assert.equal(log.clear(ids), '');
    assert.deepEqual(log.entries.map((e) => e.dxCall), ['G4ABC']);
    log.clear();
    assert.equal(new LogBook({ storage }).entries.length, 0);

    const full = { ...memoryStorage(), setItem: () => { throw new Error('QuotaExceededError'); } };
    const log2 = new LogBook({ storage: full });
    log2.add(qso());
    assert.equal(log2.saveError, 'QuotaExceededError');
    assert.equal(log2.entries.length, 1, 'still shown');
});

test('a QSO that failed to save survives another tab saving, and is saved with the next QSO', () => {
    const storage = memoryStorage();
    let failNext = true;
    const flaky = { ...storage, setItem: (k, v) => { if (failNext) { failNext = false; throw new Error('QuotaExceededError'); } storage.setItem(k, v); } };
    const tab1 = new LogBook({ storage: flaky });
    tab1.add(qso({ dxCall: 'G4ABC' }));
    assert.equal(tab1.saveError, 'QuotaExceededError');

    new LogBook({ storage }).add(qso({ dxCall: 'VK2XYZ' })); // another tab
    tab1.reload();                                          // its storage event
    assert.deepEqual(tab1.entries.map(e => e.dxCall).sort(), ['G4ABC', 'VK2XYZ']);
    assert.ok(tab1.toAdif().includes('G4ABC'));

    tab1.add(qso({ dxCall: 'JA1XYZ' }));
    assert.equal(tab1.saveError, '');
    assert.deepEqual(new LogBook({ storage }).entries.map(e => e.dxCall).sort(), ['G4ABC', 'JA1XYZ', 'VK2XYZ']);
});

const records = (adif) => adif.split('<EOH>')[1];

test('ADIF export, import into an empty log and export again: identical', () => {
    const a = new LogBook({ storage: memoryStorage() });
    a.add(qso());
    a.add(qso({ dxCall: 'G4ABC/P', dialHz: 7074000, txFreqHz: 2437, startTime: Date.parse('2026-10-29T23:59:15Z'), endTime: Date.parse('2026-10-30T00:01:00Z') }));
    a.add(qso({ dxCall: 'VK2XYZ', dialHz: null, dxGrid: undefined, startTime: Date.parse('2026-10-30T02:00:00Z'), endTime: Date.parse('2026-10-30T02:01:00Z') }));
    a.add(qso({ dxCall: 'JA1XYZ', dialHz: 14090000, startTime: Date.parse('2026-10-30T03:00:00Z'), endTime: Date.parse('2026-10-30T03:01:00Z') }));
    const file = a.toAdif();
    const { entries, records: n } = parseAdif(file);
    assert.equal(n, 4);
    const b = new LogBook({ storage: memoryStorage() });
    assert.equal(b.importEntries(entries).ids.length, 4);
    assert.equal(records(b.toAdif()), records(file));
    assert.equal(b.saved[0].dialHz, 14074000);
    // Into the same log: all already there.
    assert.deepEqual(a.importEntries(entries), { ids: [], duplicates: 4, error: '' });
    assert.equal(a.saved.length, 4);
});

test('ADIF from other programs: lower case, types, no header, values with <, band only, skips', () => {
    const text = `<call:5>w9xyz <mode:3:S>FT8 <comment:9>73 <EOR> <qso_date:8:D>20261029 <time_on:4>0712 <band:3>20M <eor>
<CALL:5>G4ABC<MODE:4>MFSK<SUBMODE:3>FT4<QSO_DATE:8>20261029<TIME_ON:6>071500<EOR>
<CALL:5>K1ABC<MODE:3>FT8<EOR>
<CALL:5>K2ABC<MODE:3>FT8<QSO_DATE:8>20261029<TIME_ON:6>235930<TIME_OFF:6>000100<FREQ:6>14.076<EOR>`;
    const r = parseAdif(text);
    assert.deepEqual([r.records, r.otherModes, r.incomplete, r.entries.length], [4, 1, 1, 2]);
    const [a, b] = r.entries;
    assert.equal(a.dxCall, 'W9XYZ');
    assert.equal(a.startTime, Date.parse('2026-10-29T07:12:00Z'));
    assert.deepEqual([a.dialHz, a.band], [null, '20m']);
    assert.ok(adifRecord(a).includes('<BAND:3>20m'));
    assert.equal(b.endTime, Date.parse('2026-10-30T00:01:00Z'));
    assert.deepEqual([b.dialHz, b.txFreqHz], [14074000, 2000]);
    assert.equal(parseAdif('not a log <b>').records, 0);
});

test('the same QSO logged without seconds is a duplicate; another band or time is not', () => {
    const log = new LogBook({ storage: memoryStorage() });
    log.add(qso());
    const at = (iso, more) => ({ ...qso(more), startTime: Date.parse(iso), endTime: Date.parse(iso) });
    const { ids, duplicates } = log.importEntries([
        at('2026-10-29T07:12:00Z'),
        at('2026-10-29T07:12:00Z', { dialHz: null }),
        at('2026-10-29T07:12:00Z', { dialHz: 7074000 }),
        at('2026-10-29T09:12:00Z'),
    ]);
    assert.deepEqual([ids.length, duplicates], [2, 2]);
});

test('edit, delete and their undo keep QSOs that another tab logged', () => {
    const storage = memoryStorage();
    storage.setItem('qso.log', JSON.stringify([qso()])); // saved before QSOs had ids
    const tab1 = new LogBook({ storage });
    const tab2 = new LogBook({ storage });
    const { id } = tab1.saved[0];
    assert.equal(tab2.saved[0].id, id, 'same id in every tab');
    assert.equal(tab1.edit(id, { dialHz: 7074000 }), '');
    tab2.add(qso({ dxCall: 'G4ABC' }));
    assert.equal(tab2.saved.find(e => e.id === id).dialHz, 7074000);

    const entry = tab1.saved[0];
    tab1.remove([id]);
    tab2.add(qso({ dxCall: 'VK2XYZ' }));
    tab1.restore(entry);
    assert.deepEqual(new LogBook({ storage }).saved.map(e => e.dxCall).sort(), ['G4ABC', 'VK2XYZ', 'W9XYZ']);

    const { ids } = tab1.importEntries([qso({ dxCall: 'JA1XYZ' }), qso({ dxCall: 'ZL1XYZ' })]);
    tab2.reload();
    tab2.add(qso({ dxCall: 'PA9XYZ' }));
    tab1.remove(ids);
    assert.deepEqual(new LogBook({ storage }).saved.map(e => e.dxCall).sort(), ['G4ABC', 'PA9XYZ', 'VK2XYZ', 'W9XYZ']);
});

test('an import or edit that could not be saved changes nothing, now or later', () => {
    const storage = memoryStorage();
    let full = false;
    const log = new LogBook({ storage: { ...storage, setItem: (k, v) => { if (full) throw new Error('QuotaExceededError'); storage.setItem(k, v); } } });
    log.add(qso());
    full = true;
    assert.equal(log.importEntries([qso({ dxCall: 'JA1XYZ' })]).error, 'QuotaExceededError');
    assert.equal(log.edit(log.saved[0].id, { dxCall: 'XX1XX' }), 'QuotaExceededError');
    assert.equal(log.remove([log.saved[0].id]), 'QuotaExceededError');
    full = false;
    log.add(qso({ dxCall: 'G4ABC' }));
    assert.deepEqual(log.saved.map(e => e.dxCall).sort(), ['G4ABC', 'W9XYZ']);
});

test('without storage the log can still be edited in the page', () => {
    const log = new LogBook({ storage: null });
    log.add(qso());
    assert.equal(log.edit(log.saved[0].id, { dxGrid: 'EN38' }), '');
    assert.equal(log.importEntries([qso({ dxCall: 'JA1XYZ' })]).ids.length, 1);
    assert.deepEqual(log.saved.map(e => e.dxCall).sort(), ['JA1XYZ', 'W9XYZ']);
});

test('worked: bands and last QSO of a station; test QSOs only in test mode', () => {
    const log = new LogBook({ storage: memoryStorage() });
    assert.equal(log.worked('W9XYZ'), null);
    const later = Date.parse('2026-11-02T01:00:00Z');
    log.add(qso());
    log.add(qso({ dialHz: 7074000, startTime: later - 60000, endTime: later }));
    log.add(qso({ dxCall: 'G4ABC', dialHz: null }));
    log.add(qso({ dxCall: 'WA9XYZ', dialHz: null, test: true }));
    assert.deepEqual(log.worked('W9XYZ'), { bands: ['40 m', '20 m'], anyBandUnknown: false, last: later });
    assert.deepEqual(log.worked('G4ABC')?.bands, []);
    assert.equal(log.worked('G4ABC').anyBandUnknown, true);
    assert.equal(log.worked('WA9XYZ'), null);
    assert.ok(log.worked('WA9XYZ', { test: true }));
    log.remove(log.saved.map((e) => e.id));
    assert.equal(log.worked('W9XYZ'), null);
});
