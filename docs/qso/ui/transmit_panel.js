// Transmit panel: QSO state, Call CQ / Answer / Stop, the six standard messages, transmit
// settings (frequency, even or odd slots, audio output, level), and the banner at the bottom of
// the window, which has Halt TX.

import { SOUND_CARD } from '../tx.js';
import { STATE } from '../sequencer.js';
import { TX_FREQ_MIN_HZ, TX_FREQ_MAX_HZ } from '../tx_freq.js';
import { PARTNER } from '../sources/test_signals.js';
import { senderOf } from '../../ft8_parts.js';
import { utcTime } from '../band_activity.js';
import { $, store } from './dom.js';

const RESULT_MS = 10000; // how long the result of Set TX to clear spot is shown
const BANNER_AFTER_MS = 2000; // the banner stays this long after transmit is turned off

// Short enough for one line with a callsign of up to 8 characters, or the buttons below move when
// the state changes.
const STATE_TEXT = {
    [STATE.IDLE]: () => 'Not in a QSO',
    [STATE.CQ]: () => 'Calling CQ, waiting for a reply',
    [STATE.CALLING]: (s) => `Calling ${s.dxCall}, waiting for a report`,
    [STATE.REPORT_SENT]: (s) => `QSO with ${s.dxCall} · report ${s.sentReport} sent`,
    [STATE.ROGER_SENT]: (s) => `QSO with ${s.dxCall} · report ${s.rcvdReport} received`,
    [STATE.SIGNING_OFF]: (s) => `QSO with ${s.dxCall} · signing off`,
    [STATE.DONE]: (s) => `QSO with ${s.dxCall} complete and logged`,
};

const STOPS_SENDING = 'Stops sending at once and turns transmit off.';
/** The button that drops the CQ or QSO: { label, title }, or null if there is nothing to drop. */
function dropButton(qso) {
    if (qso.qsoWith) return { label: 'Abandon QSO', title: "Stops sending at once; the QSO is not logged and can't be continued." };
    if (qso.state === STATE.CQ) return { label: 'Stop CQ', title: STOPS_SENDING };
    if (qso.state === STATE.CALLING) return { label: 'Stop calling', title: STOPS_SENDING };
    return null; // also when the QSO is logged and only my 73 is left to send
}

// What is missing (see QsoController.blocker): the field to fill in, and the text.
const BLOCKED = {
    call: { field: 'my-call', text: (action) => `Enter My call to ${action}` },
    grid: { field: 'my-grid', text: (action) => `Enter My grid, such as FN42, to ${action}` },
};

/** The text for what is missing, as a button that goes to the field; or null. */
function blockerLink(blocker, action) {
    if (!blocker) return null;
    const { field, text } = BLOCKED[blocker];
    const button = Object.assign(document.createElement('button'), { type: 'button', className: 'link', textContent: text(action) });
    button.addEventListener('click', () => $(field).focus()); // also scrolls to it
    return button;
}

export class TransmitPanel {
    /**
     * @param {{clock: import('../slot_clock.js').SlotClock, transmitter: import('../tx.js').Transmitter,
     *          qso: import('../qso_controller.js').QsoController, radio: import('../radio/radio_control.js').RadioControl,
     *          testMode: () => boolean, waterfall: import('../waterfall.js').Waterfall,
     *          onError: (message: string) => void, onAnswerChange: (answer: object) => void,
     *          onDeselect: () => void, onSetClear: () => string|null}} options
     *   onAnswerChange: the Answer button for the selected message (see BandActivity.setAnswer)
     *   onSetClear: moves the transmit frequency to a clear spot, and returns the text of the result
     *   onDeselect: the selected message's QSO is complete, so it is no longer selected
     */
    constructor({ clock, transmitter, qso, radio, testMode, waterfall, onError, onAnswerChange, onDeselect, onSetClear }) {
        Object.assign(this, { clock, transmitter, qso, radio, testMode, waterfall, onError, onAnswerChange, onDeselect, onSetClear });
        this.selectedDecode = null;
        this.answered = null; // the last decode answered
        this.bannerUntil = 0; // performance.now() when the banner goes
        this.setUpSettings();
        this.setUpButtons();
        this.txRows = this.createTxRows();
        this.keepBannerInView();
        new IntersectionObserver(([e]) => { this.enableInView = e.isIntersecting; }, { threshold: 1 }).observe($('tx-enable'));
        qso.addEventListener('change', () => this.render());
        radio.addEventListener('change', () => this.renderHelp());
    }

    setUpSettings() {
        const { transmitter, qso } = this;
        const txFreq = $('tx-freq');
        txFreq.value = store.get('txFreq', '1500');
        txFreq.addEventListener('change', () => this.setTxFreq(Number(txFreq.value)));
        this.setTxFreq(Number(txFreq.value));

        const level = $('tx-level');
        level.value = store.get('txLevel', '0.5');
        const applyLevel = () => {
            transmitter.setLevel(Number(level.value));
            $('tx-level-value').textContent = `${Math.round(level.value * 100)}%`;
            this.renderSettingsSummary();
        };
        level.addEventListener('input', () => { applyLevel(); store.set('txLevel', level.value); });
        applyLevel();

        $('tx-parity').value = store.get('txParity', 'even');
        $('tx-parity').addEventListener('change', (e) => {
            store.set('txParity', e.target.value);
            if (qso.seq) qso.seq.txEven = e.target.value === 'even';
            this.render();
        });

        const listen = $('cq-listen');
        listen.checked = store.get('cqListen', 'on') === 'on';
        qso.listenBetweenCqs = listen.checked;
        listen.addEventListener('change', () => {
            store.set('cqListen', listen.checked ? 'on' : 'off');
            qso.listenBetweenCqs = listen.checked;
            pause.disabled = !listen.checked;
            this.render();
        });
        const pause = $('cq-pause'); // decided from the slot without a CQ, so only together with listening
        pause.checked = store.get('cqPause', 'off') === 'on';
        pause.disabled = !listen.checked;
        qso.pauseCqIfOccupied = pause.checked;
        pause.addEventListener('change', () => {
            store.set('cqPause', pause.checked ? 'on' : 'off');
            qso.pauseCqIfOccupied = pause.checked;
        });

        $('tx-output').addEventListener('change', async (e) => {
            store.set('txOutput', e.target.value);
            this.renderHelp();
            try {
                await transmitter.setOutputDevice(e.target.value);
            } catch (err) {
                this.onError(`Could not use audio output "${e.target.selectedOptions[0]?.textContent}": ${err.message}`);
            }
        });
        transmitter.outputDeviceId = store.get('txOutput');
        this.fillOutputList();
    }

    /** Sets my transmit audio frequency, from the field or a click in the waterfall. */
    setTxFreq(value) {
        const hz = Math.max(TX_FREQ_MIN_HZ, Math.min(TX_FREQ_MAX_HZ, Math.round(value || 1500)));
        $('tx-freq').value = hz;
        store.set('txFreq', hz);
        this.qso.setTxFreq(hz);
        this.waterfall.setTxFreq(hz);
        this.renderSettingsSummary();
    }

    /** Whether I send in even slots: the choice in the settings, or what the QSO uses. */
    get txEven() { return $('tx-parity').value === 'even'; }

    /** Marks the transmit frequency as used by other stations. */
    setTxOccupied(occupied, by = null) {
        this.txOccupied = occupied;
        this.txOccupant = by;
        this.renderSettingsSummary();
        if (this.qso.cqPaused) this.render();
    }

    async fillOutputList() {
        if (!navigator.mediaDevices?.enumerateDevices) return;
        const outputs = (await navigator.mediaDevices.enumerateDevices()).filter(d => d.kind === 'audiooutput' && d.deviceId !== 'default');
        const select = $('tx-output');
        const saved = store.get('txOutput');
        select.replaceChildren(new Option('Default output', ''), ...outputs.map((d, i) => new Option(d.label || `Output ${i + 1}`, d.deviceId, false, d.deviceId === saved)));
        if (!('setSinkId' in AudioContext.prototype)) select.disabled = true;
        this.renderHelp(); // it names the output
    }

    /** Keeps the banner, with Halt TX, above a phone's keyboard. Most browsers make the page shorter
        while the keyboard is open (interactive-widget in index.html); Safari on iPhone doesn't. */
    keepBannerInView() {
        const view = window.visualViewport;
        if (!view) return;
        const update = () => {
            const hidden = view.scale > 1.01 ? 0 : Math.max(0, window.innerHeight - view.height - view.offsetTop);
            document.documentElement.style.setProperty('--keyboard', `${hidden}px`);
        };
        view.addEventListener('resize', update);
        view.addEventListener('scroll', update);
    }

    setUpButtons() {
        const { transmitter, qso } = this;
        $('tx-enable').addEventListener('click', async () => {
            if (qso.enabled) return; // "Transmit enabled" is a state; Halt TX turns it off
            if (transmitter.output === SOUND_CARD) {
                try {
                    await transmitter.ensureAudio();
                } catch (err) {
                    this.onError(`Audio output failed, transmit not enabled: ${err.message}`);
                    return;
                }
            }
            qso.setEnabled(true);
        });
        $('call-cq').addEventListener('click', () => qso.callCq({ even: $('tx-parity').value === 'even' }));
        $('answer').addEventListener('click', () => this.answerSelected());
        $('tx-banner-show').addEventListener('click', () => $('tx-enable').scrollIntoView({ block: 'center', behavior: 'smooth' }));
        $('stop-qso').addEventListener('click', () => qso.stopQso());
        document.querySelectorAll('[data-halt]').forEach((b) => b.addEventListener('click', () => this.halt()));
        document.addEventListener('keydown', (e) => {
            if (e.key !== 'Escape') return;
            // Escape also closes an open dialog or popover. Then it halts only if a transmission is
            // on or about to start: a dialog blocks the Halt TX button, so Escape has to work.
            const closesSomething = document.querySelector('dialog[open], :popover-open');
            if (transmitter.current || (qso.enabled && !closesSomething)) this.halt();
        });
    }

    /** The rows Tx1 to Tx6. They are created once, so that a press doesn't lose the keyboard focus. */
    createTxRows() {
        const rows = ['tx1', 'tx2', 'tx3', 'tx4', 'tx5', 'tx6'].map((key) => {
            const li = document.createElement('li');
            li.innerHTML = `<button type="button"><span class="tx-key">${key.replace('tx', 'Tx')}</span><span></span><span class="tx-tag"></span></button>`;
            const button = li.firstChild;
            const [, text, tag] = button.children;
            button.title = 'Make this message the next one sent. A transmission in progress finishes first.';
            button.addEventListener('click', () => this.qso.choose(key));
            return { key, li, button, text, tag };
        });
        $('tx-messages').querySelector('ol').replaceChildren(...rows.map((r) => r.li));
        return rows;
    }

    /** The settings' values, for the line that opens them. */
    renderSettingsSummary() {
        $('tx-settings-summary').textContent = `${this.qso.txFreqHz} Hz${this.txOccupied ? ' (occupied)' : ''}, ${$('tx-parity').value} slots`;
        $('tx-settings-level').textContent = `, level ${$('tx-level-value').textContent}`;
        $('tx-settings-level').classList.toggle('no-room', !!this.txOccupied);
        const key = `${this.qso.txFreqHz} ${this.txEven}`;
        if (key !== this.txKey) { this.txKey = key; this.onTxChange?.(); }
    }

    /** Stops any transmission now and turns Enable transmit off. */
    halt() {
        this.qso.halt();
    }

    /** Set TX to clear spot, here as well: the button and its result can be out of view. */
    setClearLink() {
        const button = Object.assign(document.createElement('button'), { type: 'button', className: 'link', textContent: 'Set TX to clear spot' });
        button.addEventListener('click', () => {
            this.result = this.onSetClear();
            this.resultUntil = performance.now() + RESULT_MS;
            $('tx-status').focus({ preventScroll: true }); // the link is replaced by the result
        });
        return button;
    }

    /** A decoded message chosen in Band activity (null to clear). */
    select(decode) {
        this.selectedDecode = decode;
        this.render();
    }

    answerSelected() {
        const d = this.selectedDecode;
        if (!d || $('answer').hidden || this.qso.blocker()) return; // a blocker is shown beside the button
        const previous = this.answered;
        this.answered = d; // before answer(), which renders
        if (this.qso.answer(d)) return;
        this.answered = previous;
        this.render();
        this.onError(`Can't answer "${d.text}": the sender's full callsign isn't in the message.`);
    }

    render() {
        const { qso } = this;
        const seq = qso.seq;
        if (qso.state === STATE.DONE && this.selectedDecode && this.selectedDecode === this.answered) {
            this.selectedDecode = null; // don't offer to answer the station just worked
            this.answered = null;       // but it can be selected again
            this.onDeselect();
        }
        let state = STATE_TEXT[qso.state](seq ?? {});
        if (qso.listening) state = 'Skipping one CQ to check TX frequency';
        if (qso.stoppedQso) state = `${qso.stoppedQso}: QSO abandoned, not logged`;
        if (seq?.gaveUp) state = seq.dxCall ? `No reply from ${seq.dxCall}; stopped calling` : 'No reply to CQ; stopped calling';
        if (qso.next && !qso.enabled) {
            // Nothing is being sent, so don't say "calling".
            if (qso.state === STATE.CQ) state = !qso.cqPaused ? 'CQ ready to send' : this.txOccupied ? 'CQ paused: TX frequency is occupied' : 'CQ paused';
            if (qso.state === STATE.CALLING) {
                const { key } = qso.next; // another message than the first call was chosen from the list
                state = key === 'tx6' ? 'CQ ready to send' : `${key === 'tx1' ? 'Call' : 'Message'} to ${seq.dxCall} ready to send`;
            }
            // The other station repeated its last message, so it didn't receive the sign-off.
            if (qso.state === STATE.SIGNING_OFF && seq.signedOff) {
                state = `${qso.next.text.split(' ').at(-1)} to ${seq.dxCall} ready to send again`;
            }
        }
        $('qso-state').textContent = state;

        const blocker = qso.blocker();
        const { qsoWith } = qso;
        // Calling CQ would drop the QSO, so Abandon QSO has to be pressed first.
        $('call-cq').disabled = !!blocker || !!qsoWith || qso.state === STATE.CQ;
        const answer = $('answer');
        const d = this.selectedDecode;
        const dx = d ? senderOf(d) : null;
        // The station of the current QSO is answered automatically, and I can't answer myself.
        const hidden = !d || (!!qsoWith && dx === qsoWith) || dx === qso.myCall;
        const label = `${qsoWith ? 'Abandon QSO and answer' : 'Answer'} ${dx ?? ''}`.trim();
        answer.hidden = hidden;
        answer.textContent = label;
        answer.disabled = !!blocker;
        // One filled button at a time: Call CQ while there is nothing else to do, Answer for a newly
        // selected message, then Enable transmit while a message is waiting to be sent. Never
        // during a QSO, which Answer would stop.
        const toAnswer = !hidden && !qsoWith && d !== this.answered;
        answer.classList.toggle('primary', toAnswer);
        $('call-cq').classList.toggle('primary', !toAnswer && !qso.next && !blocker);
        this.onAnswerChange({ hidden, label, blocker: blockerLink(blocker, 'answer'), primary: toAnswer });
        const enable = $('tx-enable');
        // The first word of a message is the station it is for, or CQ.
        const to = qso.next?.text.split(' ')[0].replace(/[<>]/g, '');
        $('tx-enable-text').textContent = qso.enabled ? 'Transmit enabled' : 'Enable transmit';
        // While CQ is paused, say that this goes on calling on the occupied frequency.
        const onOccupied = qso.cqPaused && this.txOccupied;
        $('tx-enable-to').textContent = !to ? '' : to === 'CQ' ? `Next message: CQ${onOccupied ? ` on ${qso.txFreqHz} Hz` : ''}` : `Next message to: ${to}`;
        enable.classList.toggle('on', qso.enabled);
        enable.setAttribute('aria-disabled', String(qso.enabled)); // not disabled, which would lose the focus
        enable.disabled = !qso.enabled && (!!blocker || !qso.next);
        enable.classList.toggle('primary', !qso.enabled && !!qso.next && !toAnswer && !onOccupied);
        const drop = dropButton(qso);
        $('stop-qso').hidden = !drop;
        if (drop) {
            $('stop-qso').textContent = drop.label;
            $('stop-qso').title = drop.title;
        }
        if (seq?.txEven != null) $('tx-parity').value = seq.txEven ? 'even' : 'odd';

        // The six messages, with the next one marked. Click one to send it next. Not after a QSO:
        // they are for the station already worked. Tx1 to Tx5 need the other station's callsign.
        const msgs = seq && (qso.state !== STATE.DONE || qso.next) ? seq.messages() : null;
        $('tx-messages').hidden = !msgs;
        $('tx-messages-label').hidden = !seq?.dxCall; // only Tx6 is listed: nothing to choose
        for (const { key, li, button, text } of this.txRows) {
            li.hidden = !seq?.dxCall && key !== 'tx6';
            text.textContent = msgs?.[key] ?? '';
            button.setAttribute('aria-pressed', String(!!msgs && key === qso.next?.key));
        }
        this.renderSettingsSummary();
        this.renderHelp();
        this.renderTransmitting();
    }

    renderHelp() {
        const usb = !!this.radio.stream && !this.testMode();
        $('tx-test-note').hidden = !this.testMode();
        $('tx-output-field').hidden = usb;
        $('tx-help').textContent = usb ? 'Transmit audio goes to the (tr)uSDX over the USB cable. Transmitting needs an amateur radio licence.' : this.testMode()
            ? `The simulated station ${PARTNER.call} receives your messages, calls CQ, and answers your CQ.`
            : `Audio output: ${$('tx-output').selectedOptions[0]?.textContent}. PTT: ${this.radio.pttDescription}. Transmitting needs an amateur radio licence.`;
    }

    /** What changes with time: the banner, and the line under Enable transmit. Called
        about 10 times a second. */
    renderTransmitting() {
        const { qso } = this;
        const tx = this.transmitter.current;
        const now = this.clock.now();
        const sending = !!tx && now >= tx.slotStart;
        const test = this.testMode();
        document.body.classList.toggle('transmitting', sending && !test); // red only when really on air
        for (const { key, tag } of this.txRows) {
            const state = sending && key === tx.key ? 'Sending' : key === qso.next?.key ? 'Next' : '';
            if (tag.textContent === state) continue;
            tag.textContent = state;
            tag.classList.toggle('sending', state === 'Sending');
        }

        // The banner has the only Halt TX, so it is there all the time that transmit is on. It stays
        // a little longer, so that a second press doesn't land on what is behind it.
        if (sending || qso.enabled) this.bannerUntil = performance.now() + BANNER_AFTER_MS;
        const banner = $('tx-banner');
        const paused = qso.cqPaused; // the user has to decide, and the panel may be out of view
        banner.hidden = paused ? this.enableInView : performance.now() >= this.bannerUntil;
        document.querySelector('.tx-banner .halt').hidden = paused;
        $('tx-banner-show').hidden = !paused;
        if (!banner.hidden) {
            banner.dataset.state = sending ? 'sending' : qso.enabled ? 'waiting' : 'off';
            const next = qso.nextTxTime;
            const [label, text] = sending ? [test ? 'Test mode: sending' : 'Transmitting', tx.sent]
                : paused ? ['CQ paused', `TX ${qso.txFreqHz} Hz ${!this.txOccupied ? 'is no longer occupied' : this.txOccupant ? `occupied by ${this.txOccupant}` : 'is occupied'}`]
                : !qso.enabled ? ['Transmit off', '']
                : [test ? 'Test mode: waiting' : 'Waiting to transmit', next == null ? '' : `Next TX at ${utcTime(next)} UTC`];
            $('tx-banner-label').textContent = label;
            $('tx-banner-text').textContent = text || '\u00a0'; // keeps the height of the line
            $('tx-banner-freq').textContent = sending ? ` · ${tx.freqHz} Hz` : '';
            // A digit-wide space, so that nothing moves.
            $('tx-banner-left').textContent = sending
                ? `${Math.max(0, (tx.audioEnd - now) / 1000).toFixed(0).padStart(2, '\u2007')}\u00a0s\u00a0left` : '';
        }

        // Why nothing is sent, or how to stop.
        const blocker = qso.enabled ? null : qso.blocker();
        const setClear = qso.cqPaused && this.txOccupied && !$('tx-find').disabled;
        if (qso.enabled || performance.now() > this.resultUntil) this.result = null;
        const status = blocker ? `missing ${blocker}`
            : this.result ? this.result
            : setClear ? 'set clear'
            : qso.enabled ? 'To stop, press Halt TX.'
            : qso.next ? 'Transmit is off' : 'Transmit is off: no message to send';
        if (status === this.status) return; // so that the link isn't replaced while it is being pressed
        this.status = status;
        $('tx-status').replaceChildren(blocker ? blockerLink(blocker, 'transmit') : status === 'set clear' ? this.setClearLink() : status);
    }
}
