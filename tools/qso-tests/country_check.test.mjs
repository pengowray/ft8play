// The country check: what the table allows, the country of a callsign, the warnings, and that nothing
// is transmitted while a warning isn't confirmed.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { COUNTRIES } from '../../docs/qso/countries.js';
import { CountryCheck, OTHER_COUNTRY, countryOfCall, txRanges } from '../../docs/qso/country_check.js';
import { FT8_DIAL_FREQUENCIES } from '../../docs/qso/bands.js';
import { findClearTxFreq } from '../../docs/qso/tx_freq.js';
import { SlotClock } from '../../docs/qso/slot_clock.js';
import { Transmitter } from '../../docs/qso/tx.js';
import { QsoController } from '../../docs/qso/qso_controller.js';

function memoryStore(values = {}) {
    return { values, get: (key) => values[key] ?? '', set: (key, value) => { values[key] = value; } };
}
/** A check for one country; and the text of its warning, with plain spaces. */
function checkFor(code, values = {}) {
    const store = memoryStore({ country: code, ...values });
    const check = new CountryCheck({ store });
    return { check, store, text: (dialHz, txHz) => check.warningFor(dialHz, txHz)?.text.replaceAll('\u00a0', ' ') ?? null };
}

test('the table: ranges are in order, do not overlap, and touch only where one needs a permit', () => {
    for (const [code, { ranges }] of Object.entries(COUNTRIES)) {
        ranges.forEach(([from, to, needs], i) => {
            assert.ok(from < to, `${code} ${from}`);
            if (!i) return;
            const [, before, neededBefore] = ranges[i - 1];
            assert.ok(from > before || (from === before && needs !== neededBefore), `${code} ${from}`);
        });
    }
});

test('the table: every TX frequency is allowed on 40, 20, 17, 15, 12, 10 and 2 m in every country', () => {
    for (const code of Object.keys(COUNTRIES)) {
        const { check } = checkFor(code);
        for (const dial of [7074000, 14074000, 18100000, 21074000, 24915000, 28074000, 144174000]) {
            for (const tx of [200, 1500, 2950]) assert.equal(check.warningFor(dial, tx)?.text, undefined, `${code} ${dial} ${tx}`);
        }
    }
});

test('the country of a callsign', () => {
    const calls = {
        VK3ABC: 'AU', 'VK3ABC/P': 'AU', 'vk3abc ': 'AU', AX2ABC: 'AU', VK9XX: null, VK0AB: null,
        'F/VK3ABC': 'FR', 'VK3ABC/F': 'FR', 'VK/G4ABC': 'AU', 'VK3ABC/MM': null, 'VK3ABC/AM': null, 'VK3ABC/M': 'AU',
        W1AW: 'US', 'W1AW/4': 'US', K1ABC: 'US', AA1A: 'US', KL7AA: 'US', KH6XX: 'US', KH2A: null, KG4AB: null, KG4ABC: 'US', 'VE3ABC/W4': 'US',
        G4ABC: 'GB', 'M/VK3ABC': 'GB', M0ABC: 'GB', '2E0ABC': 'GB', GM3ABC: 'GB', GJ3ABC: null, GD4ABC: null, MU0ABC: null,
        'VK3ABC/SOTA': 'AU', 'VK3ABC/IOTA': 'AU', 'VK3ABC/WWFF': 'AU', ZL3ABC: 'NZ', ZM3A: 'NZ', ZK3AB: null,
        EI2ABC: 'IE', ZL1ABC: 'NZ', ZL7ABC: null, VE3ABC: 'CA', VO1ABC: 'CA', CY0AB: null, '': null, LA1ABC: null,
    };
    for (const [call, code] of Object.entries(calls)) {
        if (code && !COUNTRIES[code]) continue;
        assert.equal(countryOfCall(call), code, call);
    }
});

// Entities in cty.csv that are part of a country in the table, under the same rules.
const PART_OF = {
    AU: ['Australia'], NZ: ['New Zealand'], GB: ['England', 'Scotland', 'Wales', 'Northern Ireland', 'Shetland Islands'], IE: ['Ireland'],
    US: ['United States', 'Alaska', 'Hawaii', 'Puerto Rico', 'US Virgin Islands'], CA: ['Canada'],
    DE: ['Fed. Rep. of Germany'], FR: ['France', 'Corsica'], IT: ['Italy', 'Sardinia', 'Sicily', 'African Italy'],
    ES: ['Spain', 'Balearic Islands', 'Canary Islands', 'Ceuta & Melilla'], NL: ['Netherlands'], CH: ['Switzerland'], JP: ['Japan'],
    KR: ['Republic of Korea'], ID: ['Indonesia'], TH: ['Thailand'], IN: ['India'], BR: ['Brazil'], PL: ['Poland'], SE: ['Sweden'],
    AT: ['Austria'], BE: ['Belgium'], AR: ['Argentina'], ZA: ['South Africa'],
};

// Listed under a country in cty.csv, but the callsign doesn't say that its rules apply, so no country
// is found. French overseas territories use TO and TX too, 4U is the United Nations, and KL9K is the
// US forces in South Korea. With these digits, the others are for islands or Antarctica.
const NOT_CERTAIN = /^(TO|TX|4U|KL9K|P[P-Y]0|Z[V-Z]0|V[JL][09]|ZK[5789]|ZM9|Z[RTU]7)/;

test('callsign prefixes agree with cty.csv', () => {
    const entityOf = new Map(); // prefix to entity
    for (const line of readFileSync(new URL('../../docs/data/cty.csv', import.meta.url), 'utf8').split('\n')) {
        const [, entity, , , , , , , , aliases] = line.split(',');
        for (const alias of (aliases ?? '').replace(';', '').trim().split(' ')) {
            if (alias && !alias.startsWith('=')) entityOf.set(alias.replace(/[([<{~].*/, ''), entity); // = is one callsign
        }
    }
    const wrong = [];
    for (const prefix of entityOf.keys()) {
        for (const digit of /\d$/.test(prefix) ? [''] : '0123456789') {
            const call = `${prefix}${digit}AB`;
            // The longest prefix counts: ZL7 is the Chatham Islands, and ZL1 is New Zealand (ZL).
            const longest = [...Array(call.length).keys()].map((n) => call.slice(0, call.length - n)).find((start) => entityOf.has(start));
            const code = Object.keys(PART_OF).find((c) => COUNTRIES[c] && PART_OF[c].includes(entityOf.get(longest))) ?? null;
            const found = countryOfCall(call);
            if (found !== (NOT_CERTAIN.test(call) ? null : code)) wrong.push(`${call} (${entityOf.get(longest)}): ${found}, not ${code}`);
        }
    }
    assert.deepEqual(wrong, []);
});

test('Australia: 60 m is not allowed, 20 m is', () => {
    const { text, check } = checkFor('AU');
    assert.equal(text(5357000, 1500), 'TX on 60 m is not allowed in Australia');
    assert.equal(check.warningFor(5357000, 1500).claim, 'TX on 60 m');
    assert.equal(check.warningFor(5357000, 1500).kind, 'place');
    assert.equal(text(14074000, 1500), null);
});

test('UK, 60 m: the signal has to end at 5.358 MHz', () => {
    const { check, text } = checkFor('GB');
    assert.equal(text(5357000, 950), null);
    assert.equal(text(5357000, 951), 'TX above 950 Hz on 5.357 MHz is not allowed in the UK');
    const warning = check.warningFor(5357000, 1500);
    assert.equal(warning.kind, 'tx');
    assert.equal(warning.claim, 'TX above 950 Hz');
    assert.equal(warning.fixHz, 630);
    assert.equal(text(5357000, warning.fixHz), null);
    assert.equal(text(5360300, 1500), 'TX below 1700 Hz on 5.3603 MHz is not allowed in the UK');
});

test('a dial frequency with nothing allowed near it, in a band that the country has', () => {
    const { text } = checkFor('AU');
    assert.equal(text(3720000, 1500), 'TX on 3.720 MHz is not allowed in Australia');
    assert.equal(text(9000000, 1500), 'TX on 9.000 MHz is not allowed in Australia'); // in no band
});

test('a range that needs a permit', () => {
    const { check, text } = checkFor('GB');
    assert.equal(text(70600000, 1500), 'TX on 4 m in the UK needs a permit (NoV)');
    assert.equal(check.warningFor(70600000, 1500).kind, 'needs');
    // Next to one that doesn't: keep to that one.
    const { text: near, fixHz } = check.warningFor(70499000, 1500);
    assert.equal(near.replaceAll('\u00a0', ' '), 'TX above 950 Hz on 70.499 MHz in the UK needs a permit (NoV)');
    assert.ok(fixHz <= 950);
});

test('nothing is checked without a country, for another country, or without a dial frequency', () => {
    assert.equal(checkFor('').text(5357000, 1500), null);
    assert.equal(checkFor(OTHER_COUNTRY).text(5357000, 1500), null);
    assert.equal(checkFor('AU').text(null, 1500), null);
});

test('the country follows My call until another one is chosen', () => {
    const { check, store } = checkFor('');
    let changes = 0;
    check.addEventListener('change', () => changes++);
    check.setCall('VK3ABC');
    assert.equal(check.code, 'AU');
    check.setCall('VK3ABD');
    assert.equal(changes, 1);
    check.setCall('G4ABC');
    assert.equal(check.name, 'UK');
    check.choose('AU');
    check.setCall('W1AW');
    assert.equal(check.code, 'AU');
    assert.equal(store.values.country, 'AU');
    check.choose('');
    assert.equal(check.code, 'US');
    assert.equal(new CountryCheck({ store: memoryStore({ country: 'XX' }) }).chosen, ''); // not in the table any more
});

test('a confirmation is saved, for one country and one thing', () => {
    const { check, store } = checkFor('AU');
    check.confirm(check.warningFor(5357000, 1500), true);
    assert.equal(check.stops(5357000, 1500), false);
    assert.ok(check.warningFor(5357000, 1500).confirmed);
    assert.equal(check.stops(70154000, 1500), true);
    const later = new CountryCheck({ store });
    assert.equal(later.stops(5357000, 1500), false);
    later.confirm(later.warningFor(5357000, 1500), false);
    assert.equal(new CountryCheck({ store }).stops(5357000, 1500), true);
    // For the UK, "above 5.358 MHz" is also confirmed at another dial frequency, but not what is below the range.
    const uk = checkFor('GB').check;
    uk.confirm(uk.warningFor(5357000, 1500), true);
    assert.equal(uk.stops(5357000, 2000), false);
    assert.equal(uk.stops(5356900, 2000), false);
    assert.equal(uk.stops(5353000, 200), true);
    // "TX on 60 m" doesn't cover a signal above the end of the band.
    assert.equal(check.stops(5449000, 2950), true);
    // Damaged storage counts as nothing confirmed.
    assert.equal(checkFor('AU', { txConfirmed: '{' }).check.stops(5357000, 1500), true);
});

test('the dial list for a country', () => {
    const headings = (code) => {
        const groups = {};
        for (const { hz, heading } of checkFor(code).check.dialChoices()) (groups[heading ?? ''] ??= []).push(hz);
        return groups;
    };
    const au = headings('AU');
    assert.deepEqual(au['TX not allowed in Australia'], [5357000, 70154000, 222174000]);
    assert.deepEqual(au['Used in Australia'], [432313000]);
    const uk = headings('GB');
    assert.deepEqual(uk[''].slice(0, 4), [1840000, 3573000, 5357000, 7074000]); // 60 m in its place
    assert.deepEqual(uk['TX not allowed in the UK'], [222174000]);
    assert.deepEqual(headings('')['Used in some countries'], [5357000]);
    for (const code of ['', ...Object.keys(COUNTRIES)]) {
        const listed = checkFor(code).check.dialChoices().map((c) => c.hz);
        assert.deepEqual([...listed].sort(), FT8_DIAL_FREQUENCIES.map((f) => f.hz).sort(), code);
    }
});

test('Set TX to clear spot keeps to the allowed frequencies', () => {
    const { check } = checkFor('GB');
    const quiet = { rows: Array.from({ length: 80 }, () => new Uint8Array(900).fill(100)), decodes: [] };
    const input = { slots: [quiet], minFreq: 200, binHz: 3.125, allowed: (hz) => !check.stops(5357000, hz) };
    const found = findClearTxFreq({ ...input, current: 1500 });
    assert.equal(found.result, 'moved');
    assert.ok(found.hz >= 300 && found.hz <= 950, String(found.hz));
    // Every allowed frequency is occupied: still one of them.
    const busy = { ...quiet, decodes: [320, 380, 440, 500, 560, 620, 680, 740, 800, 860, 920, 980].map((freqHz) => ({ freqHz })) };
    assert.ok(findClearTxFreq({ ...input, slots: [busy], current: 1500 }).hz <= 950);
    // None of those searched is allowed: TX stays, also when it is allowed itself (200 to 250 Hz here).
    assert.deepEqual(findClearTxFreq({ ...input, allowed: (hz) => !check.stops(5357700, hz), current: 220 }), { hz: 220, result: 'notAllowed' });
});

test('the controller transmits nothing while it may not', async (t) => {
    const clock = new SlotClock({ now: () => 30000 * 1000 + 300 });
    const transmitter = new Transmitter({ clock });
    transmitter.output = null;
    let may = false;
    const qso = new QsoController({ clock, transmitter, mayTransmit: () => may });
    t.after(() => qso.halt());
    qso.setStation('VK3ABC', 'QF22');
    qso.callCq({ even: true });
    qso.setEnabled(true);
    assert.equal(qso.enabled, false);
    assert.equal(transmitter.current, null);
    may = true;
    qso.setEnabled(true);
    await Promise.resolve();
    assert.ok(transmitter.current);
    qso.halt();
    // It changes while transmit is on: the next message is not booked, and transmit goes off.
    qso.setEnabled(true);
    await Promise.resolve();
    may = false;
    transmitter.halt();
    qso.tick();
    await qso.maybeBook();
    assert.equal(qso.enabled, false);
    assert.equal(transmitter.current, null);
    may = true;
    qso.tick();
    await qso.maybeBook();
    assert.equal(transmitter.current, null); // nothing starts again by itself
    assert.ok(qso.next);                     // but the CQ is still ready
});
