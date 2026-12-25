// Transmit panel: QSO state, Call CQ / Answer / Stop, the six standard messages, and transmit
// settings (frequency, even or odd slots, audio output, level). The banner with Halt TX is in
// tx_banner.js.

import { SOUND_CARD } from '../tx.js';
import { STATE, canAnswer } from '../sequencer.js';
import { TX_FREQ_MIN_HZ, TX_FREQ_MAX_HZ } from '../tx_freq.js';
import { PARTNER } from '../sources/test_signals.js';
import { findQmxs } from '../sources/qmx_audio.js';
import { senderOf } from '../../ft8_parts.js';
import { $, store } from './dom.js';
import { TxBanner } from './tx_banner.js';

const RESULT_MS = 10000; // how long the result of Set TX to clear spot is shown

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

// Why the HackRF can't transmit yet (see HackRfOutput.blocker).
const HACKRF_BLOCKED = {
    stopped: { field: 'rx-toggle', text: () => 'Press Start receiving to transmit' },
    load: { field: 'tx-load', text: () => 'Confirm the dummy load or filter to transmit' },
    band: { field: 'dial', text: () => 'Choose a dial frequency in an amateur band to transmit' },
    firmware: { field: null, text: () => 'To transmit, update the HackRF to firmware 2022.09.1 or later' },
};

/** The text for what is missing, as a button that goes to the field, if there is one; or null. */
function blockerLink(blocker, action) {
    if (!blocker) return null;
    const { field, text } = BLOCKED[blocker] ?? HACKRF_BLOCKED[blocker];
    if (!field) return document.createTextNode(text(action));
    const button = Object.assign(document.createElement('button'), { type: 'button', className: 'link', textContent: text(action) });
    button.addEventListener('click', () => $(field).focus()); // also scrolls to it
    return button;
}

export class TransmitPanel {
    /**
     * @param {{clock: import('../slot_clock.js').SlotClock, transmitter: import('../tx.js').Transmitter,
     *          qso: import('../qso_controller.js').QsoController, radio: import('../radio/radio_control.js').RadioControl,
     *          dial: import('../dial.js').Dial, testMode: () => boolean, waterfall: import('../waterfall.js').Waterfall,
     *          onError: (message: string) => void, nameDial: (hz: number) => string, onAnswerChange: (answer: object) => void,
     *          onDeselect: () => void, onSetClear: () => string|null}} options
     *   nameDial: a dial frequency's band, or the frequency where the band isn't enough
     *   onAnswerChange: the Answer button for the selected message (see BandActivity.setAnswer)
     *   onSetClear: moves the transmit frequency to a clear spot, and returns the text of the result
     *   onDeselect: the selected message's QSO is complete, so it is no longer selected
     */
    constructor({ clock, transmitter, qso, radio, dial, testMode, waterfall, onError, nameDial, onAnswerChange, onDeselect, onSetClear }) {
        Object.assign(this, { clock, transmitter, qso, radio, dial, testMode, waterfall, onError, nameDial, onAnswerChange, onDeselect, onSetClear });
        this.selectedDecode = null;
        this.answered = null; // the last decode answered
        this.banner = new TxBanner({ clock, transmitter, qso, testMode });
        this.setUpSettings();
        this.setUpButtons();
        this.txRows = this.createTxRows();
        qso.addEventListener('change', () => this.render());
        radio.addEventListener('change', () => { this.applyLevel(); this.syncOutput(); }); // syncOutput also shows the right settings
    }

    setUpSettings() {
        const { transmitter, qso, radio } = this;
        const txFreq = $('tx-freq');
        txFreq.value = store.get('txFreq', '1500');
        txFreq.addEventListener('change', () => this.setTxFreq(Number(txFreq.value)));
        this.setTxFreq(Number(txFreq.value));

        const level = $('tx-level');
        level.value = store.get('txLevel', '0.5');
        this.applyLevel = () => {
            // A QMX in Digi mode makes its own signal from the frequency of the audio. It ignores
            // audio below 80% of full level, and the level doesn't change its output power.
            transmitter.setLevel(radio.isQmx ? 1 : Number(level.value));
            $('tx-level-value').textContent = `${Math.round(transmitter.level * 100)}%`;
            this.renderSettingsSummary();
        };
        level.addEventListener('input', () => { this.applyLevel(); store.set('txLevel', level.value); });
        this.applyLevel();

        const gain = $('tx-gain'); // of a HackRF
        gain.value = store.get('hackrfTxGain', '0');
        this.showGain = () => {
            $('tx-gain-value').textContent = `${gain.value} dB`;
            this.renderSettingsSummary();
        };
        gain.addEventListener('input', async () => {
            store.set('hackrfTxGain', gain.value);
            this.showGain();
            const { hackrf } = this;
            const source = hackrf?.source;
            try {
                await hackrf?.setGain(Number(gain.value));
            } catch (err) {
                if (hackrf.source === source) this.onError(`Could not set the HackRF's TX gain: ${err.message}`);
            }
        });
        this.showGain();
        $('tx-load').addEventListener('change', (e) => {
            this.hackrf?.confirm(e.target.checked);
            this.checkOutput();
            this.render();
        });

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

        $('tx-output').addEventListener('change', (e) => {
            if (this.choosesQmxOutput) {
                this.qmxChoice = e.target.value;
            } else {
                this.chosenOutput = e.target.value;
                store.set('txOutput', this.chosenOutput);
            }
            this.syncOutput();
        });
        this.chosenOutput = store.get('txOutput') ?? '';
        this.qmxChoice = '';     // chosen from the list while a QMX is connected
        this.qmxOutputId = null; // the QMX's sound card, if exactly one is listed
        transmitter.outputDeviceId = this.chosenOutput;
        this.fillOutputList();
        navigator.mediaDevices?.addEventListener?.('devicechange', () => this.fillOutputList());
    }

    /** The HackRF's transmit output, while the page transmits with one. */
    get hackrf() {
        const { output } = this.transmitter;
        return output?.ptt ? output : null;
    }

    /** What has to be done before the page can transmit: see BLOCKED and HACKRF_BLOCKED. */
    get blocker() {
        return this.qso.blocker() ?? this.hackrf?.blocker ?? null;
    }

    /** Called when the output, its input or the band changes. Turns transmit off if the HackRF can't
        transmit any more, such as after changing to a band that the filter isn't for. */
    checkOutput() {
        const { hackrf, qso } = this;
        if (!hackrf) return;
        hackrf.gainDb = Number($('tx-gain').value);
        if (!hackrf.blocker || !(qso.enabled || qso.enabling || this.transmitter.current)) return;
        this.halt();
        if (hackrf.blocker === 'load') this.onError(`Transmit turned off: confirm that a dummy load or ${hackrf.band} filter is connected.`);
    }

    /** A QMX is connected by CAT, and this browser can choose the audio output. */
    get choosesQmxOutput() {
        return this.radio.isQmx && !this.radio.fake && !$('tx-output').disabled;
    }

    /**
     * Uses the audio output the user chose or, while a QMX is connected, the QMX's sound card.
     * If the page can't tell which output that is, the user chooses it from the list. A choice made
     * for a QMX is not saved, so another radio goes back to the user's saved output.
     * Transmit is turned off when the output changes, or isn't known: the page would otherwise key
     * the radio and play FT8 through the computer's speakers.
     */
    async syncOutput() {
        const { transmitter, qso } = this;
        const select = $('tx-output');
        const listed = (id) => [...select.options].some((o) => o.value === id);
        const qmx = this.choosesQmxOutput;
        const id = !qmx ? this.chosenOutput : (listed(this.qmxChoice) && this.qmxChoice) || this.qmxOutputId || '';
        select.value = id;
        this.renderHelp();
        const changed = id !== transmitter.outputDeviceId;
        if (transmitter.output === SOUND_CARD && (qso.enabled || transmitter.current) && (changed || (qmx && !id))) {
            this.halt();
            this.onError(qmx && !id ? 'Transmit turned off: the page could not find the QMX\'s audio output.' : 'Transmit turned off: the audio output changed.');
        }
        if (!changed) return;
        try {
            await transmitter.setOutputDevice(id);
        } catch (err) {
            this.onError(`Could not use audio output "${select.selectedOptions[0]?.textContent}": ${err.message}`);
        }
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
        const devices = await navigator.mediaDevices.enumerateDevices();
        const qmxs = findQmxs(devices, 'audiooutput');
        this.qmxOutputId = qmxs.length === 1 ? qmxs[0].deviceId : null;
        const outputs = devices.filter(d => d.kind === 'audiooutput' && d.deviceId && d.deviceId !== 'default');
        const select = $('tx-output');
        const saved = this.chosenOutput;
        select.replaceChildren(new Option('Default output', ''), ...outputs.map((d, i) => new Option(d.label || `Output ${i + 1}`, d.deviceId)));
        if (saved && !outputs.some((d) => d.deviceId === saved)) select.add(new Option('Saved output (not found)', saved));
        if (!('setSinkId' in AudioContext.prototype)) select.disabled = true;
        this.syncOutput();
    }

    setUpButtons() {
        const { transmitter, qso } = this;
        // While enabled, a press does nothing: "Transmit enabled" is a state, and Halt TX turns it off.
        $('tx-enable').addEventListener('click', () => qso.enableAfter(async (cancelled) => {
            if (transmitter.output === SOUND_CARD) {
                if (this.choosesQmxOutput && !$('tx-output').value) {
                    this.onError('Transmit not enabled: the page could not find the QMX\'s audio output. Choose QMX under Receive from and press Start receiving, or choose the QMX in the Audio output list in the transmit settings.');
                    $('tx-output').closest('details').open = true;
                    $('tx-output').focus();
                    return false;
                }
                try {
                    await transmitter.ensureAudio();
                } catch (err) {
                    if (!cancelled()) this.onError(`Audio output failed, transmit not enabled: ${err.message}`);
                    return false;
                }
            }
            if (!this.testMode() && !this.hackrf) {
                const { link } = this.radio;
                try {
                    await this.radio.prepareTransmit();
                } catch (err) {
                    // If the radio was disconnected, the page has said so already.
                    if (!cancelled() && this.radio.link === link) this.onError(`Radio: ${err.message}. Transmit not enabled.`);
                    return false;
                }
            }
            return true;
        }));
        $('call-cq').addEventListener('click', () => qso.callCq({ even: $('tx-parity').value === 'even' }));
        $('answer').addEventListener('click', () => this.answerSelected());
        $('stop-qso').addEventListener('click', () => qso.stopQso());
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
        $('tx-settings-level').textContent = this.hackrf ? `, TX gain ${$('tx-gain-value').textContent}` : `, level ${$('tx-level-value').textContent}`;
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
        if (!canAnswer(d)) { // checked first, so that the current QSO and band stay
            this.onError(`Can't answer "${d.text}": the sender's full callsign isn't in the message.`);
            return;
        }
        if (!this.dial.isTunedTo(d.dialHz)) {
            // The Answer button says so. The user has to enable transmit after the change, because
            // the antenna or, without CAT, the radio itself may still be on the other band.
            this.qso.halt();
            this.dial.set(d.dialHz);
        }
        this.answered = d; // before answer(), which renders
        this.qso.answer(d);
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
        const where = d && !this.dial.isTunedTo(d.dialHz) ? ` on ${this.nameDial(d.dialHz)}` : '';
        const label = `${qsoWith ? 'Abandon QSO and answer' : 'Answer'} ${dx ?? ''}${where}`.trim();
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
        enable.disabled = !qso.enabled && (!!this.blocker || !qso.next);
        enable.classList.toggle('primary', !enable.disabled && !qso.enabled && !toAnswer && !onOccupied);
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
        const qmx = !this.testMode() && this.choosesQmxOutput && !!this.qmxOutputId && $('tx-output').value === this.qmxOutputId;
        const { hackrf } = this;
        $('tx-test-note').hidden = !this.testMode();
        $('tx-output-field').hidden = usb || qmx || !!hackrf;
        $('tx-level-field').hidden = this.radio.isQmx || !!hackrf;
        $('tx-gain-field').hidden = !hackrf;
        $('tx-load-field').hidden = !hackrf?.band;
        if (hackrf?.band) {
            $('tx-load').checked = !hackrf.blocker;
            $('tx-load-text').textContent = `Dummy load or ${hackrf.band} filter connected`;
        }
        $('tx-help').textContent = hackrf ? 'Transmits from the HackRF\'s antenna socket. Transmitting needs an amateur radio licence.'
            : usb ? 'Transmit audio goes to the (tr)uSDX over the USB cable. Transmitting needs an amateur radio licence.'
            : qmx ? 'Transmit audio goes to the QMX over the USB cable. Set the QMX\'s volume to 100% in the computer\'s sound settings: the QMX does not transmit if the audio level is below 80%. Transmitting needs an amateur radio licence.' : this.testMode()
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

        this.banner.render({ sending, occupied: this.txOccupied, occupant: this.txOccupant });

        // Why nothing is sent, or how to stop.
        const blocker = qso.enabled ? null : this.blocker;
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
