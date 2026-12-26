// The settings in the Transmit panel: TX frequency, even or odd slots, listening between CQs, and the audio
// output and level, or a HackRF's gain. They are saved in the browser.

import { SOUND_CARD } from '../tx.js';
import { TX_FREQ_MIN_HZ, TX_FREQ_MAX_HZ } from '../tx_freq.js';
import { PARTNER } from '../sources/test_signals.js';
import { findQmxs } from '../sources/qmx_audio.js';
import { $, store } from './dom.js';

// The page checks the country's rules only (see CountryCheck).
const LICENCE = 'Transmitting needs an amateur radio licence that covers the band and power.';

const txFreqInRange = (value) => Math.max(TX_FREQ_MIN_HZ, Math.min(TX_FREQ_MAX_HZ, Math.round(value || 1500)));

export class TxSettings {
    /**
     * @param {{transmitter: import('../tx.js').Transmitter, qso: import('../qso_controller.js').QsoController,
     *          radio: import('../radio/radio_control.js').RadioControl, rules: import('./tx_rules.js').TxRules,
     *          testMode: () => boolean, waterfall: import('../waterfall.js').Waterfall,
     *          onError: (message: string) => void, onChange: () => void}} options
     *   onChange: a setting has changed that the rest of the Transmit panel shows
     */
    constructor({ transmitter, qso, radio, rules, testMode, waterfall, onError, onChange }) {
        Object.assign(this, { transmitter, qso, radio, rules, testMode, waterfall, onError, onChange });
        this.occupied = false; // whether other stations are on my TX frequency
        this.occupant = null;  // the callsign of one of them, if known
        this.setUp();
        radio.addEventListener('change', () => { this.applyLevel(); this.syncOutput(); }); // syncOutput also shows the right settings
    }

    setUp() {
        const { transmitter, qso, radio } = this;
        const txFreq = $('tx-freq');
        txFreq.value = store.get('txFreq', '1500');
        this.applyTxFreq(Number(txFreq.value)); // later changes: see TxFreqPicker

        const level = $('tx-level');
        level.value = store.get('txLevel', '0.5');
        this.applyLevel = () => {
            // A QMX in Digi mode makes its own signal from the frequency of the audio. It ignores
            // audio below 80% of full level, and the level doesn't change its output power.
            transmitter.setLevel(radio.isQmx ? 1 : Number(level.value));
            $('tx-level-value').textContent = `${Math.round(transmitter.level * 100)}%`;
            this.renderSummary();
        };
        level.addEventListener('input', () => { this.applyLevel(); store.set('txLevel', level.value); });
        this.applyLevel();

        const gain = $('tx-gain'); // of a HackRF
        gain.value = store.get('hackrfTxGain', '0');
        this.showGain = () => {
            $('tx-gain-value').textContent = `${gain.value} dB`;
            this.renderSummary();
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

        $('tx-parity').value = store.get('txParity', 'even');
        $('tx-parity').addEventListener('change', (e) => {
            store.set('txParity', e.target.value);
            qso.setTxEven(e.target.value === 'even');
            this.onChange();
        });

        const listen = $('cq-listen');
        listen.checked = store.get('cqListen', 'on') === 'on';
        qso.listenBetweenCqs = listen.checked;
        listen.addEventListener('change', () => {
            store.set('cqListen', listen.checked ? 'on' : 'off');
            qso.listenBetweenCqs = listen.checked;
            pause.disabled = !listen.checked;
            this.onChange();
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

    /**
     * Sets my transmit audio frequency, from the field or a click in the waterfall. While transmit is
     * on, a frequency that would stop it is refused: the click may have been a mistake.
     * @returns {string|null} why it was refused, or null
     */
    setTxFreq(value) {
        const hz = txFreqInRange(value), before = this.qso.txFreqHz;
        if (this.qso.transmitOn && !this.rules.mayUse(hz)) {
            $('tx-freq').value = before;
            return this.rules.warningAt(hz).text;
        }
        this.applyTxFreq(hz);
        this.onChange();
        return null;
    }

    applyTxFreq(value) {
        const hz = txFreqInRange(value);
        $('tx-freq').value = hz;
        store.set('txFreq', hz);
        this.qso.setTxFreq(hz);
        this.waterfall.setTxFreq(hz);
        this.renderSummary();
    }

    /** Whether I send in even slots: the choice in the settings, or what the QSO uses. */
    get txEven() { return $('tx-parity').value === 'even'; }

    /** Marks the transmit frequency as used by other stations. `by` is the callsign of one of them, if known. */
    setTxOccupied(occupied, by = null) {
        this.occupied = occupied;
        this.occupant = by;
        this.renderSummary();
        if (this.qso.cqPaused) this.onChange();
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
        this.renderFields();
        const changed = id !== transmitter.outputDeviceId;
        if (transmitter.output === SOUND_CARD && (qso.enabled || transmitter.current) && (changed || (qmx && !id))) {
            qso.halt();
            this.onError(qmx && !id ? 'Transmit turned off: the page could not find the QMX\'s audio output.' : 'Transmit turned off: the audio output changed.');
        }
        if (!changed) return;
        try {
            await transmitter.setOutputDevice(id);
        } catch (err) {
            this.onError(`Could not use audio output "${select.selectedOptions[0]?.textContent}": ${err.message}`);
        }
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

    /** Starts the audio output. Returns false, after showing the error, if the page can't transmit with it. */
    async openSoundCard(cancelled) {
        if (this.choosesQmxOutput && !$('tx-output').value) {
            this.onError('Transmit not enabled: the page could not find the QMX\'s audio output. Choose QMX under Receive from and press Start receiving, or choose the QMX in the Audio output list in the transmit settings.');
            $('tx-output').closest('details').open = true;
            $('tx-output').focus();
            return false;
        }
        try {
            await this.transmitter.ensureAudio();
        } catch (err) {
            if (!cancelled()) this.onError(`Audio output failed, transmit not enabled: ${err.message}`);
            return false;
        }
        return true;
    }

    render() {
        this.renderSummary();
        this.renderFields();
    }

    /** The settings' values, for the line that opens them. */
    renderSummary() {
        $('tx-settings-summary').textContent = `${this.qso.txFreqHz} Hz${this.occupied ? ' (occupied)' : ''}, ${$('tx-parity').value} slots`;
        $('tx-settings-level').textContent = this.hackrf ? `, TX gain ${$('tx-gain-value').textContent}` : `, level ${$('tx-level-value').textContent}`;
        $('tx-settings-level').classList.toggle('no-room', !!this.occupied);
        const key = `${this.qso.txFreqHz} ${this.txEven}`;
        if (key !== this.txKey) { this.txKey = key; this.onTxChange?.(); }
    }

    /** Shows the settings of the output in use, and where the transmit audio goes. */
    renderFields() {
        const usb = !!this.radio.stream && !this.testMode();
        const qmx = !this.testMode() && this.choosesQmxOutput && !!this.qmxOutputId && $('tx-output').value === this.qmxOutputId;
        const { hackrf } = this;
        $('tx-output-field').hidden = usb || qmx || !!hackrf;
        $('tx-level-field').hidden = this.radio.isQmx || !!hackrf;
        $('tx-gain-field').hidden = !hackrf;
        $('tx-help').textContent = hackrf ? `Transmits from the HackRF's antenna socket. ${LICENCE}`
            : usb ? `Transmit audio goes to the (tr)uSDX over the USB cable. ${LICENCE}`
            : qmx ? `Transmit audio goes to the QMX over the USB cable. Set the QMX's volume to 100% in the computer's sound settings: the QMX does not transmit if the audio level is below 80%. ${LICENCE}` : this.testMode()
            ? `The simulated station ${PARTNER.call} receives your messages, calls CQ, and answers your CQ.`
            : `Audio output: ${$('tx-output').selectedOptions[0]?.textContent}. PTT: ${this.radio.pttDescription}. ${LICENCE}`;
    }
}
