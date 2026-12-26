// Transmit panel: Call CQ / Answer / Stop, Enable transmit, the settings (TX frequency, even or odd slots,
// audio output, level) and the messages that can be sent next. The steps of the QSO are in steps_list.js, and the
// banner with Halt TX is in tx_banner.js.

import { SOUND_CARD } from '../tx.js';
import { STATE, canAnswer } from '../sequencer.js';
import { TX_FREQ_MIN_HZ, TX_FREQ_MAX_HZ } from '../tx_freq.js';
import { PARTNER } from '../sources/test_signals.js';
import { findQmxs } from '../sources/qmx_audio.js';
import { senderOf } from '../../ft8_parts.js';
import { RULES_CHECKED_ON } from '../countries.js';
import { OTHER_COUNTRY } from '../country_check.js';
import { stepsSubject } from '../qso_steps.js';
import { $, store } from './dom.js';
import { StepsList } from './steps_list.js';
import { TxBanner } from './tx_banner.js';

// The page checks the country's rules only (see CountryCheck).
const LICENCE = 'Transmitting needs an amateur radio licence that covers the band and power.';

const RESULT_MS = 10000; // how long the result of a link that sets the TX frequency is shown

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
    standardCall: { field: 'my-call', text: () => 'My call is nonstandard: not supported yet' }, // such as VK3FABC, GB100RSGB or PJ4/K1ABC
    grid: { field: 'my-grid', text: (action) => `Enter My grid, such as FN42, to ${action}` },
};

// Why the HackRF can't transmit yet (see HackRfOutput.blocker).
const HACKRF_BLOCKED = {
    stopped: { field: 'rx-toggle', text: () => 'Press Start receiving to transmit' },
    load: { field: 'tx-load', text: () => 'Confirm the dummy load or filter to transmit' },
    band: { field: 'dial', text: () => 'Choose a dial frequency in an amateur band to transmit' },
    firmware: { field: null, text: () => 'To transmit, update the HackRF to firmware 2022.09.1 or later' },
};

/** Why this message can't be answered, or null. One line in the panel, so that the buttons below don't move. */
function whyNoAnswer(decode, dxCall, qso) {
    if (!canAnswer(decode)) return 'No full callsign in this message';
    if (!qso.canSend(dxCall)) return 'Nonstandard callsigns are not supported yet';
    return null;
}

const txFreqInRange = (value) => Math.max(TX_FREQ_MIN_HZ, Math.min(TX_FREQ_MAX_HZ, Math.round(value || 1500)));

/** A link, or only the text without onClick. */
function toNode({ text, onClick }) {
    if (!onClick) return document.createTextNode(text);
    const button = Object.assign(document.createElement('button'), { type: 'button', className: 'link', textContent: text });
    button.addEventListener('click', onClick);
    return button;
}

export class TransmitPanel {
    /**
     * @param {{clock: import('../slot_clock.js').SlotClock, transmitter: import('../tx.js').Transmitter,
     *          qso: import('../qso_controller.js').QsoController, radio: import('../radio/radio_control.js').RadioControl,
     *          dial: import('../dial.js').Dial, country: import('../country_check.js').CountryCheck, testMode: () => boolean, waterfall: import('../waterfall.js').Waterfall,
     *          onError: (message: string) => void, nameDial: (hz: number) => string, onAnswerChange: (answer: object) => void,
     *          onDeselect: () => void, onSetClear: () => string|null, goTo: (id: string) => void}} options
     *   nameDial: a dial frequency's band, or the frequency where the band isn't enough
     *   onAnswerChange: the Answer button for the selected message (see BandActivity.setAnswer)
     *   onSetClear: moves the transmit frequency to a clear spot, and returns the text of the result
     *   onDeselect: the selected message's QSO is complete, so it is no longer selected
     *   goTo: shows a field that can be anywhere on the page, and moves the focus to it
     */
    constructor({ clock, transmitter, qso, radio, dial, country, testMode, waterfall, onError, nameDial, onAnswerChange, onDeselect, onSetClear, goTo }) {
        Object.assign(this, { clock, transmitter, qso, radio, dial, country, testMode, waterfall, onError, nameDial, onAnswerChange, onDeselect, onSetClear, goTo });
        this.selectedDecode = null;
        this.answered = null;   // the message that was selected when Answer was last pressed
        this.passedOver = null; // the message that was selected when Call CQ was last pressed
        this.selectedAtEnd = null; // the message that was selected when the last QSO was completed
        this.done = false;         // whether the QSO is complete
        this.answerPreview = null; // the QSO that Answer would start, while a newly selected message can be answered
        this.cqPreview = null;     // the CQ that Call CQ would start, while there is no QSO or CQ
        this.steps = new StepsList();
        this.banner = new TxBanner({ clock, transmitter, qso, testMode });
        this.setUpSettings();
        this.setUpButtons();
        this.txRows = this.createTxRows();
        qso.addEventListener('change', () => this.render());
        qso.addEventListener('error', (e) => this.onError(`Transmit turned off: ${e.detail.message}`));
        radio.addEventListener('change', () => { this.applyLevel(); this.syncOutput(); }); // syncOutput also shows the right settings
    }

    setUpSettings() {
        const { transmitter, qso, radio } = this;
        const txFreq = $('tx-freq');
        txFreq.value = store.get('txFreq', '1500');
        this.applyTxFreq(Number(txFreq.value)); // later changes: see TxFreqPicker
        $('tx-limit-confirm').addEventListener('change', (e) => this.country.confirm(this.warning, e.target.checked));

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
            qso.setTxEven(e.target.value === 'even');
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

    /** What the country's rules have against a TX frequency now, or null. Nothing in test mode. */
    warningAt(txHz) {
        return this.testMode() ? null : this.country.warningFor(this.dial.hz, txHz);
    }

    get warning() { return this.warningAt(this.qso.txFreqHz); }

    /** Whether the page transmits on a TX frequency now: false if the rules are against it and the
        user hasn't confirmed that their licence or permit allows it. */
    mayUse(txHz) {
        const warning = this.warningAt(txHz);
        return !warning || warning.confirmed;
    }

    /** What has to be done before the page can transmit: 'rules' (see `warning`), or see BLOCKED
        and HACKRF_BLOCKED. */
    get blocker() {
        return this.qso.blocker() ?? (this.mayUse(this.qso.txFreqHz) ? null : 'rules') ?? this.hackrf?.blocker ?? null;
    }

    /** Whether choosing a dial frequency tunes what transmits. */
    get tunesRadio() { return !!(this.hackrf || this.radio.radio); }

    get transmitOn() {
        const { qso } = this;
        return !!(qso.enabled || qso.enabling || this.transmitter.current);
    }

    /** Called when the output, its input, the dial frequency or the country changes. Turns transmit
        off if the page can't transmit any more, such as after changing to a band that isn't allowed
        or that the HackRF's filter isn't for. */
    checkOutput() {
        const { hackrf } = this;
        if (hackrf) hackrf.gainDb = Number($('tx-gain').value);
        // TX frequency can have been changed since the message on air started. The panel says which rule.
        const againstRules = [this.qso.txFreqHz, this.transmitter.current?.freqHz].some((hz) => hz != null && !this.mayUse(hz));
        if (!(againstRules || hackrf?.blocker) || !this.transmitOn) return;
        this.halt();
        if (!againstRules && hackrf.blocker === 'load') this.onError(`Transmit turned off: confirm that a dummy load or ${hackrf.band} filter is connected.`);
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

    /**
     * Sets my transmit audio frequency, from the field or a click in the waterfall. While transmit is
     * on, a frequency that would stop it is refused: the click may have been a mistake.
     * @returns {string|null} why it was refused, or null
     */
    setTxFreq(value) {
        const hz = txFreqInRange(value), before = this.qso.txFreqHz;
        if (this.transmitOn && !this.mayUse(hz)) {
            $('tx-freq').value = before;
            return this.warningAt(hz).text;
        }
        const couldUse = this.mayUse(before);
        this.applyTxFreq(hz);
        if (hz !== before) this.result = null; // it was about the frequency before
        if (this.mayUse(hz) !== couldUse) this.render();
        else this.renderWarning();
        return null;
    }

    applyTxFreq(value) {
        const hz = txFreqInRange(value);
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
        $('call-cq').addEventListener('click', () => {
            this.passedOver = this.selectedDecode; // before callCq(), which renders
            qso.callCq({ even: this.txEven });
        });
        $('answer').addEventListener('click', () => this.answerSelected());
        $('stop-qso').addEventListener('click', () => qso.stopQso());
    }

    /** The rows Tx1 to Tx5. Tx6 is Call CQ. They are created once, so that a press doesn't lose the keyboard focus. */
    createTxRows() {
        const rows = ['tx1', 'tx2', 'tx3', 'tx4', 'tx5'].map((key) => {
            const li = document.createElement('li');
            li.innerHTML = `<button type="button"><span class="tx-key">${key.replace('tx', 'Tx')}</span><span></span></button>`;
            const button = li.firstChild;
            const [, text] = button.children;
            button.title = 'Make this message the next one sent. A transmission in progress finishes first.';
            button.addEventListener('click', () => this.qso.choose(key));
            return { key, li, button, text };
        });
        const messages = $('tx-messages');
        messages.querySelector('ol').replaceChildren(...rows.map((r) => r.li));
        messages.open = store.get('txMessagesOpen') === 'yes'; // some users want them in view all the time
        messages.addEventListener('toggle', () => store.set('txMessagesOpen', messages.open ? 'yes' : 'no'));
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

    // The line under Enable transmit is { text, onClick }: a link, or only the text without onClick.

    /** Set TX to clear spot, here as well: the button and its result can be out of view. */
    setClearLink() {
        return this.setTxLink('Set TX to clear spot', () => this.onSetClear());
    }

    /** A link that sets the TX frequency. @param {() => string|null} set returns the text of the result */
    setTxLink(text, set) {
        return {
            text,
            onClick: () => {
                this.result = set();
                this.resultUntil = performance.now() + RESULT_MS;
                $('tx-status').focus({ preventScroll: true }); // the link is replaced by the result
            },
        };
    }

    /** What is missing, with a link to the field if there is one. */
    blockerLink(blocker, action) {
        const { field, text } = BLOCKED[blocker] ?? HACKRF_BLOCKED[blocker];
        return { text: text(action), onClick: field && (() => this.goTo(field)) };
    }

    /** A link to the Dial frequency list. The list can't be used until a QMX or (tr)uSDX is connected. */
    dialLink(text, textToConnect) {
        if ($('dial').disabled) return { text: textToConnect, onClick: () => this.goTo('rx-toggle') };
        return { text, onClick: $('dial-field').hidden ? null : () => this.goTo('dial') };
    }

    /** The way to transmit in spite of `warning`, other than confirming it. */
    rulesLink({ kind, fixHz }) {
        if (kind !== 'tx' || !fixHz) {
            return this.dialLink(
                this.tunesRadio ? 'Choose another dial frequency to transmit' : 'Tune the radio to another frequency, then set Dial frequency',
                'Press Start receiving to read the radio\'s frequency',
            );
        }
        if (!$('tx-find').disabled) return this.setClearLink();
        return this.setTxLink(`Set TX to ${fixHz} Hz`, () => {
            this.setTxFreq(fixHz);
            return `TX set to ${fixHz} Hz`;
        });
    }

    /** What the user has to set before the country's rules can be checked, or null. */
    uncheckedLink() {
        const { country } = this;
        if (this.testMode() || country.chosen === OTHER_COUNTRY) return null;
        if (!country.code) return { text: 'Rules not checked: set Country', onClick: () => this.goTo('my-country') };
        if (this.dial.hz || $('dial-field').hidden) return null;
        return this.dialLink('Rules not checked: set Dial frequency', 'Rules not checked: press Start receiving');
    }

    /** What the country's rules have against transmitting now, above Enable transmit. */
    renderWarning() {
        const { warning } = this;
        $('tx-limit').hidden = !warning;
        if (!warning) return;
        const text = $('tx-limit-text');
        if (text.textContent !== warning.text) text.textContent = warning.text; // read out once
        $('tx-limit-confirm').checked = warning.confirmed;
        $('tx-limit-claim').textContent = `My licence or permit allows ${warning.claim}`;
        $('tx-limit-date').textContent = `Based on the rules as of ${RULES_CHECKED_ON}`;
    }

    /** A decoded message chosen in Band activity (null to clear). */
    select(decode) {
        this.selectedDecode = decode;
        if (!this.qso.next) this.answered = null; // after Stop calling, the same message can be answered again
        this.render();
    }

    answerSelected() {
        const d = this.selectedDecode;
        if (!d || $('answer').hidden || this.qso.blocker()) return; // a blocker is shown beside the button
        if (whyNoAnswer(d, senderOf(d), this.qso)) return; // the same: the current QSO and band stay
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
        const done = qso.state === STATE.DONE;
        if (done && !this.done) this.selectedAtEnd = this.selectedDecode;
        this.done = done;
        const blocker = qso.blocker();
        const { qsoWith } = qso;
        // Calling CQ would drop the QSO, so Abandon QSO has to be pressed first.
        $('call-cq').disabled = !!blocker || !!qsoWith || qso.state === STATE.CQ;
        const answer = $('answer');
        const d = this.selectedDecode;
        const dx = d ? senderOf(d) : null;
        // The station that I'm calling, or in a QSO with, is answered automatically. Not if it now sends in
        // the same slots as I do: Answer changes mine. After the QSO, a repeat of its last message is answered
        // by Enable transmit, but a new CQ from the station can be answered. I can't answer myself.
        const calling = !!d && !!qso.next && qso.state !== STATE.CQ && dx === seq.dxCall && (!seq.over || seq.isFromDx(d))
            && this.dial.isTunedTo(d.dialHz) && this.clock.isEvenSlot(d.slot) !== seq.txEven;
        const hidden = !d || calling || (!!qsoWith && dx === qsoWith) || dx === qso.myCall;
        const where = d && !this.dial.isTunedTo(d.dialHz) ? ` on ${this.nameDial(d.dialHz)}` : '';
        const label = `${qsoWith ? 'Abandon QSO and answer' : 'Answer'} ${dx ?? ''}${where}`.trim();
        answer.hidden = hidden;
        answer.textContent = label;
        this.noAnswer = hidden ? null : whyNoAnswer(d, dx, qso);
        answer.disabled = !!blocker || !!this.noAnswer;
        // One filled button at a time: Call CQ while there is nothing else to do, Answer for a newly
        // selected message, then Enable transmit while a message is waiting to be sent. Never
        // during a QSO, which Answer would stop.
        const chosenCq = d === this.passedOver && !!qso.next;
        const newlySelected = !hidden && !qsoWith && d !== this.answered && !chosenCq && !this.noAnswer;
        const toAnswer = newlySelected && !blocker;
        answer.classList.toggle('primary', toAnswer);
        $('call-cq').classList.toggle('primary', !toAnswer && !qso.next && !blocker);
        const obstacle = this.noAnswer ? { text: this.noAnswer } : blocker && this.blockerLink(blocker, 'answer');
        this.onAnswerChange({ hidden, label, blocker: obstacle && toNode(obstacle), primary: toAnswer });
        // Not for a message selected during the last QSO: the steps show first that the QSO is complete.
        this.answerPreview = newlySelected && !(done && d === this.selectedAtEnd) ? qso.newAnswer(d) : null;
        this.cqPreview = seq ? null : qso.newCq({ even: this.txEven });

        const enable = $('tx-enable');
        $('tx-enable-text').textContent = qso.enabled ? 'Transmit enabled' : 'Enable transmit';
        // While CQ is paused, say that this goes on calling on the occupied frequency.
        const onOccupied = qso.cqPaused && this.txOccupied;
        $('tx-enable-to').textContent = onOccupied ? `Next message: CQ on ${qso.txFreqHz} Hz` : '';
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

        // The messages, with the next one marked. Click one to send it next. Not after a QSO: they are for
        // the station already worked.
        const msgs = seq?.dxCall && qso.next ? seq.messages() : null;
        $('tx-messages').hidden = !msgs;
        for (const { key, button, text } of this.txRows) {
            text.textContent = msgs?.[key] ?? '';
            button.setAttribute('aria-pressed', String(!!msgs && key === qso.next.key));
        }
        this.renderSettingsSummary();
        this.renderWarning();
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
        // After the country's rules, so that there is one thing to confirm at a time.
        $('tx-load-field').hidden = !hackrf?.band || !this.mayUse(this.qso.txFreqHz);
        if (hackrf?.band) {
            $('tx-load').checked = !hackrf.blocker;
            $('tx-load-text').textContent = `Dummy load or ${hackrf.band} filter connected`;
        }
        $('tx-help').textContent = hackrf ? `Transmits from the HackRF's antenna socket. ${LICENCE}`
            : usb ? `Transmit audio goes to the (tr)uSDX over the USB cable. ${LICENCE}`
            : qmx ? `Transmit audio goes to the QMX over the USB cable. Set the QMX's volume to 100% in the computer's sound settings: the QMX does not transmit if the audio level is below 80%. ${LICENCE}` : this.testMode()
            ? `The simulated station ${PARTNER.call} receives your messages, calls CQ, and answers your CQ.`
            : `Audio output: ${$('tx-output').selectedOptions[0]?.textContent}. PTT: ${this.radio.pttDescription}. ${LICENCE}`;
    }

    renderSteps(sending) {
        const { qso, answerPreview, cqPreview } = this;
        const tx = this.transmitter.current;
        const onAir = sending ? { key: tx.key, text: tx.sent, ofLastQso: !this.qso.isOfThisQso(tx) } : null;
        this.steps.render(stepsSubject({ seq: qso.seq, next: qso.next, sending: onAir, answerPreview, cqPreview }), {
            enabled: qso.enabled, canEnable: !this.blocker, sending: onAir,
            waitingForReply: qso.waitingForReply, nextTxTime: qso.nextTxTime, receiving: qso.receiving(),
            skippingCq: qso.listening, cqPaused: qso.cqPaused, occupied: !!this.txOccupied,
            slotSeconds: this.clock.mode.slotSeconds,
        }, qso.seq);
    }

    /** What changes with time: the steps, the banner, and the line under Enable transmit. Called
        about 10 times a second. */
    renderTransmitting() {
        const { qso } = this;
        const tx = this.transmitter.current;
        const now = this.clock.now();
        const sending = !!tx && now >= tx.slotStart;
        const test = this.testMode();
        document.body.classList.toggle('transmitting', sending && !test); // red only when really on air
        this.banner.render({ sending, occupied: this.txOccupied, occupant: this.txOccupant }); // first: it has Halt TX
        this.renderSteps(sending);

        // Why nothing can be sent, or the result of a press.
        const blocker = qso.enabled ? null : this.blocker;
        const setClear = qso.cqPaused && this.txOccupied && !$('tx-find').disabled;
        if (qso.enabled || performance.now() > this.resultUntil) this.result = null;
        const status = blocker === 'rules' ? this.rulesLink(this.warning)
            : blocker ? this.blockerLink(blocker, 'transmit')
            : this.result ? { text: this.result }
            : setClear ? this.setClearLink()
            : qso.enabled ? { text: 'To stop, press Halt TX' }
            : qso.stoppedQso ? { text: `QSO with ${qso.stoppedQso} abandoned, not logged` }
            : !qso.next && this.noAnswer && $('answer').offsetParent ? { text: this.noAnswer } // otherwise it is beside Answer in Band activity
            : !qso.next ? { text: 'Call CQ or answer a station to transmit' }
            : this.uncheckedLink() ?? { text: '' }; // the current step says what to press
        // Not when it is the same, so that the link isn't replaced while it is being pressed.
        if (status.text === this.status?.text && !status.onClick === !this.status.onClick) return;
        this.status = status;
        $('tx-status').replaceChildren(toNode(status));
    }
}
