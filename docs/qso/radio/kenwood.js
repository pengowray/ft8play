// Kenwood TS-480 style CAT, as used by the QRP Labs QMX and the (tr)uSDX.
// Commands end with ';' and never include CR or LF (a CR switches a QMX port to terminal mode).
//
// Used here: FA (VFO A frequency, 11 digits), MD (mode: 2 = USB, 6 = FSK/Digi on a QMX),
// TX / RX (key and unkey), IF (status), ID (radio ID), OM and VN (QRP Labs model and firmware).

export const MODE = { LSB: 1, USB: 2, CW: 3, FSK: 6 };

// Settings the page changes on a QMX while connected. The QMX doesn't save them when switched off.
const QMX_SETTINGS = [
    // VOX off: the page keys the QMX with commands, and the manual says not to use VOX with the timeout.
    'Q30;',
    // CAT timeout: without a CAT command for 20 s, a transmitting QMX goes back to receive, for
    // example after its cable is unplugged. Longer than an FT8 message (12.6 s), because the page
    // sends no commands during one.
    'QC20;', 'QB1;',
    // IQ mode off. With it on, the QMX sends raw I and Q samples to the computer, not received audio.
    'Q90;',
];

const setVfoA = (hz) => `FA${String(Math.round(hz)).padStart(11, '0')};`;

const SAVED_SETTINGS = 'qmxSettings'; // key in the store

export class KenwoodRadio {
    /**
     * @param {import('./serial_link.js').SerialLink} link
     * @param {{get: (key: string) => string, set: (key: string, value: string) => void}|null} [store]
     *   keeps a QMX's earlier settings, in case the page closes or the cable is unplugged before they are restored
     */
    constructor(link, store = null) {
        this.link = link;
        this.store = store;
        this.model = '';
        this.frequency = null;
        this.mode = null;
        this.transmitting = false;
        this.changedSettings = []; // commands that set a QMX's settings back to their earlier values
        this.otherVfo = false; // on VFO B or in split, so it transmits on another frequency than VFO A
    }

    /**
     * Checks the radio answers, and reads its identity, frequency and mode.
     * @param {{model?: string}} [options] model: the radio's name, if the user chose it
     */
    async connect({ model } = {}) {
        const id = await this.link.request('ID;');
        if (model) {
            this.model = model;
            await this.readStatus();
            return model;
        }
        this.model = id === 'ID020;' ? 'Kenwood TS-480 compatible' : id.slice(2, -1);
        if (await this.isQmx()) {
            this.model = 'QRP Labs QMX';
            await this.changeQmxSettings();
        }
        await this.readStatus();
        return this.model;
    }

    async changeQmxSettings() {
        const toSend = [];
        for (const wanted of QMX_SETTINGS) {
            const name = wanted.slice(0, 2);
            const before = await this.link.request(`${name};`, { timeoutMs: 400 }).catch(() => '');
            if (Number(before.slice(2, -1)) === Number(wanted.slice(2, -1)) && before.startsWith(name)) continue;
            if (new RegExp(`^${name}\\d+;$`).test(before)) this.changedSettings.push(before);
            toSend.push(wanted);
        }
        if (!toSend.length) {
            // Probably still set by this page, from a connection that ended without Disconnect.
            this.changedSettings = this.store?.get(SAVED_SETTINGS).match(/Q[3BC9]\d+;/g) ?? [];
            return;
        }
        this.store?.set(SAVED_SETTINGS, this.changedSettings.join(''));
        for (const command of toSend) await this.link.send(command);
    }

    /** Sets the QMX's settings back, for other programs. Call it when the radio is receiving. */
    async restoreSettings() {
        const commands = this.changedSettings.splice(0).join('');
        if (!commands) return;
        await this.link.send(commands);
        this.store?.set(SAVED_SETTINGS, '');
    }

    async isQmx() {
        const ask = (command) => this.link.request(command, { timeoutMs: 400 }).catch(() => '');
        if (await ask('OM;') === 'OMQC;') return true;
        // Firmware 1_00_027 answers OM with '?;', but VN with 'VN1_00_027QMX;'.
        return /QMX/.test(await ask('VN;'));
    }

    /** Reads frequency, mode and TX state from the IF reply. */
    async readStatus() {
        const r = await this.link.request('IF;');
        // IF + 11-digit frequency + 5 spaces + RIT (5) + RIT on + XIT on + bank + channel (2)
        //    + TX status + mode + VFO (0 = A) + scan + split + ...
        const body = r.slice(2, -1);
        this.frequency = Number(body.slice(0, 11));
        this.transmitting = body[26] === '1';
        this.mode = Number(body[27]);
        const vfoB = body[28] === '1', split = body[30] === '1';
        this.otherVfo = vfoB || split;
        // In split, a QMX receives on VFO A, but gives VFO B's frequency here (seen with firmware 1_00_026).
        if (split && !vfoB) await this.getFrequency();
        return { frequency: this.frequency, mode: this.mode, transmitting: this.transmitting };
    }

    /**
     * Receives and transmits on VFO A, if the radio is on VFO B or in split. VFO A is set to hz
     * first: its own frequency can be on another band than the one the radio is receiving.
     * On a QMX, FR0; alone switches to VFO A; a TS-480 has separate commands for receive and transmit.
     */
    async useVfoA(hz = this.frequency) {
        if (!this.otherVfo) return;
        await this.link.send(`${setVfoA(hz)}FR0;FT0;`);
        await this.readStatus();
    }

    async getFrequency() {
        const r = await this.link.request('FA;');
        this.frequency = Number(r.slice(2, -1));
        return this.frequency;
    }

    async setFrequency(hz) {
        if (this.otherVfo) await this.useVfoA(hz);
        else await this.link.send(setVfoA(hz));
        this.frequency = await this.getFrequency();
        return this.frequency;
    }

    async setMode(mode) {
        await this.link.send(`MD${mode};`);
        this.mode = mode;
    }

    async ptt(on) {
        await this.link.send(on ? 'TX;' : 'RX;');
        this.transmitting = on;
    }

    async close() {
        if (this.transmitting) await this.ptt(false).catch(() => {});
        await this.link.close();
    }
}
