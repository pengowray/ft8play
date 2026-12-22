// A pretend (tr)uSDX serial port with CAT streaming, with the same shape as a Web Serial port.
// For tests, and for trying the (tr)uSDX input without a radio (?fake-radio).
//
// It copies the behaviour of firmware 2.00x that trusdx_stream.js has to handle: bytes arrive at
// the speed of the serial link, TX; (rather than TX0;) doesn't accept audio, RX; straight after
// audio is ignored, and streaming stops after a transmission until UA1; or UA2; is sent.

import { Resampler } from '../dsp/resample.js';
import { TestSignalSource } from '../sources/test_signals.js';
import { RX_RATE } from './trusdx_stream.js';

const MS_PER_BYTE = 1000 * 11 / 115200;
const IGNORES_RX_MS = 50; // RX; this soon after an audio sample is ignored

/** Test signals as (tr)uSDX samples: starts sending chunks to onBytes, and returns a stop function. */
function testSignals(clock) {
    return (onBytes) => {
        const resampler = new Resampler(clock.mode.sampleRate, RX_RATE);
        const source = new TestSignalSource({
            clock,
            onAudio: (samples) => onBytes(Uint8Array.from(resampler.process(samples), (v) => {
                const b = Math.max(0, Math.min(255, Math.round(128 + 128 * v)));
                return b === 0x3b ? 0x3a : b;
            })),
        });
        source.start();
        return () => source.stop();
    };
}

export class FakeTrusdxPort {
    /**
     * @param {{clock?: import('../slot_clock.js').SlotClock, frequency?: number,
     *          signals?: (onBytes: (bytes: Uint8Array) => void) => (() => void)}} options
     *   signals: starts receive audio, for tests (default: the test signals, which need clock)
     */
    constructor({ clock, frequency = 14074000, signals = testSignals(clock) } = {}) {
        this.frequency = frequency;
        this.mode = 2;
        this.tx = false;
        this.txAcceptsAudio = false;
        this.streaming = false;
        this.log = [];           // commands received, in order
        this.transmissions = []; // { startedAt, bytes: number[], gaps } audio of each transmission; gaps: pauses over 5 ms
        this.lastSampleAt = -Infinity;
        this.lineFreeAt = 0;
        this.command = '';
        this.inAudio = false;
        this.signals = {};
        this.closed = false;
        this.encoder = new TextEncoder();
        this.readable = new ReadableStream({ start: (c) => { this.controller = c; } });
        this.writable = new WritableStream({
            write: (chunk) => {
                // The bytes reach the radio at link speed.
                const startsAt = Math.max(Date.now(), this.lineFreeAt);
                this.lineFreeAt = startsAt + chunk.length * MS_PER_BYTE;
                const copy = Uint8Array.from(chunk);
                setTimeout(() => this.receive(copy, startsAt), this.lineFreeAt - Date.now());
            },
        });
        this.stopSignals = signals((bytes) => {
            if (this.streaming && !this.tx) this.sendBytes(Uint8Array.of(0x55, 0x53, ...bytes, 0x3b)); // US ... ;
        });
    }

    sendBytes(bytes) {
        if (!this.closed) this.controller.enqueue(bytes);
    }

    send(text) {
        this.sendBytes(this.encoder.encode(text));
    }

    receive(bytes, startsAt) {
        bytes.forEach((b, i) => {
            const at = startsAt + i * MS_PER_BYTE;
            if (this.inAudio) {
                if (b === 0x3b) { this.inAudio = false; return; }
                const t = this.transmissions.at(-1);
                t.startedAt ??= at;
                if (t.bytes.length && at - this.lastSampleAt > 5) t.gaps++;
                t.bytes.push(b);
                this.lastSampleAt = at;
                return;
            }
            if (this.tx && !this.txAcceptsAudio && b >= 0x60) { this.send('E;'); return; }
            this.command += String.fromCharCode(b);
            if (this.command === 'US' && this.txAcceptsAudio) {
                this.command = '';
                this.inAudio = true;
            } else if (b === 0x3b) {
                const command = this.command;
                this.command = '';
                if (command !== ';') { this.log.push(command); this.handle(command, at); }
            }
        });
    }

    handle(command, at) {
        const name = command.slice(0, 2), arg = command.slice(2, -1);
        const frequency = String(this.frequency).padStart(11, '0');
        switch (name) {
            case 'ID': this.send('ID020;'); break;
            case 'FA':
                if (arg) this.frequency = Number(arg);
                else this.send(`FA${frequency};`);
                break;
            case 'MD':
                if (arg) this.mode = Number(arg);
                else this.send(`MD${this.mode};`);
                break;
            case 'IF': this.send(`IF${frequency}     +000000000${this.tx ? 1 : 0}${this.mode}000000 ;`); break;
            case 'UA': this.streaming = arg !== '0'; this.send(command); break;
            case 'TX':
                this.tx = true;
                this.txAcceptsAudio = arg === '0' && this.streaming;
                this.transmissions.push({ startedAt: null, bytes: [], gaps: 0 });
                break;
            case 'RX':
                if (this.tx && at - this.lastSampleAt < IGNORES_RX_MS) { this.send('?;'); break; }
                if (this.tx) this.streaming = false;
                this.tx = false;
                this.txAcceptsAudio = false;
                break;
            default: this.send('?;');
        }
    }

    async setSignals(s) { Object.assign(this.signals, s); }

    /** Like pulling out the USB cable. */
    unplug() {
        this.stopSignals();
        this.closed = true;
        this.controller.error(new Error('The device has been lost.'));
    }

    async close() {
        this.stopSignals();
        if (this.closed) return;
        this.closed = true;
        try { this.controller.close(); } catch { /* already closed */ }
    }
}
