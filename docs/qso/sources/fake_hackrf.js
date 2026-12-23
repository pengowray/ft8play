// A pretend HackRF, with the parts of a WebUSB USBDevice that HackRf uses. For tests, and for trying
// the HackRF input without one (open the page with ?fake-hackrf). It receives the same simulated
// signals as the pretend RTL-SDR, and keeps the samples it is given to transmit.

import { FakeRtlProvider } from './fake_rtlsdr.js';
import { SAMPLE_RATE, OFFSET_HZ } from '../radio/hackrf.js';

const REPEAT = 10; // the simulated signals are made at a tenth of the rate, and each sample is repeated

const aborted = () => new DOMException('The transfer was cancelled.', 'AbortError');

export class FakeHackRfDevice {
    /**
     * @param {{clock: import('../slot_clock.js').SlotClock, paced?: boolean, mode?: number,
     *          version?: number[], releaseCancels?: boolean}} options
     *   paced: false takes transmit samples as fast as they come; mode: the mode it is in at first;
     *   version: USB API version; releaseCancels: false keeps transfers waiting after the interface is
     *   released, until the device is closed, as Chrome on Windows does
     */
    constructor({ clock, paced = true, mode = 0, version = [1, 1, 3], releaseCancels = true }) {
        this.clock = clock;
        this.paced = paced;
        this.mode = mode;
        this.releaseCancels = releaseCancels;
        [this.deviceVersionMajor, this.deviceVersionMinor, this.deviceVersionSubminor] = version;
        this.failing = false;  // true makes every request and transfer fail, as after unplugging
        this.changing = false; // while the interface is being claimed or released
        this.configuration = { configurationValue: 1 };
        this.hz = null;
        this.gains = {};       // by request number
        this.log = [];         // requests, e.g. 'mode 1'
        this.sent = [];        // Int8Arrays transmitted since transmit mode began
        this.transmissions = 0;
        this.pending = new Set(); // functions that cancel the waiting transfers
        this.queue = Promise.resolve();
    }

    async open() { this.opened = true; }
    async selectConfiguration() { this.mode = 0; }

    /** Claims or releases the interface. The browser refuses control requests in the meantime. */
    async changeInterface(claimed) {
        this.changing = true;
        await new Promise((r) => { setTimeout(r, 2); });
        this.changing = false;
        this.claimed = claimed;
    }

    async claimInterface() {
        if (!this.opened) throw new DOMException('The device must be opened first.', 'InvalidStateError');
        await this.changeInterface(true);
    }

    async releaseInterface() {
        await this.changeInterface(false);
        if (this.releaseCancels) this.cancelTransfers();
    }

    cancelTransfers() {
        for (const cancel of this.pending) cancel(aborted());
        this.pending.clear();
    }

    async close() {
        this.log.push('close');
        this.opened = this.claimed = false;
        this.cancelTransfers();
    }

    checkControl() {
        if (!this.opened) throw new DOMException('The device must be opened first.', 'InvalidStateError');
        if (this.changing) throw new DOMException('An operation that changes interface state is in progress.', 'InvalidStateError');
        if (this.failing) throw new DOMException('The device was disconnected.', 'NotFoundError');
    }

    /** Makes every request and transfer fail, as after unplugging. */
    fail() {
        this.failing = true;
        for (const cancel of this.pending) cancel(new DOMException('The device was disconnected.', 'NotFoundError'));
        this.pending.clear();
    }

    async controlTransferOut({ request, value, index }, data) {
        this.checkControl();
        if (request === 1) {
            this.mode = value;
            this.log.push(`mode ${value}`);
            if (value === 2) { this.sent = []; this.transmissions++; this.playedUntil = Date.now(); }
            if (value === 1) this.rtl = null;
            this.modeChanged?.();
        } else if (request === 16) {
            this.hz = data[0] * 1e6 + data[1];
            this.log.push(`tune ${this.hz}`);
            this.rtl?.setCenterFrequency(this.hz);
        } else {
            this.log.push(`${request} ${data ? [...data].join(' ') : value + index * 65536}`);
        }
        return { status: 'ok', bytesWritten: data?.byteLength ?? 0 };
    }

    async controlTransferIn({ request, index }, length) {
        this.checkControl();
        this.log.push(`read ${request}`);
        this.gains[request] = index;
        return { status: 'ok', data: new DataView(new Uint8Array(length).fill(1).buffer) };
    }

    /** Runs a transfer after the ones before it, once the HackRF is in this mode. */
    transfer(mode, fn) {
        if (!this.claimed) return Promise.reject(new DOMException('The interface must be claimed first.', 'InvalidStateError'));
        return new Promise((resolve, reject) => {
            const { pending } = this;
            pending.add(reject);
            this.queue = this.queue.then(async () => {
                while (pending.has(reject) && this.mode !== mode) await new Promise((r) => { setTimeout(r, 5); });
                if (!pending.has(reject)) return;
                const result = await fn();
                if (pending.delete(reject)) resolve(result);
            });
        });
    }

    transferIn(endpoint, length) {
        return this.transfer(1, async () => {
            if (!this.rtl) {
                this.rtl = await new FakeRtlProvider({ clock: this.clock, offsetHz: OFFSET_HZ }).get();
                await this.rtl.setSampleRate(SAMPLE_RATE / REPEAT);
                await this.rtl.setCenterFrequency(this.hz);
            }
            const slow = new Uint8Array((await this.rtl.readSamples(Math.floor(length / 2 / REPEAT))).data);
            const iq = new Int8Array(slow.length * REPEAT);
            for (let i = 0; i < iq.length / 2; i++) {
                const at = 2 * Math.floor(i / REPEAT);
                iq[2 * i] = slow[at] - 128;
                iq[2 * i + 1] = slow[at + 1] - 128;
            }
            return { status: 'ok', data: new DataView(iq.buffer) };
        });
    }

    transferOut(endpoint, data) {
        const copy = data.slice();
        return this.transfer(2, async () => {
            this.sent.push(copy);
            this.playedUntil += copy.length / 2 / SAMPLE_RATE * 1000;
            const wait = this.playedUntil - Date.now();
            if (this.paced && wait > 0) await new Promise((r) => { setTimeout(r, wait); });
            return { status: 'ok', bytesWritten: copy.length };
        });
    }
}
