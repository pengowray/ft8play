// A pretend Kenwood/QMX serial port, with the same readable/writable/setSignals shape as a
// Web Serial port. For tests, and for trying radio control without a radio (?fake-radio).

export class FakeKenwoodPort {
    /** @param {{model?: string, firmware?: string, frequency?: number}} [options] firmware: of a QMX; 1_00_027 has no OM command */
    constructor({ model = 'QMX', firmware = '1_04_010', frequency = 14074000 } = {}) {
        this.model = model;
        this.firmware = firmware;
        this.vfoAHz = frequency;
        this.maxHz = 54e6;      // it stays on its frequency when told to go above this
        this.vfoBHz = 7030000;
        this.mode = 2;
        this.tx = false;
        this.vfoB = false;
        this.split = false;
        this.settings = { Q3: '1', QB: '0', QC: '120', Q9: '1' }; // VOX, CAT timeout on, its seconds, IQ mode
        this.log = [];          // commands received, in order
        this.signals = {};
        const encoder = new TextEncoder();
        let controller;
        this.readable = new ReadableStream({ start: (c) => { controller = c; } });
        const reply = (text) => setTimeout(() => { try { controller.enqueue(encoder.encode(text)); } catch { /* closed */ } }, 5);
        const decoder = new TextDecoder();
        let pending = '';
        this.writable = new WritableStream({
            write: (chunk) => {
                pending += decoder.decode(chunk, { stream: true });
                if (pending.includes('\r')) throw new Error('CR sent: a QMX port would switch to terminal mode');
                let end;
                while ((end = pending.indexOf(';')) >= 0) {
                    const cmd = pending.slice(0, end + 1);
                    pending = pending.slice(end + 1);
                    this.log.push(cmd);
                    const r = this.handle(cmd);
                    if (r) reply(r);
                }
            },
        });
        this.closeReadable = () => { try { controller.close(); } catch { /* already closed */ } };
    }

    /** The frequency the radio is receiving or transmitting on. In split it receives on VFO A and transmits on VFO B. */
    get frequency() {
        return this.vfoB || (this.split && this.tx) ? this.vfoBHz : this.vfoAHz;
    }

    handle(cmd) {
        const name = cmd.slice(0, 2), arg = cmd.slice(2, -1);
        switch (name) {
            case 'ID': return 'ID020;';
            case 'OM': return this.model !== 'QMX' ? null : this.firmware === '1_00_027' ? '?;' : 'OMQC;';
            case 'VN': return this.model === 'QMX' ? `VN${this.firmware}QMX;` : null;
            case 'FA':
                if (Number(arg) > this.maxHz) return '?;';
                if (arg) { this.vfoAHz = Number(arg); return null; }
                return `FA${String(this.vfoAHz).padStart(11, '0')};`;
            case 'FR': if (arg === '0') this.vfoB = this.split = false; return null;
            case 'Q3': case 'QB': case 'QC': case 'Q9':
                if (this.model !== 'QMX') return '?;';
                if (arg) { this.settings[name] = arg; return null; }
                return `${name}${this.settings[name]};`;
            case 'MD':
                if (arg) { this.mode = Number(arg); return null; }
                return `MD${this.mode};`;
            case 'TX': this.tx = true; return null;
            case 'RX': this.tx = false; return null;
            case 'IF':
                // frequency, 5 spaces, RIT +0000, RIT on, XIT on, bank, channel (2), TX, mode,
                // VFO, scan, split, tone, tone number (2), space
                // In split, a QMX gives VFO B's frequency here, also while it receives on VFO A.
                return `IF${String(this.split ? this.vfoBHz : this.frequency).padStart(11, '0')}     +000000000${this.tx ? 1 : 0}${this.mode}${this.vfoB ? 1 : 0}0${this.split ? 1 : 0}000 ;`;
            default: return null;
        }
    }

    async setSignals(s) { Object.assign(this.signals, s); }
    async close() { this.closeReadable(); }
}
