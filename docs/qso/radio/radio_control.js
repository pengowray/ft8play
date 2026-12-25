// Radio control for the page: connects over Web Serial (or a fake), keys PTT for the
// transmitter, and reads or sets the dial frequency when CAT is used. No DOM.
//
// Methods: 'vox'  no radio control (the radio keys itself from the audio)
//          'cat'  Kenwood TS-480 CAT (QMX, (tr)uSDX, Kenwood)
//          'trusdx'  CAT and audio, both ways, over a (tr)uSDX's USB serial port
//          'rts' / 'dtr'  key PTT with a serial control line (Digirig and similar)
//
// Events (CustomEvent): 'change'; 'fault', detail { message, receiving }: something failed that
// must stop a transmission. receiving is false if audio from the radio has stopped too;
// 'refused', detail { hz }: the radio stayed on another frequency than hz, the user's choice.

import { SerialLink } from './serial_link.js';
import { KenwoodRadio, MODE } from './kenwood.js';
import { FakeKenwoodPort } from './fake_kenwood.js';
import { FakeTrusdxPort } from './fake_trusdx.js';
import { TrusdxStream, PORT_OPTIONS, PORT_SIGNALS, BOOT_MS } from './trusdx_stream.js';
import { sleep } from '../timers.js';
import { isSameDial } from '../dial.js';

const RECHECK_MS = 300; // a radio may still give its old frequency just after it was tuned
const UNKEY_MS = 1000; // a command to stop transmitting that was sent this long ago has arrived

const TEXT = {
    noPort: 'No serial port was chosen. Press Connect and choose the radio\'s port.',
    portBusy: 'Could not open the serial port. Close other programs that may be using the port, such as WSJT-X or a (tr)uSDX driver, then try again.',
    lost: 'USB connection to the radio lost. Check that the cable is plugged in and the radio is on, then connect again.',
    lostInTx: 'Check the radio now: it may still be transmitting, because its USB connection was lost during a transmission. If it is transmitting, turn it off. Then plug the cable in and connect again.',
    noAnswer: 'The (tr)uSDX did not answer or sent no audio. Check that you chose the right serial port and that the radio has firmware 2.00u or later.',
    silent: 'Turn the (tr)uSDX off and on now: it may be stuck transmitting. The radio stopped sending audio, and restarting the audio failed.',
    otherVfo: 'the radio is on VFO B or in split. Press Enable transmit again to switch it to VFO A.',
    txRejected: 'Transmission stopped: the (tr)uSDX rejected the transmit audio. Try again, and if the error repeats, turn the radio off and on.',
};

export class RadioControl extends EventTarget {
    /**
     * @param {{fake?: boolean, clock?: import('../slot_clock.js').SlotClock, store?: object}} options
     *   clock: for a simulated (tr)uSDX; store: see KenwoodRadio
     */
    constructor({ fake = false, clock = null, store = null } = {}) {
        super();
        this.store = store;
        this.fake = fake;
        this.clock = clock;
        this.method = 'vox';
        this.link = null;
        this.radio = null;     // KenwoodRadio when method is 'cat' or 'trusdx'
        this.stream = null;    // TrusdxStream (audio both ways) when method is 'trusdx'
        this.connecting = false;
        this.laterHz = null;   // frequency chosen during a transmission, set after it
        this.tuningHz = null;  // frequency being set now
        this.choice = null;    // token of the latest setFrequency()
        this.port = null;
        this.pttOn = false;
        // performance.now() after which the radio has surely stopped transmitting. pttOn is not
        // enough: if the cable is unplugged, the page can halt before the port reports the loss.
        this.keyedUntil = 0;
        this.error = '';
    }

    static get available() {
        return !!navigator.serial;
    }

    get connected() {
        return this.method === 'vox' || !!this.link;
    }

    get frequency() {
        return this.radio?.frequency ?? null;
    }

    get label() {
        if (this.method === 'vox') return 'No radio control (VOX)';
        if (!this.link) return 'Not connected';
        if (this.radio) return `${this.radio.model}${this.fake ? ' (simulated)' : ''}`;
        return `${this.method.toUpperCase()} line on the serial port`;
    }

    get isQmx() {
        return this.radio?.model === 'QRP Labs QMX';
    }

    /** How PTT works now, for help text. */
    get pttDescription() {
        if (this.method === 'vox') return 'the radio\'s VOX (see Radio control)';
        if (!this.link) return 'not connected (see Radio control)';
        if (this.stream) return `the USB cable to the ${this.radio.model}`;
        if (this.radio) return `CAT commands to the ${this.radio.model}`;
        return `the serial port's ${this.method.toUpperCase()} line`;
    }

    /**
     * Must be called from a click: the browser shows its list of serial ports.
     * portFilters: lists only these ports (see navigator.serial.requestPort).
     */
    async connect(method, { baudRate = 115200, portFilters = [] } = {}) {
        if (this.connecting) throw new Error('The radio is still connecting.');
        await this.disconnect();
        this.method = method;
        this.error = '';
        if (method === 'vox') { this.changed(); return; }
        this.connecting = true;
        this.changed();
        try {
            this.port = await this.openPort(method, baudRate, portFilters);
            const link = this.link = new SerialLink(this.port);
            this.keyedUntil = 0;
            link.onLost = () => { if (this.link === link && !this.connecting) this.lost(performance.now() < this.keyedUntil ? TEXT.lostInTx : TEXT.lost); };
            if (method === 'cat') {
                this.radio = new KenwoodRadio(link, this.store);
                // The radio may still be transmitting after a crash or a lost connection. The first
                // ';' ends a command that was cut off.
                await Promise.all([link.send(';RX;'), this.radio.connect()]);
                await this.radio.useVfoA();
                await this.setDigitalMode();
            } else if (method === 'trusdx') {
                await this.connectTrusdx(link);
            } else {
                await link.setLine(method, false);
            }
        } catch (err) {
            this.error = err.name === 'NotFoundError' ? TEXT.noPort : err.message;
            await this.disconnect(true);
            throw Object.assign(new Error(this.error), { name: err.name });
        } finally {
            this.connecting = false;
            this.changed();
        }
    }

    async openPort(method, baudRate, filters) {
        const trusdx = method === 'trusdx';
        if (this.fake) return trusdx ? new FakeTrusdxPort({ clock: this.clock }) : new FakeKenwoodPort();
        const port = await navigator.serial.requestPort({ filters });
        try {
            await port.open(trusdx ? PORT_OPTIONS : { baudRate });
        } catch (err) {
            throw new Error(TEXT.portBusy, { cause: err });
        }
        return port;
    }

    async connectTrusdx(link) {
        await this.port.setSignals(PORT_SIGNALS);
        if (!this.fake) await sleep(BOOT_MS);
        const radio = new KenwoodRadio(link);
        const stream = new TrusdxStream(link, {
            onSilent: () => this.lost(TEXT.silent),
            onTxRejected: () => this.fault(TEXT.txRejected, true),
        });
        try {
            await link.send(';RX;');
            await radio.connect({ model: '(tr)uSDX' });
            await radio.setMode(MODE.USB);
            this.radio = radio;
            this.stream = stream;
            await stream.start();
        } catch (err) {
            throw new Error(TEXT.noAnswer, { cause: err });
        }
    }

    /** Sets the mode for FT8. A QMX transmits clean FSK from USB audio in its Digi (FSK) mode. */
    async setDigitalMode() {
        await this.radio.setMode(this.isQmx ? MODE.FSK : MODE.USB);
    }

    async disconnect(keepError = false) {
        const { link, stream, radio } = this;
        if (stream) await stream.stop().catch(() => {});
        else if (this.pttOn) await this.ptt(false).catch(() => {});
        else if (this.radio) link.send('RX;').catch(() => {}); // an earlier RX; may have failed. close() sends it
        radio?.restoreSettings().catch(() => {}); // after RX;
        this.forget();
        if (!keepError) this.error = '';
        await link?.close().catch(() => {});
        this.changed();
    }

    /** The connection failed: close the port, and tell the page. */
    lost(message) {
        const { link } = this;
        this.stream?.abandon();
        this.forget();
        this.error = message;
        link?.close().catch(() => {});
        this.changed();
        this.fault(message, false);
    }

    forget() {
        this.link = null;
        this.radio = null;
        this.stream = null;
        this.port = null;
        this.pttOn = false;
        this.laterHz = null;
    }

    fault(message, receiving) {
        this.dispatchEvent(new CustomEvent('fault', { detail: { message, receiving } }));
    }

    /** Tunes the radio. During a transmission, it is tuned when the transmission ends. */
    async setFrequency(hz) {
        const choice = this.choice = {};
        if (this.pttOn) { this.laterHz = hz; return null; }
        this.laterHz = null; // replaced by this one
        this.tuningHz = hz;
        let f;
        try {
            await this.stream?.settled();
            if (!this.radio) return null;
            f = await this.radio.setFrequency(hz);
            if (!isSameDial(f, hz)) {
                await sleep(RECHECK_MS);
                if (!this.radio || this.pttOn) return null; // the next refresh shows the radio's own frequency
                f = await this.radio.getFrequency();
            }
        } finally {
            if (this.tuningHz === hz) this.tuningHz = null;
        }
        this.changed();
        if (this.choice === choice && !isSameDial(f, hz)) this.dispatchEvent(new CustomEvent('refused', { detail: { hz } }));
        return f;
    }

    /** The radio's frequency, or the one it is about to be tuned to. */
    get targetHz() {
        return this.laterHz ?? this.tuningHz ?? this.frequency;
    }

    async refresh() {
        if (!this.radio || this.connecting || this.pttOn) return; // don't poll during TX
        await this.stream?.settled(); // still switching back to receive
        if (!this.radio || this.pttOn) return;
        // With an audio stream on the same port, the shorter command.
        try { await (this.stream ? this.radio.getFrequency() : this.radio.readStatus()); this.changed(); } catch { /* try again next time */ }
    }

    /** Call this before transmit is enabled: switches the radio to VFO A,
        on the same frequency, if it was changed at the radio. */
    async prepareTransmit() {
        if (!this.radio || this.stream || this.connecting || this.pttOn) return;
        await this.radio.readStatus();
        await this.radio.useVfoA();
        this.changed();
    }

    /** Keys or unkeys the transmitter. Throws if the radio can't be reached. */
    async ptt(on) {
        if (this.method === 'vox' || !this.link) { this.pttOn = on; return; }
        if (on && !this.stream && this.radio?.otherVfo) throw new Error(TEXT.otherVfo);
        this.pttOn = on;
        if (on) this.keyedUntil = Infinity;
        if (this.stream) await this.stream.key(on);
        else if (this.radio) await this.radio.ptt(on);
        else await this.link.setLine(this.method, on);
        if (!on) this.keyedUntil = performance.now() + UNKEY_MS;
        if (!on && this.laterHz && this.radio) {
            const hz = this.laterHz;
            this.laterHz = null;
            await this.setFrequency(hz).catch(() => {}); // the next refresh shows the radio's own frequency
        }
        this.changed();
    }

    /** For when the page is closing: unkeys without waiting for replies or for audio to finish. */
    unkeyNow() {
        if (this.stream) this.stream.unkeyNow();
        else this.ptt(false).catch(() => {});
    }

    changed() {
        this.dispatchEvent(new CustomEvent('change'));
    }
}
