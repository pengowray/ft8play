// Transmitter: turns a message into FT8 audio and plays it at the right moment in a slot.
//
// Timing (as WSJT-X): PTT on at the slot boundary, audio from 0.5 s, PTT off just after the
// audio ends (12.64 s of audio, so about 13.2 s into the slot). Times are scheduled on the
// AudioContext clock, which keeps time even when the page is in the background, rather
// than with setTimeout.
//
// PTT is not done here: listen for the events and key the radio (see radio/*.js).
// Events (CustomEvent, detail = the transmission):
//   'scheduled' a transmission is booked for a slot
//   'ptton'     key the transmitter now (at the slot boundary)
//   'audiostart' audio has started
//   'pttoff'    unkey now (audio finished, or halted)
//   'done'      the transmission is over; detail.halted is true if it was stopped early
//   'stalled'   the audio output stopped working, or the slot was missed (the computer was asleep).
//               The transmission is halted after this event

import { wsjtxEncode } from '../wsjtx/wsjtx_engine.js';
import { bitsToTones, genFt8Wave } from './ft8_wave.js';
import { txDurationSeconds } from './modes.js';
import { perfToDeviceTime } from './slot_clock.js';
import { after } from './timers.js';

const PTT_TAIL_MS = 100;        // keep PTT on this long after the audio ends
const LATE_START_MARGIN_MS = 150; // time needed to start audio when starting late
const STALLED_MS = 500;         // a transmission that is on for this long after its end is halted
const MISSED_MS = 1000;         // PTT on this late: the slot was missed

export const SOUND_CARD = 'sound card';

export class Transmitter extends EventTarget {
    /**
     * @param {{clock: import('./slot_clock.js').SlotClock}} options
     */
    constructor({ clock }) {
        super();
        this.clock = clock;
        this.mode = clock.mode;
        this.context = null;
        this.gain = null;
        this.level = 0.5;            // output amplitude, 0 to 1
        this.outputDeviceId = '';
        this.current = null;         // the scheduled or active transmission
        this.listeners = [];         // test sinks: (transmission) => void, see addLoopback()
        /**
         * Where transmit audio goes: SOUND_CARD; null for nowhere (test mode); or an object that
         * plays it itself, such as TrusdxStream: { sampleRate, book({ samples, startsAt, level }) }.
         * One without a sampleRate gets the tones instead of samples, such as HackRfOutput:
         * { book({ tones, freqHz, symbolSeconds, startsAt }) }.
         */
        this.output = SOUND_CARD;
    }

    /**
     * Packs a message as WSJT-X would. Throws if FT8 can't send this text.
     * @returns {{text: string, sent: string, c77: string, tones: Uint8Array}}
     */
    prepare(text) {
        const r = wsjtxEncode(text);
        const sent = r.msgsent;
        const normalised = text.trim().toUpperCase().replace(/\s+/g, ' ');
        // A callsign that isn't in the standard form can be sent without its prefix or suffix, and a
        // message that isn't in a standard form is cut to 13 characters.
        const plain = (t) => t.replace(/[<>]/g, '');
        if (!r.success || plain(sent) !== plain(normalised)) throw new Error(`"${normalised}" can't be sent as an FT8 message`);
        return { text: normalised, sent, c77: r.c77, tones: bitsToTones(r.c77) };
    }

    /** Must be called from a user gesture (click) the first time, so the browser allows audio. */
    async ensureAudio() {
        if (!this.context) {
            this.context = new AudioContext({ latencyHint: 'interactive' });
            this.gain = this.context.createGain();
            this.gain.gain.value = this.level;
            this.gain.connect(this.context.destination);
        }
        // Checked every time: if the output can't be opened, each attempt fails, and none of them
        // plays on the default output.
        const { context, outputDeviceId } = this;
        if (context.setSinkId && context.sinkId !== outputDeviceId) await context.setSinkId(outputDeviceId);
        if (this.context.state !== 'running') await this.context.resume();
    }

    async setOutputDevice(deviceId) {
        this.outputDeviceId = deviceId;
        if (this.context?.setSinkId) await this.context.setSinkId(deviceId || '');
    }

    setLevel(level) {
        this.level = level;
        if (this.gain) this.gain.gain.value = level;
    }

    /** Adds a receiver of transmitted audio for testing (the test-signals source uses it). */
    addLoopback(listener) {
        this.listeners.push(listener);
        return () => { this.listeners = this.listeners.filter(l => l !== listener); };
    }

    /**
     * Books a transmission in a slot.
     * @param {object} prepared from prepare()
     * @param {{slot: number, freqHz: number}} options
     */
    async schedule(prepared, { slot, freqHz }) {
        if (this.current) throw new Error('Already transmitting');
        const slotStart = this.clock.slotStart(slot);
        // Normally 0.5 s into the slot. A late start (decided just after the slot began) starts
        // as soon as possible; receivers accept signals up to about 2.5 s late.
        const audioStart = Math.max(slotStart + this.mode.txStartSeconds * 1000, this.clock.now() + LATE_START_MARGIN_MS);
        const audioEnd = audioStart + txDurationSeconds(this.mode) * 1000;
        const tx = { ...prepared, slot, freqHz, slotStart, audioStart, audioEnd, halted: false, nodes: [] };
        this.current = tx;
        this.emit('scheduled', tx);

        for (const listener of this.listeners) listener(tx);

        const { output } = this;
        if (output === SOUND_CARD) {
            try { await this.ensureAudio(); } catch (err) { this.stall(tx); throw err; }
            if (tx !== this.current) return tx; // halted while the audio output was starting
            const ctx = this.context;
            const wave = genFt8Wave(prepared.tones, { sampleRate: ctx.sampleRate, f0: freqHz, symbolSeconds: this.mode.symbolSeconds });
            const buffer = ctx.createBuffer(1, wave.length, ctx.sampleRate);
            buffer.copyToChannel(wave, 0);
            const source = ctx.createBufferSource();
            source.buffer = buffer;
            source.connect(this.gain);
            source.start(this.contextTime(audioStart));
            tx.nodes.push(source);
            // The audio clock stops if the output device fails, so PTT off also has a timer that
            // doesn't depend on it.
            const due = audioEnd + PTT_TAIL_MS + STALLED_MS;
            tx.nodes.push({ stop: after(Math.max(0, due - this.clock.now()), () => this.stall(tx)) });
        } else if (output) {
            const { sampleRate } = output;
            const { symbolSeconds } = this.mode;
            const startsAt = this.clock.toDeviceTime(audioStart);
            output.book(sampleRate ? {
                samples: genFt8Wave(prepared.tones, { sampleRate, f0: freqHz, symbolSeconds }),
                startsAt,
                level: () => this.level,
            } : { tones: prepared.tones, freqHz, symbolSeconds, startsAt });
        }
        // With a sound card, event timers run on the audio clock (silent sources that end at the
        // right moments).
        // In device time, which corrections of the clock from decodes don't change.
        const pttDue = Math.max(this.clock.toDeviceTime(slotStart), this.clock.deviceNow());
        this.at(slotStart, () => {
            if (this.clock.deviceNow() > pttDue + MISSED_MS) this.stall(tx);
            else this.emit('ptton', tx);
        });
        this.at(audioStart, () => this.emit('audiostart', tx));
        this.at(audioEnd + PTT_TAIL_MS, () => this.finish(tx));
        return tx;
    }

    /** Stops the current transmission now (audio and PTT). */
    halt() {
        const tx = this.current;
        if (!tx) return;
        tx.halted = true;
        this.finish(tx);
    }

    stall(tx) {
        if (tx !== this.current) return;
        this.emit('stalled', tx);
        this.halt();
    }

    finish(tx) {
        if (tx !== this.current) return;
        for (const node of tx.nodes) {
            try { node.onended = null; node.stop(); } catch { /* already stopped */ }
        }
        this.current = null;
        this.emit('pttoff', tx);
        this.emit('done', tx);
    }

    /** AudioContext time (s) for a corrected clock time (ms). */
    contextTime(ms) {
        const ctx = this.context;
        const deviceMs = this.clock.toDeviceTime(ms);
        const ts = ctx.getOutputTimestamp?.();
        if (ts && ts.performanceTime) {
            // contextTime is the sample being heard now; performanceTime is when.
            return ts.contextTime + (deviceMs - perfToDeviceTime(ts.performanceTime)) / 1000;
        }
        return ctx.currentTime + (deviceMs - Date.now()) / 1000 - (ctx.outputLatency || ctx.baseLatency || 0);
    }

    /** Runs fn at a corrected clock time: on the audio clock with a sound card, else with a timer. */
    at(ms, fn) {
        const tx = this.current;
        if (this.context && this.output === SOUND_CARD) {
            const node = this.context.createConstantSource();
            node.offset.value = 0;
            node.connect(this.gain);
            node.onended = () => { if (!tx.halted) fn(); };
            node.start();
            // 'ended' comes when the output device is given the audio, not when it is heard, so the
            // output latency that contextTime() allows for doesn't belong here.
            node.stop(this.context.currentTime + Math.max(0, ms - this.clock.now()) / 1000);
            tx.nodes.push(node);
        } else {
            const cancel = after(Math.max(0, ms - this.clock.now()), () => { if (!tx.halted) fn(); });
            tx.nodes.push({ stop: cancel });
        }
    }

    emit(type, detail) {
        this.dispatchEvent(new CustomEvent(type, { detail }));
    }
}
