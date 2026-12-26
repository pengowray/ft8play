// Transmit panel: Call CQ / Answer / Stop, Enable transmit, and the messages that can be sent next. Its other
// parts are in their own files: the steps of the QSO (steps_list.js), the country's rules (tx_rules.js), the line
// under Enable transmit (tx_status.js), the settings (tx_settings.js) and the banner with Halt TX (tx_banner.js).

import { SOUND_CARD } from '../tx.js';
import { STATE, canAnswer } from '../sequencer.js';
import { senderOf } from '../../ft8_parts.js';
import { isStandardCall } from '../callsigns.js';
import { stepsSubject } from '../qso_steps.js';
import { $, store } from './dom.js';
import { StepsList } from './steps_list.js';
import { TxBanner } from './tx_banner.js';
import { TxRules } from './tx_rules.js';
import { TxSettings } from './tx_settings.js';
import { TxStatus, toNode } from './tx_status.js';

const STOPS_SENDING = 'Stops sending at once and turns transmit off.';
/** The button that drops the CQ or QSO: { label, title }, or null if there is nothing to drop. */
function dropButton(qso) {
    if (qso.qsoWith) return { label: 'Abandon QSO', title: "Stops sending at once; the QSO is not logged and can't be continued." };
    if (qso.state === STATE.CQ) return { label: 'Stop CQ', title: STOPS_SENDING };
    if (qso.state === STATE.CALLING) return { label: 'Stop calling', title: STOPS_SENDING };
    return null; // also when the QSO is logged and only my 73 is left to send
}

/**
 * Why this message can't be answered: { text, title }, or null. The text is one line in the panel, so that the buttons
 * below don't move. The tooltip (title) is optional.
 */
function whyNoAnswer(decode, dxCall, qso) {
    if (!canAnswer(decode)) return { text: decode.text.includes('<...>') ? "Sender's full callsign not received yet" : 'No full callsign in this message' };
    if (qso.canSend(dxCall)) return null;
    const standard = [qso.myCall, dxCall].find(isStandardCall), nonstandard = [qso.myCall, dxCall].find((c) => !isStandardCall(c));
    const suffix = standard?.match(/\/[PR]$/)?.[0];
    return {
        text: `${qso.myCall || 'My call'} can't work ${dxCall} on FT8`,
        title: suffix ? `FT8 programs don't support a QSO between a nonstandard callsign and one ending in ${suffix}. ${standard.slice(0, -2)} without ${suffix} can work ${nonstandard}.`
            : standard ? ''
            : "Both callsigns are nonstandard. WSJT-X and other FT8 programs don't support a QSO between them.",
    };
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
        Object.assign(this, { clock, transmitter, qso, radio, dial, testMode, onError, nameDial, onAnswerChange, onDeselect });
        this.selectedDecode = null;
        this.answered = null;   // the message that was selected when Answer was last pressed
        this.passedOver = null; // the message that was selected when Call CQ was last pressed
        this.selectedAtEnd = null; // the message that was selected when the last QSO was completed
        this.done = false;         // whether the QSO is complete
        this.answerPreview = null; // the QSO that Answer would start, while a newly selected message can be answered
        this.cqPreview = null;     // the CQ that Call CQ would start, while there is no QSO or CQ
        this.steps = new StepsList();
        this.banner = new TxBanner({ clock, transmitter, qso, testMode });
        this.rules = new TxRules({ qso, dial, country, testMode });
        this.settings = new TxSettings({ transmitter, qso, radio, rules: this.rules, testMode, waterfall, onError, onChange: () => this.render() });
        this.status = new TxStatus({ qso, radio, dial, country, rules: this.rules, settings: this.settings, testMode, onSetClear, goTo });
        this.setUpButtons();
        this.txRows = this.createTxRows();
        qso.addEventListener('change', () => this.render());
        qso.addEventListener('error', (e) => this.onError(`Transmit turned off: ${e.detail.message}`));
    }

    /** What has to be done before the page can transmit: 'rules' (see TxRules.warning), or see BLOCKED
        and HACKRF_BLOCKED in tx_status.js. */
    get blocker() {
        return this.qso.blocker() ?? (this.rules.mayUse(this.qso.txFreqHz) ? null : 'rules') ?? this.settings.hackrf?.blocker ?? null;
    }

    /** Called when the output, its input, the dial frequency or the country changes. Turns transmit
        off if the page can't transmit any more, such as after changing to a band that isn't allowed
        or that the HackRF's filter isn't for. */
    checkOutput() {
        const { hackrf } = this.settings;
        if (hackrf) hackrf.gainDb = Number($('tx-gain').value);
        // TX frequency can have been changed since the message on air started. The panel says which rule.
        const againstRules = [this.qso.txFreqHz, this.transmitter.current?.freqHz].some((hz) => hz != null && !this.rules.mayUse(hz));
        if (!(againstRules || hackrf?.blocker) || !this.qso.transmitOn) return;
        this.halt();
        if (!againstRules && hackrf.blocker === 'load') this.onError(`Transmit turned off: confirm that a dummy load or ${hackrf.band} filter is connected.`);
    }

    setUpButtons() {
        const { transmitter, qso } = this;
        // While enabled, a press does nothing: "Transmit enabled" is a state, and Halt TX turns it off.
        $('tx-enable').addEventListener('click', () => qso.enableAfter(async (cancelled) => {
            if (transmitter.output === SOUND_CARD && !await this.settings.openSoundCard(cancelled)) return false;
            if (!this.testMode() && !this.settings.hackrf) {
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
            qso.callCq({ even: this.settings.txEven });
        });
        $('answer').addEventListener('click', () => this.answerSelected());
        $('stop-qso').addEventListener('click', () => qso.stopQso());
        $('tx-load').addEventListener('change', (e) => {
            this.settings.hackrf?.confirm(e.target.checked);
            this.checkOutput();
            this.render();
        });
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

    /** Stops any transmission now and turns Enable transmit off. */
    halt() {
        this.qso.halt();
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
        const hidden = !d || calling || (!!qsoWith && dx === qsoWith) || dx === qso.myCall || qso.isOwn(d, d.slot);
        const where = d && !this.dial.isTunedTo(d.dialHz) ? ` on ${this.nameDial(d.dialHz)}` : '';
        const label = `${qsoWith ? 'Abandon QSO and answer' : 'Answer'} ${dx ?? ''}${where}`.trim();
        answer.hidden = hidden;
        answer.textContent = label;
        this.noAnswer = hidden ? null : whyNoAnswer(d, dx, qso);
        answer.disabled = !!blocker || !!this.noAnswer;
        answer.title = this.noAnswer?.text ?? ''; // the line under Enable transmit may ask for My grid first
        // One filled button at a time: Call CQ while there is nothing else to do, Answer for a newly
        // selected message, then Enable transmit while a message is waiting to be sent. Never
        // during a QSO, which Answer would stop.
        const chosenCq = d === this.passedOver && !!qso.next;
        const newlySelected = !hidden && !qsoWith && d !== this.answered && !chosenCq && !this.noAnswer;
        const toAnswer = newlySelected && !blocker;
        answer.classList.toggle('primary', toAnswer);
        $('call-cq').classList.toggle('primary', !toAnswer && !qso.next && !blocker);
        const obstacle = this.noAnswer ?? (blocker && this.status.blockerLink(blocker, 'answer'));
        // In Band activity there is room for the tooltip's text, which a phone doesn't show.
        const inFull = obstacle?.title ? { text: `${obstacle.text}. ${obstacle.title}` } : obstacle;
        this.onAnswerChange({ hidden, label, blocker: inFull && toNode(inFull), primary: toAnswer });
        // Not for a message selected during the last QSO: the steps show first that the QSO is complete.
        this.answerPreview = newlySelected && !(done && d === this.selectedAtEnd) ? qso.newAnswer(d) : null;
        this.cqPreview = seq ? null : qso.newCq({ even: this.settings.txEven });

        const enable = $('tx-enable');
        $('tx-enable-text').textContent = qso.enabled ? 'Transmit enabled' : 'Enable transmit';
        // While CQ is paused, say that this goes on calling on the occupied frequency.
        const onOccupied = qso.cqPaused && this.settings.occupied;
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
        this.settings.render();
        this.rules.render();
        this.renderLoad();
        $('tx-test-note').hidden = !this.testMode();
        this.renderTransmitting();
    }

    /** The checkbox for a HackRF's dummy load or filter. */
    renderLoad() {
        const { hackrf } = this.settings;
        // After the country's rules, so that there is one thing to confirm at a time.
        $('tx-load-field').hidden = !hackrf?.band || !this.rules.mayUse(this.qso.txFreqHz);
        if (!hackrf?.band) return;
        $('tx-load').checked = !hackrf.blocker;
        $('tx-load-text').textContent = `Dummy load or ${hackrf.band} filter connected`;
    }

    renderSteps(sending) {
        const { qso, answerPreview, cqPreview } = this;
        const tx = this.transmitter.current;
        const onAir = sending ? { key: tx.key, text: tx.sent, ofLastQso: !this.qso.isOfThisQso(tx) } : null;
        this.steps.render(stepsSubject({ seq: qso.seq, next: qso.next, sending: onAir, answerPreview, cqPreview }), {
            enabled: qso.enabled, canEnable: !this.blocker, sending: onAir,
            waitingForReply: qso.waitingForReply, nextTxTime: qso.nextTxTime, receiving: qso.receiving(),
            skippingCq: qso.listening, cqPaused: qso.cqPaused, occupied: this.settings.occupied,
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
        this.banner.render({ sending, occupied: this.settings.occupied, occupant: this.settings.occupant }); // first: it has Halt TX
        this.renderSteps(sending);

        this.status.render({ blocker: qso.enabled ? null : this.blocker, noAnswer: this.noAnswer });
    }
}
