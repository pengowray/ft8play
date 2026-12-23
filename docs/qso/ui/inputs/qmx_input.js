// QMX input for the receive panel: receives from the USB sound card of a QRP Labs QMX, and connects
// radio control (method 'cat') over the same cable. The transmit panel then sends transmit audio to
// the QMX. Stop receiving leaves the radio connected.

import { SoundCardSource } from '../../sources/sound_card.js';
import { TestSignalSource } from '../../sources/test_signals.js';
import { findQmxInputs } from '../../sources/qmx_audio.js';
import { RadioControl } from '../../radio/radio_control.js';

const PORT_FILTERS = [{ usbVendorId: 0x0483 }]; // STMicroelectronics, the QMX's processor

const TEXT = {
    help: 'Receive audio, transmit audio and radio control for a QRP Labs QMX, over one USB cable. When you press Start receiving, the browser asks for a serial port, then for a microphone, because it treats the QMX\'s audio as a microphone. Choose the QMX each time. If it has more than one serial port, choose the first.',
    connecting: 'Connecting to the QMX',
    noPort: 'No serial port chosen. Press Start receiving again and choose the QMX\'s port in the browser\'s list.',
    noAnswer: 'The QMX did not answer. Check that the QMX is on, then press Start receiving again. If the browser lists more than one port for the QMX, choose the first.',
    notQmx: 'The radio on the chosen serial port is not a QMX. Press Start receiving again and choose the QMX\'s port. For another radio, choose Sound card under Receive from, then connect the radio under Radio control.',
    noPermission: 'Microphone permission was refused. The browser needs it for the QMX\'s audio. Allow it in the browser\'s site settings, then try again.',
    noAudio: 'No audio input named QMX was found. Unplug the QMX\'s USB cable, plug it back in, then press Start receiving. To choose the audio input yourself, choose Sound card under Receive from.',
    twoQmxs: 'More than one QMX is plugged in, and the page cannot tell which audio input belongs to which radio. Unplug the other QMX, or choose Sound card under Receive from and choose the audio input yourself.',
    noSerial: 'This browser cannot use serial ports. Open this page in Chrome or Edge on a computer.',
};

export class QmxInput {
    kind = 'qmx';
    help = TEXT.help;
    levelWarning = ' · clipping';

    /** @param {{radio: RadioControl, setState: (text: string) => void}} options */
    constructor({ radio, setState }) {
        this.radio = radio;
        this.setState = setState;
        this.realSignals = !radio.fake;
        if (!RadioControl.available && !radio.fake) {
            const choice = document.querySelector('input[name="source"][value="qmx"]');
            choice.disabled = true;
            choice.parentElement.title = TEXT.noSerial;
            choice.parentElement.classList.add('unavailable');
        }
    }

    show() {}

    async start({ clock, onAudio, onError }) {
        const { radio } = this;
        this.setState(TEXT.connecting);
        if (radio.isQmx) await radio.setDigitalMode();
        else await this.connect();
        const source = radio.fake ? new TestSignalSource({ clock, onAudio }) : await this.soundCard({ clock, onAudio });
        await source.start();
        if (!radio.isQmx) { // disconnected while the browser asked for permission
            await source.stop();
            throw new Error(radio.error); // no message if the user disconnected it
        }
        // Disconnecting the radio, or losing the connection, ends receiving.
        const onChange = () => { if (!radio.isQmx) onError(radio.error); };
        const stop = source.stop.bind(source);
        source.stop = () => { radio.removeEventListener('change', onChange); return stop(); };
        radio.addEventListener('change', onChange);
        return source;
    }

    async connect() {
        const { radio } = this;
        try {
            await radio.connect('cat', { portFilters: PORT_FILTERS });
        } catch (err) {
            throw err.name === 'NotFoundError' ? new Error(TEXT.noPort) : err;
        }
        if (radio.isQmx) return;
        await radio.disconnect();
        throw new Error(TEXT.notQmx);
    }

    async soundCard(options) {
        const devices = await findQmxInputs();
        if (devices.length !== 1) throw new Error(devices.length ? TEXT.twoQmxs : TEXT.noAudio);
        return new SoundCardSource({ ...options, deviceId: devices[0].deviceId });
    }

    status() {
        return 'Receiving'; // Radio control, just below, shows that the QMX is connected
    }

    startError(err) {
        // From the audio input: there is none, or it was unplugged.
        if (err.name === 'NotFoundError' || err.name === 'OverconstrainedError') return TEXT.noAudio;
        if (err.name === 'NotAllowedError') return TEXT.noPermission;
        return /^No reply/.test(err.message) ? TEXT.noAnswer : err.message;
    }
}
