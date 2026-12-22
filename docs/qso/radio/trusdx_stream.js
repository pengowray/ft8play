// (tr)uSDX CAT streaming: receive and transmit audio over the radio's USB serial port, on the
// same connection as CAT. No DOM.
//
// Spec: https://dl2man.de/5-trusdx-details/
//   UA0;  streaming off     UA1;  on, radio's speaker on     UA2;  on, speaker off
//   Receive:  the radio sends 'US' and unsigned 8-bit samples; ';' ends them before a CAT reply.
//   Transmit: TX0; then 'US' and samples from the computer, until ';' and RX;
//
// The spec leaves out some behaviour that others measured with firmware 2.00x (W5PL's and
// jasiek's drivers: github.com/jwheeler188/W5PL-truSDX-Driver, BUG-REPORT.md, and
// github.com/jasiek/trusdx-mac-audio-bridge), and this module follows them:
//   - Transmit audio at the spec's 11520 samples/s fills the serial link completely. The radio
//     then loses bytes, RX; among them, and can stay keyed. With 2 stop bits the link itself
//     spaces the samples evenly at 115200 / 11 = 10473 samples/s, which the radio keeps up with.
//   - RX; straight after audio is often ignored: wait 200 ms first.
//   - Streaming stops after a transmission until UA2; is sent again.
//   - Only TX0; takes audio (TX; does not), and only while streaming is on. Otherwise the radio
//     answers every sample with E; and can stay keyed, so it is not keyed unless it is streaming.
//   - CAT commands during a transmission interrupt the audio, so none are sent.

import { sleep } from '../timers.js';

const BAUD = 115200;
const BITS_PER_BYTE = 11; // start bit, 8 data bits, 2 stop bits
const MS_PER_BYTE = 1000 * BITS_PER_BYTE / BAUD;

/** Receive sample rate: 7825 in the spec, 7812 measured by both drivers above. */
export const RX_RATE = 7812.5;
export const TX_RATE = BAUD / BITS_PER_BYTE;
/** Options for SerialPort.open(). The buffer holds 2 s of receive audio. */
export const PORT_OPTIONS = { baudRate: BAUD, stopBits: 2, bufferSize: 16384 };
/** RTS high keys the radio. */
export const PORT_SIGNALS = { dataTerminalReady: true, requestToSend: false };
/** The radio restarts when the port opens, and must not get commands while it starts. */
export const BOOT_MS = 3000;

const TX_LEAD_MS = 250;    // transmit audio is sent this far ahead, to cover pauses in the page
const TX_CHUNK = 210;      // bytes, about 20 ms
const TX_TAIL_MS = 50;     // silence after the message
const KEY_DELAY_MS = 50;   // from TX0; to the first sample
const QUIET_MS = 200;      // from the last sample to RX;
const SILENT_MS = 1500;    // no receive audio for this long means streaming has stopped
const MAX_TX_ERRORS = 5;   // E; replies in one transmission that mean the audio isn't accepted
// Waits before each attempt to restart streaming. The later ones are long because a radio that
// has crashed takes about 4 s to start, and a command during that time can crash it again.
const RESTART_WAITS_MS = [SILENT_MS, SILENT_MS, 6000, 8000];

/** One sample, -1 to 1, as an unsigned byte. ';' would end the audio, so ':' is sent instead. */
function toByte(v) {
    const b = Math.max(0, Math.min(255, Math.round(128 + v * 127)));
    return b === 0x3b ? 0x3a : b;
}

export class TrusdxStream {
    /**
     * @param {import('./serial_link.js').SerialLink} link
     * @param {{onSilent?: () => void, onTxRejected?: () => void}} [options]
     *   onSilent: the radio stopped sending audio and restarting the audio failed
     *   onTxRejected: the radio isn't accepting transmit audio, so the transmission must be stopped
     */
    constructor(link, { onSilent = () => {}, onTxRejected = () => {} } = {}) {
        this.link = link;
        this.onSilent = onSilent;
        this.onTxRejected = onTxRejected;
        this.onAudio = null;       // (bytes: Uint8Array) => void, while receiving
        this.lastAudio = -Infinity;
        this.waitingSince = 0;     // start of the current wait for audio
        this.restarts = 0;
        this.watchdog = null;
        this.keyWanted = false;
        this.keyed = false;
        this.txErrors = 0;
        this.booked = null;        // { samples, startsAt, level } for the next transmission
        this.feeding = null;       // token of the running feed()
        this.lineFreeAt = 0;       // when the last byte sent will have left the port
        this.chain = Promise.resolve(); // keying and restarts run one at a time
        link.onAudio = (bytes) => {
            this.lastAudio = Date.now();
            this.restarts = 0;
            this.onAudio?.(bytes);
        };
        link.onUnsolicited = (reply) => {
            if (!this.keyed || !reply.startsWith('E')) return;
            if (++this.txErrors === MAX_TX_ERRORS) this.onTxRejected();
        };
    }

    /** Runs fn after earlier keying or restarts have finished. */
    run(fn) {
        const result = this.chain.then(fn);
        this.chain = result.catch(() => {});
        return result;
    }

    /** Resolves when the radio is not being keyed, unkeyed or restarted. */
    settled() {
        return this.chain;
    }

    // ---- Receive ----

    /** Turns streaming on and waits for audio. Throws if none arrives. */
    async start() {
        await this.run(() => this.link.send(';UA2;'));
        if (!await this.audioWithin(SILENT_MS)) {
            await this.run(() => this.reset());
            if (!await this.audioWithin(SILENT_MS)) throw new Error('The (tr)uSDX is not sending audio');
        }
        this.watchdog = setInterval(() => this.checkAudio(), 250);
    }

    async audioWithin(ms) {
        const from = Date.now();
        while (Date.now() - from < ms) {
            if (this.lastAudio >= from) return true;
            await sleep(20);
        }
        return false;
    }

    /** Restarts streaming if the radio stopped sending audio while receiving. */
    checkAudio() {
        if (this.keyed || this.keyWanted || this.restarting) return;
        const silentFor = Date.now() - Math.max(this.lastAudio, this.waitingSince);
        if (silentFor < (RESTART_WAITS_MS[this.restarts] ?? SILENT_MS)) return;
        if (this.restarts >= RESTART_WAITS_MS.length) {
            clearInterval(this.watchdog);
            this.onSilent();
            return;
        }
        const first = this.restarts++ === 0;
        this.restarting = true;
        this.run(() => (first ? this.resume() : this.reset()))
            .catch(() => {}) // a failed port is reported by SerialLink.onLost
            .finally(() => { this.waitingSince = Date.now(); this.restarting = false; });
    }

    /** Back to receive, with streaming on. */
    async resume() {
        await this.link.send(';RX;');
        await sleep(100);
        await this.link.send(';UA2;');
    }

    /** Turns streaming off and on again. */
    async reset() {
        await this.link.send(';RX;;UA0;');
        await sleep(200);
        await this.link.send(';UA2;');
        await sleep(50);
        await this.link.send(';RX;');
    }

    // ---- Transmit ----

    /** Sample rate of the audio passed to book(). */
    get sampleRate() {
        return TX_RATE;
    }

    /**
     * Sets the audio of the next transmission. It is sent once the radio is keyed.
     * @param {{samples: Float32Array, startsAt: number, level: () => number}} audio
     *   startsAt: device time (ms) of the first sample; level: amplitude (0 to 1), read as it is sent
     */
    book(audio) {
        this.booked = audio;
    }

    /** Keys or unkeys the radio. Throws if the radio can't be keyed or reached. */
    key(on) {
        this.keyWanted = on;
        if (!on) this.feeding = null; // stop sending audio now
        return this.run(() => (on ? this.keyUp() : this.keyDown()));
    }

    async keyUp() {
        if (!this.keyWanted || this.keyed) return;
        if (Date.now() - this.lastAudio > 1000) {
            await this.link.send(';UA2;');
            if (!await this.audioWithin(700)) throw new Error('no receive audio from the (tr)uSDX, so it may not accept transmit audio either. Try again, and if the error repeats, turn the radio off and on.');
            if (!this.keyWanted) return;
        }
        this.txErrors = 0;
        this.keyed = true;
        await this.link.send(';TX0;');
        await sleep(KEY_DELAY_MS);
        if (!this.keyWanted) return; // keyDown() is next
        await this.link.send('US');
        this.feed().catch(() => {}); // a failed port is reported by SerialLink.onLost
    }

    /** Sends silence until the booked audio starts, then the audio, then a little silence. */
    async feed() {
        const token = this.feeding = {};
        const { samples, startsAt, level } = this.booked ?? { samples: new Float32Array(0), startsAt: 0, level: () => 0 };
        this.booked = null;
        this.lineFreeAt = Date.now();
        const lead = Math.max(0, Math.round((startsAt - this.lineFreeAt) / MS_PER_BYTE));
        const total = lead + samples.length + Math.round(TX_TAIL_MS / MS_PER_BYTE);
        for (let sent = 0; sent < total;) {
            const ahead = this.lineFreeAt - Date.now();
            if (ahead > TX_LEAD_MS) {
                await sleep(ahead - TX_LEAD_MS + 10);
                if (this.feeding !== token) return;
            }
            const chunk = new Uint8Array(Math.min(TX_CHUNK, total - sent));
            const gain = level();
            for (let i = 0; i < chunk.length; i++) chunk[i] = toByte((samples[sent + i - lead] ?? 0) * gain);
            this.lineFreeAt = Math.max(this.lineFreeAt, Date.now()) + chunk.length * MS_PER_BYTE;
            sent += chunk.length;
            await this.link.write(chunk);
            if (this.feeding !== token) return;
        }
    }

    async keyDown() {
        if (!this.keyed) return;
        await sleep(Math.max(0, this.lineFreeAt - Date.now()) + QUIET_MS);
        await this.resume();
        this.keyed = false;
        this.restarts = 0;
        this.waitingSince = Date.now();
    }

    /** For when the page is closing and there is no time to wait: asks the radio to stop transmitting. */
    unkeyNow() {
        this.keyWanted = false;
        this.feeding = null;
        this.link.send(';;RX;;RX;;RX;').catch(() => {});
    }

    /** Unkeys the radio if needed and turns streaming off. */
    async stop() {
        this.abandon();
        await this.key(false);
        await this.link.send(';UA0;');
    }

    /** The port is gone: stop without sending anything. */
    abandon() {
        clearInterval(this.watchdog);
        this.feeding = null;
        this.onAudio = null;
    }
}
