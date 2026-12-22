// (tr)uSDX input for the receive panel: receive audio over the radio's USB serial port. The
// connection belongs to radio control (method 'trusdx'), which also uses it for CAT and transmit
// audio. Start receiving connects it if needed; Stop receiving leaves it connected.

import { TrusdxAudioSource } from '../../sources/trusdx_audio.js';
import { RadioControl } from '../../radio/radio_control.js';
import { bandName } from '../../bands.js';
import { formatMHz } from '../dom.js';

const TEXT = {
    help: 'Receives from a (tr)uSDX, sends transmit audio to it and controls the radio, all over one USB cable. Needs firmware 2.00u or later. When you press Start receiving, the browser asks which serial port to use.',
    connecting: 'Connecting to the (tr)uSDX (about 4 s)',
    noPort: 'No serial port chosen. Press Start receiving again and choose the (tr)uSDX\'s port in the browser\'s list.',
    noSerial: 'This browser cannot use serial ports. Open this page in Chrome or Edge on a computer.',
};

export class TrusdxInput {
    kind = 'trusdx';
    help = TEXT.help;
    levelWarning = ' · clipping';

    /** @param {{radio: RadioControl, setState: (text: string) => void}} options */
    constructor({ radio, setState }) {
        this.radio = radio;
        this.setState = setState;
        this.realSignals = !radio.fake;
        if (!RadioControl.available && !radio.fake) {
            const choice = document.querySelector('input[name="source"][value="trusdx"]');
            choice.disabled = true;
            choice.parentElement.title = TEXT.noSerial;
            choice.parentElement.classList.add('unavailable');
        }
    }

    show() {}

    async start({ clock, onAudio, onError }) {
        const { radio } = this;
        if (!radio.stream) {
            this.setState(TEXT.connecting);
            await radio.connect('trusdx');
        }
        const source = new TrusdxAudioSource({ clock, onAudio, stream: radio.stream });
        // Disconnecting the radio, or losing the connection, ends receiving.
        const onChange = () => { if (radio.stream !== source.stream) onError(radio.error); };
        const stop = source.stop.bind(source);
        source.stop = () => { radio.removeEventListener('change', onChange); stop(); };
        radio.addEventListener('change', onChange);
        source.start();
        return source;
    }

    status() {
        const { radio } = this;
        const hz = radio.frequency;
        const band = bandName(hz);
        return `Receiving from ${radio.label}${hz ? ` on ${formatMHz(hz)}${band ? ` (${band})` : ''}` : ''}`;
    }

    startError(err) {
        return err.name === 'NotFoundError' ? TEXT.noPort : err.message; // radio control's messages are complete
    }
}
