// HackRF One over WebUSB: receives IQ samples, and transmits FT8 as IQ samples. No DOM.
//
// The requests follow libhackrf (host/libhackrf/src/hackrf.c in
// github.com/greatscottgadgets/hackrf), and the comments about the firmware follow
// firmware/hackrf_usb/usb_api_transceiver.c there.
//
//   - The HackRF receives or transmits, not both at once.
//   - When samples stop coming during a transmission, for example because the page crashed, firmware
//     from release 2022.09.1 (USB API 1.06) sends zeros, so the FT8 signal stops. The HackRF stays in
//     transmit mode until the next mode command, with only a weak carrier at the tuned frequency
//     (LO leakage). Older firmware repeats the last 7 ms of the signal until then, so the page
//     doesn't transmit with it (canTransmit).
//   - Leaving transmit mode stops the signal at once if the firmware is older than USB API 1.12 or
//     has been asked for its buffer size. Otherwise it first sends the samples it still has (about 10 ms).
//
// The tuned frequency is OFFSET_HZ above the dial frequency, which keeps the HackRF's own carrier
// out of the received audio, and inside the band for the usual FT8 frequencies.
//
// The 14 dB RF amplifier stays off: for transmitting to limit the power, and for receiving because
// strong signals can damage it.

import { Ft8Synth } from '../ft8_wave.js';

export const SAMPLE_RATE = 2400000; // 50 x 48 kHz. Below 2 MHz, the HackRF's filter lets other signals fold in
export const OFFSET_HZ = 8000;
export const MAX_TX_GAIN_DB = 47;
export const MAX_RX_GAIN_DB = 102;

const FILTERS = [{ vendorId: 0x1d50, productId: 0x6089 }];
const REQUEST = {
    MODE: 1, SAMPLE_RATE: 6, FILTER: 7, FREQUENCY: 16, AMP: 17, LNA_GAIN: 19, VGA_GAIN: 20, TX_GAIN: 21,
    ANTENNA_POWER: 23, BUFFER_SIZE: 61,
};
const MODE = { OFF: 0, RECEIVE: 1, TRANSMIT: 2 };
const FILTER_HZ = 1750000; // the narrowest
const IN = 1, OUT = 2;     // endpoints

const RX_BYTES = 262144;   // per transfer, about 55 ms
const RX_TRANSFERS = 4;
const TX_BYTES = 65536;    // per transfer, about 14 ms
const TX_TRANSFERS = 20;   // about 270 ms, to cover pauses in the page
const CANCEL_MS = 100;     // time for waiting transfers to end after the interface is released
const SLOW = 50;           // the FT8 phase is computed for every 50th sample, and is a straight line between
const TX_PEAK = 100;       // of 127

/**
 * FT8 as signed 8-bit IQ samples, with silence before and after, a block at a time. There is at least
 * TX_BYTES of silence at the end, so that nothing of the signal is left in the HackRF's buffer.
 */
export class Ft8Iq {
    /**
     * @param {ArrayLike<number>} tones
     * @param {{f0: number, lead: number, symbolSeconds?: number}} options
     *   f0: frequency of tone 0 relative to the tuned frequency (Hz); lead: samples of silence first
     */
    constructor(tones, { f0, lead, symbolSeconds = 0.16 }) {
        this.synth = new Ft8Synth(tones, { sampleRate: SAMPLE_RATE / SLOW, f0, symbolSeconds });
        this.lead = lead;
        this.next = 0;   // sample
        this.phase = 0;
        this.end = lead + this.synth.length * SLOW;
    }

    get done() { return this.next >= this.end + TX_BYTES / 2; }

    /** @returns {Int8Array} the next n samples, as I and Q in turn; silence after the end */
    block(n) {
        const out = new Int8Array(2 * n);
        const { synth, lead, end } = this;
        let i = Math.max(0, lead - this.next);
        while (i < n && this.next + i < end) {
            // One step of the slow rate, or the part of it that is in this block.
            const at = this.next + i - lead;
            const slow = Math.floor(at / SLOW);
            const count = Math.min(SLOW - at % SLOW, n - i);
            const step = synth.dphi(slow) / SLOW;
            const amplitude = TX_PEAK * this.ramp(at / SLOW);
            let re = amplitude * Math.cos(this.phase), im = amplitude * Math.sin(this.phase);
            const c = Math.cos(step), s = Math.sin(step);
            for (let k = 0; k < count; k++, i++) {
                out[2 * i] = Math.round(re);
                out[2 * i + 1] = Math.round(im);
                const next = re * c - im * s;
                im = re * s + im * c;
                re = next;
            }
            this.phase = (this.phase + step * count) % (2 * Math.PI);
        }
        this.next += n;
        return out;
    }

    /** The raised-cosine ramp at both ends of the message, as in genFt8Wave. */
    ramp(at) {
        const { nramp, length } = this.synth;
        const x = Math.min(at, length - at) / nramp;
        return x >= 1 ? 1 : (1 - Math.cos(Math.PI * x)) / 2;
    }
}

export class HackRf {
    /**
     * The HackRF that this page was allowed to use before, if one is plugged in. Otherwise the browser
     * shows its list of USB devices, so this must be called from a click.
     */
    static async choose(usb = navigator.usb) {
        const allowed = (await usb.getDevices()).filter((d) => FILTERS.some((f) => f.vendorId === d.vendorId && f.productId === d.productId));
        return new HackRf(allowed.length === 1 ? allowed[0] : await usb.requestDevice({ filters: FILTERS }));
    }

    /** @param {USBDevice} device */
    constructor(device) {
        this.device = device;
        this.onSamples = null;     // (iq: Int8Array) => void, while receiving
        this.onError = null;       // (err: Error) => void: the USB connection failed
        this.mode = MODE.OFF;
        this.tunedHz = null;
        this.txGainDb = 0;
        this.run = null;           // token of the running receive or transmit loop
        this.closed = false;
        this.api = 0;              // USB API version, e.g. 113 for 1.13
        this.waiting = new Set();  // USB transfers that haven't ended
        this.releaseCancels = true; // whether releasing the interface ends them; see idle()
        this.chain = Promise.resolve(); // mode changes run one at a time
    }

    async open() {
        const { device } = this;
        await device.open();
        if (device.configuration?.configurationValue !== 1) await device.selectConfiguration(1);
        await device.claimInterface(0);
        await this.setMode(MODE.OFF); // it may still be in transmit mode after a crash
        this.api = device.deviceVersionMajor * 100 + device.deviceVersionMinor * 10 + device.deviceVersionSubminor;
        // Asking for the buffer size makes newer firmware leave transmit mode at once.
        if (this.api >= 112) await this.read(REQUEST.BUFFER_SIZE, 0, 4);
        await this.write(REQUEST.SAMPLE_RATE, 0, 0, new Uint32Array([SAMPLE_RATE, 1]));
        await this.write(REQUEST.FILTER, FILTER_HZ & 0xffff, FILTER_HZ >> 16);
        await this.write(REQUEST.AMP, 0);
        await this.write(REQUEST.ANTENNA_POWER, 0).catch(() => {}); // not on every board
    }

    /** Whether the firmware stops the signal when samples stop coming (see the top of this file). */
    get canTransmit() { return this.api >= 106; }

    // ---- Control requests ----

    async write(request, value, index = 0, data) {
        const setup = { requestType: 'vendor', recipient: 'device', request, value, index };
        const r = await (data ? this.device.controlTransferOut(setup, data) : this.device.controlTransferOut(setup));
        if (r.status !== 'ok') throw new Error(`the HackRF did not accept command ${request}`);
    }

    async read(request, index, length) {
        const r = await this.device.controlTransferIn({ requestType: 'vendor', recipient: 'device', request, value: 0, index }, length);
        if (r.status !== 'ok') throw new Error(`the HackRF did not accept command ${request}`);
        return r.data;
    }

    async setGain(request, db) {
        const r = await this.read(request, db, 1);
        if (!r.getUint8(0)) throw new Error('the HackRF did not accept the gain');
    }

    async setMode(mode) {
        if (mode === MODE.TRANSMIT) this.mode = mode; // also if this fails: it may be transmitting
        await this.write(REQUEST.MODE, mode);
        this.mode = mode;
    }

    async tune(hz) {
        this.tunedHz = hz;
        await this.write(REQUEST.FREQUENCY, 0, 0, new Uint32Array([Math.floor(hz / 1e6), hz % 1e6]));
    }

    /** Receive gain in dB, 0 to 102, shared between the HackRF's two gain stages. */
    setRxGain(db) {
        const lna = Math.min(40, 8 * Math.round(db * 0.5 / 8)); // steps of 8 dB
        const vga = Math.min(62, 2 * Math.round((db - lna) / 2)); // steps of 2 dB
        // After any mode change: the browser refuses requests while the interface is being released.
        return this.after(async () => {
            if (this.closed) return;
            await this.setGain(REQUEST.LNA_GAIN, lna);
            await this.setGain(REQUEST.VGA_GAIN, vga);
        });
    }

    /** Transmit gain in dB, 0 to 47. Applies at once during a transmission, or else to the next one. */
    setTxGain(db) {
        this.txGainDb = Math.max(0, Math.min(MAX_TX_GAIN_DB, Math.round(db)));
        return this.after(async () => {
            if (!this.closed && this.mode === MODE.TRANSMIT) await this.setGain(REQUEST.TX_GAIN, this.txGainDb);
        });
    }

    // ---- Receive and transmit ----

    /** Runs fn after earlier mode changes have finished. */
    after(fn) {
        const result = this.chain.then(fn);
        this.chain = result.catch(() => {});
        return result;
    }

    /** Stops receiving or transmitting, and drops the USB transfers that are waiting. */
    async idle() {
        this.run = null;
        await this.setMode(MODE.OFF);
        if (!this.waiting.size) return;
        // Transfers can't be cancelled one by one. Transmit samples left waiting would be sent at the
        // start of the next transmission. Releasing the interface cancels them, except in Chrome on
        // Windows, where only closing the device does (usb_device_handle_win.cc in Chromium). Closing
        // it doesn't change the HackRF's settings.
        const { device } = this;
        if (this.releaseCancels) {
            await device.releaseInterface(0);
            this.releaseCancels = await this.transfersEnded();
        }
        if (!this.releaseCancels) {
            await device.close();
            if (!await this.transfersEnded()) throw new Error('its USB transfers could not be cancelled');
            await device.open();
        }
        await device.claimInterface(0);
    }

    /** Whether all transfers end within CANCEL_MS. */
    transfersEnded() {
        return Promise.race([
            Promise.allSettled([...this.waiting]).then(() => true),
            new Promise((resolve) => { setTimeout(resolve, CANCEL_MS, false); }),
        ]);
    }

    /** Keeps track of a USB transfer until it ends. */
    track(transfer) {
        this.waiting.add(transfer);
        const ended = () => { this.waiting.delete(transfer); };
        transfer.then(ended, ended);
        return transfer;
    }

    /** Receives, tuned for this dial frequency. Also retunes. */
    receive(dialHz) {
        return this.after(async () => {
            if (this.closed) return;
            if (this.mode !== MODE.RECEIVE) {
                await this.idle();
                await this.tune(dialHz + OFFSET_HZ);
                await this.setMode(MODE.RECEIVE);
                this.readLoop();
            } else {
                await this.tune(dialHz + OFFSET_HZ);
            }
        });
    }

    readLoop() {
        const run = this.run = {};
        const read = async () => {
            while (this.run === run) {
                const r = await this.track(this.device.transferIn(IN, RX_BYTES));
                if (this.run !== run) return;
                if (r.status !== 'ok') throw new Error(`USB transfer: ${r.status}`);
                this.onSamples?.(new Int8Array(r.data.buffer, r.data.byteOffset, r.data.byteLength));
            }
        };
        // Transfers finish in the order they were started, so the samples stay in order.
        for (let i = 0; i < RX_TRANSFERS; i++) read().catch((err) => this.fail(run, err));
    }

    /**
     * Transmits an FT8 message. Resolves when the HackRF is in transmit mode; call receive() or stop()
     * at the end, or to stop early.
     * @param {{tones: ArrayLike<number>, dialHz: number, audioHz: number, startsAt: number, symbolSeconds: number}} message
     *   audioHz: audio frequency of tone 0; startsAt: device time (ms) of the first symbol
     * @param {() => boolean} [cancelled] checked before the HackRF goes into transmit mode
     */
    transmit({ tones, dialHz, audioHz, startsAt, symbolSeconds }, cancelled = () => false) {
        return this.after(async () => {
            if (this.closed) throw new Error('the HackRF is not connected');
            if (!this.canTransmit) throw new Error('the HackRF\'s firmware is too old to transmit with this page');
            if (cancelled()) return;
            await this.idle();
            await this.tune(dialHz + OFFSET_HZ);
            await this.setGain(REQUEST.TX_GAIN, this.txGainDb);
            if (cancelled()) return;
            await this.setMode(MODE.TRANSMIT);
            const run = this.run = {};
            const lead = Math.max(0, Math.round((startsAt - Date.now()) / 1000 * SAMPLE_RATE));
            const wave = new Ft8Iq(tones, { f0: audioHz - OFFSET_HZ, lead, symbolSeconds });
            const send = async () => {
                while (this.run === run && !wave.done) {
                    const r = await this.track(this.device.transferOut(OUT, wave.block(TX_BYTES / 2)));
                    if (this.run === run && r.status !== 'ok') throw new Error(`USB transfer: ${r.status}`);
                }
            };
            for (let i = 0; i < TX_TRANSFERS; i++) send().catch((err) => this.fail(run, err));
        });
    }

    /** Stops receiving or transmitting. */
    stop() {
        this.run = null; // no more samples, also while an earlier mode change is running
        return this.after(() => this.idle());
    }

    fail(run, err) {
        if (this.run !== run || this.closed) return; // the transfers were dropped on purpose
        this.run = null;
        this.onError?.(err);
    }

    /** For when the page is closing: leaves transmit mode without waiting for anything. */
    stopNow() {
        this.run = null;
        this.write(REQUEST.MODE, MODE.OFF).catch(() => {});
    }

    /** Throws if the HackRF was transmitting and can't be stopped. */
    async close() {
        if (this.closed) return;
        this.closed = true;
        this.run = null;
        let error = null;
        await this.after(async () => {
            const transmitting = this.mode === MODE.TRANSMIT;
            try {
                await this.setMode(MODE.OFF).catch(() => this.setMode(MODE.OFF));
            } catch (err) {
                if (transmitting) error = err;
            }
        });
        await this.device.close().catch(() => {});
        if (error) throw error;
    }
}
