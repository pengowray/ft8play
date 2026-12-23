// Radio control panel (connect over Web Serial, status), and PTT: keying the radio when the
// transmitter starts and stops. With CAT, the radio's frequency and the page's Dial frequency
// follow each other (see dial.js for the rules).

import { RadioControl } from '../radio/radio_control.js';
import { $, store } from './dom.js';

const POLL_MS = 2000; // read the radio's frequency this often (not while transmitting)

export class RadioPanel {
    /**
     * @param {{radio: RadioControl, dial: import('../dial.js').Dial, onDisconnect: () => void, onError: (message: string) => void}} options
     *   onDisconnect: called when Disconnect is pressed, before the radio is disconnected
     */
    constructor({ radio, dial, onDisconnect, onError }) {
        this.radio = radio;
        // Why Connect failed, shown here. Other radio errors go to onError (the receive status line).
        this.connectError = '';
        this.method = $('radio-method');
        this.method.value = store.get('radioMethod', 'vox');
        $('radio-baud').value = store.get('radioBaud', '115200');

        this.method.addEventListener('change', () => { this.connectError = ''; store.set('radioMethod', this.method.value); this.render(); });
        $('radio-baud').addEventListener('change', (e) => store.set('radioBaud', e.target.value));
        $('radio-connect').addEventListener('click', async () => {
            this.connectError = '';
            try {
                await radio.connect(this.method.value, { baudRate: Number($('radio-baud').value) });
            } catch (err) {
                this.connectError = err.message;
                this.render();
            }
        });
        $('radio-disconnect').addEventListener('click', () => { onDisconnect(); radio.disconnect(); });
        // The user's Dial frequency tunes the radio; the radio's own frequency becomes the dial.
        dial.addEventListener('change', async (e) => {
            const { hz, from } = e.detail;
            if (from !== 'user' || !radio.radio || !hz || hz === radio.frequency) return;
            try { await radio.setFrequency(hz); } catch (err) { onError(`Radio: ${err.message}`); }
        });
        radio.addEventListener('change', () => {
            if (radio.radio && radio.frequency) dial.fromRadio(radio.frequency);
            this.render();
        });
        setInterval(() => radio.refresh(), POLL_MS);
        this.render();
    }

    render() {
        const { radio } = this;
        // The QMX and (tr)uSDX inputs connect the radio themselves.
        if ((radio.link || radio.connecting) && this.method.value !== radio.method) {
            this.method.value = radio.method;
            store.set('radioMethod', radio.method);
        }
        const method = this.method.value;
        const usesPort = method !== 'vox';
        const connected = !!radio.link && !radio.connecting;
        $('radio-connect').hidden = !usesPort || connected;
        $('radio-disconnect').hidden = !connected;
        // The (tr)uSDX's streaming works at one speed only.
        $('radio-baud').parentElement.hidden = !usesPort || method === 'trusdx';
        // The choices apply when connecting, so they can't be changed until Disconnect.
        this.method.disabled = $('radio-baud').disabled = connected || radio.connecting;
        $('radio-connect').disabled = radio.connecting || (!RadioControl.available && !radio.fake);
        $('radio-summary').textContent = method === 'vox' ? 'none (VOX)'
            : connected ? radio.label
            : radio.connecting ? 'connecting…'
            : 'not connected';
        let help = '';
        if (!RadioControl.available && !radio.fake && usesPort) help = 'This browser has no Web Serial. Use Chrome or Edge on a computer, or Chrome 148 or later on Android.';
        else if (method === 'vox') help = 'The page plays the transmit audio, and the radio\'s VOX must switch it to transmit. With a QMX, use Digi mode, turn on VOX in its menu, and set Output level to 100%: a QMX ignores audio below 80%.';
        else if (method === 'cat') help = radio.isQmx ? 'The page sets the QMX to Digi mode, sets its frequency and switches it between transmit and receive, over the same USB cable as the audio. After you press Stop receiving, the radio stays connected until you press Disconnect.'
            : 'For radios that use Kenwood TS-480 commands. The page sets the radio to upper sideband, sets its frequency from the Dial frequency list and switches it between transmit and receive. For a QMX, choose QMX under Receive from instead: that also sets up the QMX\'s audio.';
        else if (method === 'trusdx') help = 'Tunes the (tr)uSDX, sets it to upper sideband and switches it between transmit and receive, over the same USB cable as the audio. The radio stays connected after you press Stop receiving, and its speaker stays off until you press Disconnect.';
        else help = `Keys PTT by turning on the serial port's ${method.toUpperCase()} line while transmitting.`;
        $('radio-help').textContent = help;
        if (connected || radio.connecting) this.connectError = '';
        $('radio-error').textContent = this.connectError;
        $('radio-error').hidden = !this.connectError;
    }
}

/**
 * Keys the radio while the transmitter is on air. If the radio can't be keyed, or its connection
 * fails, transmitting stops. In test mode the radio is never keyed: transmissions only go to the simulated band.
 * @param {{transmitter: import('../tx.js').Transmitter, radio: RadioControl, testMode: () => boolean,
 *          halt: () => void, onError: (message: string) => void}} options
 */
export function connectPtt({ transmitter, radio, testMode, halt, onError }) {
    transmitter.addEventListener('ptton', async () => {
        if (testMode()) return;
        try { await radio.ptt(true); } catch (err) { halt(); onError(`PTT failed, transmit stopped: ${err.message}`); }
    });
    transmitter.addEventListener('pttoff', async () => {
        if (!radio.pttOn) return;
        try {
            await radio.ptt(false);
        } catch {
            await new Promise(r => setTimeout(r, 500)); // one retry
            try { await radio.ptt(false); } catch (err) {
                onError(`Could not unkey the radio: ${err.message}. The radio may still be transmitting. Switch it to receive with its own controls, or turn it off.`);
            }
        }
    });
    radio.addEventListener('fault', (e) => {
        halt();
        onError(e.detail.message);
    });
    // Closing the page during a transmission: halt it, and have the browser ask before closing.
    // The page is paused while the browser asks, so the normal unkeying may not run, but the
    // audio already sent plays out. If the user leaves, pagehide sends RX; after that pause, which
    // a (tr)uSDX needs (see trusdx_stream.js). Halting when Chrome asks was
    // tested with a QMX (plans/qmx-bench-test.md); sending RX from pagehide was not.
    window.addEventListener('beforeunload', (e) => {
        if (!radio.pttOn) return;
        halt();
        e.preventDefault();
    });
    window.addEventListener('pagehide', () => { halt(); radio.unkeyNow(); });
}
