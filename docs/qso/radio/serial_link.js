// A command link over a serial port (Web Serial, or a test double with the same shape), for CAT
// protocols where commands and replies end with ';' (Kenwood, Yaesu newer radios). Audio that a
// (tr)uSDX sends on the same port goes to onAudio (see cat_stream.js).

import { CatStreamParser } from './cat_stream.js';

const CLOSE_WRITE_MS = 1000; // longest wait for the last commands to be sent when closing

export class SerialLink {
    /**
     * @param {{readable: ReadableStream, writable: WritableStream, setSignals?: Function, close?: Function}} port
     *   an open SerialPort (or a fake with readable/writable streams)
     */
    constructor(port) {
        this.port = port;
        this.writable = port.writable;
        this.writer = this.writable.getWriter();
        this.writeFailed = false;
        this.encoder = new TextEncoder();
        this.waiters = [];      // { prefix, resolve, reject, timer }
        this.closed = false;
        this.onUnsolicited = null; // (reply: string) => void
        this.onAudio = null;       // (bytes: Uint8Array) => void
        this.onLost = null;        // (err: Error) => void: the port failed or was unplugged
        this.parser = new CatStreamParser({
            onReply: (reply) => this.dispatch(reply),
            onAudio: (bytes) => this.onAudio?.(bytes),
        });
        this.queue = Promise.resolve();
        this.reading = this.readLoop();
    }

    async readLoop() {
        let error = null;
        // After a passing error, such as a framing error or a full buffer, a Web Serial port has
        // a new readable stream. After a fatal error (unplugged), readable is null.
        for (let stream = this.port.readable; stream && !this.closed;) {
            const reader = stream.getReader();
            this.reader = reader;
            try {
                while (!this.closed) {
                    const { value, done } = await reader.read();
                    if (done) break;
                    this.parser.feed(value);
                }
                break;
            } catch (err) {
                error = err;
            } finally {
                reader.releaseLock();
            }
            stream = this.port.readable === stream ? null : this.port.readable;
        }
        if (this.closed) return;
        error ??= new Error('The serial port closed');
        this.failAll(error);
        this.onLost?.(error);
    }

    dispatch(reply) {
        const i = this.waiters.findIndex(w => reply.startsWith(w.prefix));
        if (i >= 0) {
            const [w] = this.waiters.splice(i, 1);
            clearTimeout(w.timer);
            w.resolve(reply);
        } else {
            this.onUnsolicited?.(reply);
        }
    }

    failAll(err) {
        for (const w of this.waiters.splice(0)) { clearTimeout(w.timer); w.reject(err); }
    }

    /** Sends bytes. Everything sent on the link goes out in order. */
    write(bytes) {
        this.queue = this.queue.catch(() => {}).then(() => this.writeNow(bytes));
        return this.queue;
    }

    async writeNow(bytes) {
        if (this.writeFailed) this.renewWriter();
        try {
            await this.writer.write(bytes);
        } catch (err) {
            this.writeFailed = true;
            throw err;
        }
    }

    /** After a passing write error, a Web Serial port has a new writable stream; the old one stays unusable. */
    renewWriter() {
        const { writable } = this.port;
        if (!writable || writable === this.writable) return;
        this.writer.releaseLock();
        this.writable = writable;
        this.writer = writable.getWriter();
        this.writeFailed = false;
    }

    /** Sends a command without waiting for a reply. */
    send(command) {
        return this.write(this.encoder.encode(command));
    }

    /**
     * Sends a command and waits for the reply that starts with `prefix` (by default the
     * command's first two characters).
     */
    request(command, { prefix = command.slice(0, 2), timeoutMs = 800 } = {}) {
        return new Promise((resolve, reject) => {
            const w = { prefix, resolve, reject };
            w.timer = setTimeout(() => {
                this.waiters = this.waiters.filter(x => x !== w);
                reject(new Error(`No reply to ${command}`));
            }, timeoutMs);
            this.waiters.push(w);
            this.send(command).catch(reject);
        });
    }

    /** RTS or DTR line, for interfaces that key PTT with a control line. */
    async setLine(line, on) {
        await this.port.setSignals?.({ [line === 'dtr' ? 'dataTerminalReady' : 'requestToSend']: on });
    }

    async close() {
        this.closed = true;
        this.failAll(new Error('Link closed'));
        // Closing the writer sends what is still queued; port.close() on its own would discard it,
        // and the last command may be the one that ends a transmission.
        await Promise.race([
            this.queue.catch(() => {}).then(() => this.writer.close()).catch(() => {}),
            new Promise(r => setTimeout(r, CLOSE_WRITE_MS)),
        ]);
        try { await this.reader?.cancel(); } catch { /* already closed */ }
        await this.reading;
        try { this.writer.releaseLock(); } catch { /* already released */ }
        await this.port.close?.();
    }
}
