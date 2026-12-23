// node --test "tools/qso-tests/*.test.mjs"
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { SlotClock } from '../../docs/qso/slot_clock.js';
import { RadioControl } from '../../docs/qso/radio/radio_control.js';
import { FakeKenwoodPort } from '../../docs/qso/radio/fake_kenwood.js';
import { findQmxs, findQmxInputs } from '../../docs/qso/sources/qmx_audio.js';
import { QmxInput } from '../../docs/qso/ui/inputs/qmx_input.js';

const device = (kind, deviceId, label) => ({ kind, deviceId, label });
const DEVICES = [
    device('audioinput', 'default', 'Default - Microphone (QMX Transceiver)'),
    device('audioinput', 'communications', 'Communications - Microphone (QMX Transceiver)'),
    device('audioinput', 'mic', 'Built-in Audio Analog Stereo'),
    device('audioinput', 'mon', 'Monitor of QMX Transceiver Analog Stereo'),
    device('audioinput', 'in', 'QMX Transceiver Analog Stereo'),
    device('audiooutput', 'out', 'Speakers (QMX Transceiver)'),
];

test('the QMX\'s sound card is found by its name, and not through an alias', () => {
    const ids = (devices, kind) => findQmxs(devices, kind).map((d) => d.deviceId);
    assert.deepEqual(ids(DEVICES, 'audioinput'), ['in']);
    assert.deepEqual(ids(DEVICES, 'audiooutput'), ['out']);
    assert.deepEqual(ids(DEVICES.slice(0, 4), 'audioinput'), []);
});

test('without permission the devices have no names: permission is asked for, and the microphone released', async () => {
    let asked = 0, stopped = 0;
    const mediaDevices = {
        enumerateDevices: async () => (asked ? DEVICES : [device('audioinput', '', '')]),
        getUserMedia: async () => { asked++; return { getTracks: () => [{ stop: () => stopped++ }] }; },
    };
    assert.equal((await findQmxInputs(mediaDevices))[0].deviceId, 'in');
    assert.equal((await findQmxInputs(mediaDevices))[0].deviceId, 'in');
    assert.deepEqual([asked, stopped], [1, 1]);
});

/** A QmxInput with a simulated radio, and what it passes to the receive panel. */
function setUp(port = new FakeKenwoodPort({ firmware: '1_00_027' })) {
    const radio = new RadioControl({ fake: true });
    const opened = [];
    radio.openPort = async (method, baud, filters) => { opened.push([method, filters]); return port; };
    const errors = [];
    const input = new QmxInput({ radio, setState: () => {} });
    const start = () => input.start({ clock: new SlotClock(), onAudio: () => {}, onError: (message) => errors.push(message) });
    return { radio, port, opened, errors, input, start };
}

test('Start receiving connects the QMX and sets Digi mode; Stop receiving leaves it connected', async () => {
    const { radio, port, opened, errors, start } = setUp();
    const source = await start();
    assert.deepEqual(opened, [['cat', [{ usbVendorId: 0x0483 }]]]);
    assert.ok(radio.isQmx);
    assert.equal(port.mode, 6);
    await source.stop();
    assert.ok(radio.isQmx);
    port.mode = 3; // changed on the radio
    const again = await start();
    await new Promise((r) => setTimeout(r, 10));
    assert.equal(opened.length, 1, 'the port is not asked for again');
    assert.equal(port.mode, 6);
    await radio.disconnect();
    assert.equal(errors.length, 1, 'disconnecting ends receiving');
    await again.stop();
});

test('another radio, or none, on the port: an error, and nothing stays connected', async () => {
    const other = setUp(new FakeKenwoodPort({ model: 'other' }));
    await assert.rejects(other.start(), (err) => /is not a QMX/.test(other.input.startError(err)));
    assert.equal(other.radio.connected, false);
    const silent = new FakeKenwoodPort();
    silent.handle = () => null;
    const none = setUp(silent);
    await assert.rejects(none.start(), (err) => /did not answer/.test(none.input.startError(err)));
    assert.equal(none.radio.connected, false);
});

test('each failure after the radio is connected has its own message', async () => {
    const { radio, input, start } = setUp();
    const cases = [
        [Object.assign(new Error(''), { name: 'NotFoundError' }), /No audio input named QMX/],
        [Object.assign(new Error(''), { name: 'OverconstrainedError' }), /No audio input named QMX/],
        [Object.assign(new Error(''), { name: 'NotAllowedError' }), /Microphone permission was refused/],
    ];
    for (const [error, expected] of cases) assert.match(input.startError(error), expected);
    radio.openPort = async () => { throw Object.assign(new Error(''), { name: 'NotFoundError' }); };
    await assert.rejects(start(), (err) => /No serial port chosen/.test(input.startError(err)));
});
