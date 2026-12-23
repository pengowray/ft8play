// Kenwood TS-480 style CAT, as used by the QRP Labs QMX and the (tr)uSDX.
// Commands end with ';' and never include CR or LF (a CR switches a QMX port to terminal mode).
//
// Used here: FA (VFO A frequency, 11 digits), MD (mode: 2 = USB, 6 = FSK/Digi on a QMX),
// TX / RX (key and unkey), IF (status), ID (radio ID), OM and VN (QRP Labs model and firmware).

export const MODE = { LSB: 1, USB: 2, CW: 3, FSK: 6 };

// Time without a CAT command after which a transmitting QMX goes back to receive. Longer than an
// FT8 message (12.6 s), because the page sends no commands during one.
const QMX_TIMEOUT_S = 20;

export class KenwoodRadio {
    /** @param {import('./serial_link.js').SerialLink} link */
    constructor(link) {
        this.link = link;
        this.model = '';
        this.frequency = null;
        this.mode = null;
        this.transmitting = false;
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
            // If the cable is unplugged during a transmission, the QMX goes back to receive by
            // itself. Until it is switched off, not saved in the radio.
            await this.link.send(`QC${QMX_TIMEOUT_S};QB1;`);
        }
        await this.readStatus();
        return this.model;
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
        this.otherVfo = body[28] === '1' || body[30] === '1';
        return { frequency: this.frequency, mode: this.mode, transmitting: this.transmitting };
    }

    /**
     * Receives and transmits on VFO A, if the radio is on VFO B or in split. FA; sets VFO A only.
     * On a QMX, FR0; alone does it; a TS-480 has separate commands for receive and transmit.
     */
    async useVfoA() {
        if (!this.otherVfo) return;
        await this.link.send('FR0;FT0;');
        await this.readStatus();
    }

    async getFrequency() {
        const r = await this.link.request('FA;');
        this.frequency = Number(r.slice(2, -1));
        return this.frequency;
    }

    async setFrequency(hz) {
        await this.link.send(`FA${String(Math.round(hz)).padStart(11, '0')};`);
        await this.useVfoA();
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
