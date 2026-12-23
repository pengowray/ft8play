// HackRF input for the receive panel: the gain list, tuning to the Dial frequency, and starting a
// HackRfSource (or a simulated one with ?fake-hackrf). The same HackRF can transmit, so this also
// tells the transmit output which HackRF is in use.

import { HackRf } from '../../radio/hackrf.js';
import { HackRfSource } from '../../sources/hackrf.js';
import { FakeHackRfDevice } from '../../sources/fake_hackrf.js';
import { $, disableInput, store } from '../dom.js';

export const TEXT = {
    help: 'Receives and transmits with a HackRF One over USB, in upper sideband on the chosen FT8 frequency. Set a PortaPack to HackRF mode first. The first time you press Start receiving, the browser asks which USB device to use.',
    noUsb: 'This browser cannot use USB devices. Open this page in Chrome or Edge.',
    stillOn: (reason) => `Could not stop the HackRF transmitting: ${reason}. Unplug it, and turn off a PortaPack that runs on a battery.`,
    lost: 'HackRF stopped: the USB connection was interrupted. Check the cable, then press Start receiving.',
    notChosen: 'No HackRF was chosen. Plug it in, press Start receiving, and choose it in the browser\'s list of USB devices. A PortaPack is only listed in HackRF mode.',
};
const GAINS = [0, 10, 20, 30, 40, 50, 60, 70, 80, 90, 100];
// Measured with a dummy load on 20 m: up to 40 dB the noise in the audio is the HackRF's own sampling
// noise, which would hide weak signals. At 60 dB the noise is 13 dB higher, and the level is -21 dBFS.
const DEFAULT_GAIN = 60;

export class HackRfInput {
    kind = 'hackrf';
    help = TEXT.help;
    levelWarning = ' · overloaded, choose a lower gain';

    /**
     * @param {{dial: import('../../dial.js').Dial, fake: boolean, running: () => HackRfSource|null,
     *          output: import('../../radio/hackrf_output.js').HackRfOutput, onError: (message: string) => void}} options
     *   fake: use a simulated HackRF; running: the source while this input is receiving
     */
    constructor({ dial, fake, running, output, onError }) {
        this.dial = dial;
        this.fake = fake;
        this.output = output;
        this.realSignals = !fake;
        if (!navigator.usb && !fake) disableInput(this.kind, TEXT.noUsb);

        const attempt = async (what, promise) => {
            try { await promise; } catch (err) { if (running()) onError(`Could not ${what}: ${err.message}`); }
        };
        // Follow the dial, whether the user or the radio (CAT) changed it.
        dial.addEventListener('change', ({ detail: { hz } }) => {
            const source = running();
            if (hz && source && source.dialHz !== hz) attempt('tune the HackRF', source.setDial(hz));
            output.tuned();
        });
        const gainSelect = this.gainSelect = $('hackrf-gain');
        gainSelect.replaceChildren(...GAINS.map((g) => new Option(`${g} dB`, g)));
        gainSelect.value = store.get('hackrfGain', String(DEFAULT_GAIN));
        gainSelect.addEventListener('change', () => {
            store.set('hackrfGain', gainSelect.value);
            attempt('set the gain', running()?.setGain(Number(gainSelect.value)));
        });
    }

    show(on) {
        $('hackrf-gain-field').hidden = !on;
        if (on && !this.dial.hz) this.dial.set(14074000); // the HackRF needs a frequency
    }

    async start({ clock, onAudio, onError }) {
        const hackrf = this.fake ? new HackRf(new FakeHackRfDevice({ clock })) : await HackRf.choose();
        hackrf.onError = (err) => { console.warn('HackRF:', err); onError(TEXT.lost); };
        const { output } = this;
        const source = new HackRfSource({ clock, onAudio, hackrf, dialHz: this.dial.hz, gainDb: Number(this.gainSelect.value) });
        await source.start();
        // The dial may have changed while the HackRF was starting.
        while (this.dial.hz && this.dial.hz !== source.dialHz) await source.setDial(this.dial.hz);
        output.source = source;
        const stop = source.stop.bind(source);
        source.stop = async () => {
            output.source = null;
            output.confirm(false); // something else may be connected to it next time
            try { await stop(); } catch (err) { onError(TEXT.stillOn(err.message)); }
        };
        return source;
    }

    status() {
        return `Receiving from ${this.fake ? 'simulated ' : ''}HackRF`;
    }

    startError(err) {
        if (err.name === 'NotFoundError') return TEXT.notChosen;
        if (/claim|access|busy|SecurityError/i.test(`${err.name} ${err.message}`)) {
            return `Could not open the HackRF: ${err.message}. Close any other program that is using it. On Linux, allow access to it with a udev rule.`;
        }
        return `Could not start the HackRF: ${err.message}. Unplug it, plug it in again, and press Start receiving.`;
    }
}
