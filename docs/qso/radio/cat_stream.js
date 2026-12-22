// Splits the bytes from a radio's serial port into CAT replies and receive audio. No DOM.
//
// CAT replies are ASCII and end with ';'. A (tr)uSDX with CAT streaming on also sends audio on
// the same port: 'US', then unsigned 8-bit samples until the next ';'. After a transmission it
// can resume the audio without 'US', so a byte that can't start a CAT reply also starts audio.
// Spec: https://dl2man.de/5-trusdx-details/ ("Supported CAT Extensions")

const SEMICOLON = 0x3b, CR = 0x0d, LF = 0x0a;
const MAX_REPLY = 64; // longer than any reply: bytes that were audio after all

/** CAT replies start with a capital letter, or '?' for a command the radio rejected. */
const startsReply = (b) => (b >= 0x41 && b <= 0x5a) || b === 0x3f;

export class CatStreamParser {
    /** @param {{onReply: (reply: string) => void, onAudio?: (bytes: Uint8Array) => void}} options */
    constructor({ onReply, onAudio = () => {} }) {
        this.onReply = onReply;
        this.onAudio = onAudio;
        this.inAudio = false;
        this.reply = '';
    }

    /** @param {Uint8Array} bytes the next bytes from the port, split anywhere */
    feed(bytes) {
        let i = 0;
        while (i < bytes.length) {
            if (this.inAudio) {
                const end = bytes.indexOf(SEMICOLON, i);
                const stop = end < 0 ? bytes.length : end;
                if (stop > i) this.onAudio(bytes.subarray(i, stop));
                if (end >= 0) this.inAudio = false;
                i = stop + 1;
                continue;
            }
            const b = bytes[i];
            if (this.reply === '' && !startsReply(b)) {
                if (b === SEMICOLON || b === CR || b === LF) i++;
                else this.inAudio = true; // this byte is the first sample
                continue;
            }
            i++;
            this.reply += String.fromCharCode(b);
            if (b === SEMICOLON) {
                const reply = this.reply;
                this.reply = '';
                this.onReply(reply);
            } else if (this.reply === 'US') {
                this.reply = '';
                this.inAudio = true;
            } else if (this.reply.length > MAX_REPLY) {
                this.reply = '';
                this.inAudio = true;
            }
        }
    }
}
