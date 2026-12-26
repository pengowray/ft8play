// Receive panel: chooses where audio comes from (sound card, QMX, (tr)uSDX, RTL-SDR,
// HackRF, test signals or an audio file), starts and stops it, and shows the receive status line and input level.
// The status line also shows errors from the other panels (see showError).
//
// Each input is a module in ui/inputs/ with the same shape: kind, realSignals, help,
// levelWarning, show(on), start({clock, onAudio, onError}) -> source, status(source),
// startError(err) -> message or null. The audio file input has opensFile and open() instead
// of start(). The Dial frequency list (DialControl) is shared by all inputs.
//
// Events: 'change' when a source starts or stops.

import { SoundCardInput } from './inputs/sound_card_input.js';
import { QmxInput } from './inputs/qmx_input.js';
import { TrusdxInput } from './inputs/trusdx_input.js';
import { RtlSdrInput } from './inputs/rtlsdr_input.js';
import { HackRfInput } from './inputs/hackrf_input.js';
import { TestSignalsInput } from './inputs/test_input.js';
import { AudioFileInput } from './inputs/file_input.js';
import { DialControl } from './dial_control.js';
import { formatMHz } from '../bands.js';
import { $, store } from './dom.js';

export class ReceivePanel extends EventTarget {
    /**
     * @param {{clock: import('../slot_clock.js').SlotClock, pipeline: import('../rx_pipeline.js').RxPipeline,
     *          dial: import('../dial.js').Dial, radio: import('../radio/radio_control.js').RadioControl,
     *          country: import('../country_check.js').CountryCheck,
     *          hackrfOutput: import('../radio/hackrf_output.js').HackRfOutput,
     *          fakeRtl?: boolean, fakeHackrf?: boolean}} options
     *   fakeRtl, fakeHackrf: use a simulated RTL-SDR (?fake-rtlsdr) or HackRF (?fake-hackrf)
     */
    constructor({ clock, pipeline, dial, radio, country, hackrfOutput, fakeRtl = false, fakeHackrf = false }) {
        super();
        const cat = () => !!radio.radio; // radio control reads and sets the radio's frequency
        this.fakeRtl = fakeRtl;
        this.fakeHackrf = fakeHackrf;
        this.radio = radio;
        this.clock = clock;
        this.pipeline = pipeline;
        this.source = null;       // running live source
        this.kind = null;         // kind of the running input
        this.simulated = false;   // the last input started was a simulated one (also after it stops)
        this.usesDial = false;    // the last input started receives on the dial frequency (also after it stops)
        this.error = '';
        this.panel = document.querySelector('.rx');
        this.starting = false;    // connecting to the chosen input

        const running = (kind) => () => (this.kind === kind ? this.source : null);
        this.inputs = {
            soundcard: new SoundCardInput({
                cat,
                restart: async () => { if (this.kind === 'soundcard') { await this.stop(); await this.start(); } },
            }),
            qmx: new QmxInput({ radio, setState: (text) => this.setState(text) }),
            trusdx: new TrusdxInput({ radio, setState: (text) => this.setState(text) }),
            rtlsdr: new RtlSdrInput({ dial, fake: fakeRtl, running: running('rtlsdr') }),
            hackrf: new HackRfInput({
                dial, fake: fakeHackrf, running: running('hackrf'), output: hackrfOutput,
                onError: (message) => this.showError(message),
            }),
            test: new TestSignalsInput(),
            file: new AudioFileInput({
                clock, pipeline,
                setState: (text) => { this.error = ''; this.setState(text); },
                showError: (message) => this.showError(message),
            }),
        };

        this.dialControl = new DialControl({ dial, country, cat });
        this.setUpSourceChoice();
        // On phones the input choice and settings are folded while receiving (see qso.css).
        $('rx-fold').addEventListener('click', () => this.setUnfolded(!this.unfolded));
        dial.addEventListener('change', () => this.renderFold());
        this.dial = dial;
        this.setUnfolded(false);
        $('rx-toggle').addEventListener('click', async () => {
            if (this.input.opensFile) { this.input.open(); return; }
            if (this.source) await this.stop(); else await this.start();
        });
    }

    /** True while Test signals, or a simulated RTL-SDR, HackRF or QMX, is chosen, also before receiving
        starts: nothing is really transmitted. */
    get testMode() {
        const kind = this.chosenKind;
        return kind === 'test' || (kind === 'rtlsdr' && this.fakeRtl) || (kind === 'hackrf' && this.fakeHackrf) || (kind === 'qmx' && this.radio.fake);
    }

    /** True when decodes come from real signals, which can be used to correct the clock. */
    get realSignals() {
        return !!this.kind && this.inputs[this.kind].realSignals;
    }

    /** The kind of the running input, or else of the chosen one. */
    get chosenKind() {
        return this.kind ?? this.selectedKind;
    }

    get selectedKind() {
        return document.querySelector('input[name="source"]:checked').value;
    }

    /** The chosen input (which may not be running). */
    get input() {
        return this.inputs[this.selectedKind];
    }

    setUpSourceChoice() {
        const saved = document.querySelector(`input[name="source"][value="${store.get('source', 'test')}"]`);
        if (saved) saved.checked = true;
        document.querySelectorAll('input[name="source"]').forEach((r) => r.addEventListener('change', async () => {
            await this.stop();
            this.error = ''; // it was about the previous input
            store.set('source', this.selectedKind);
            this.render();
        }));
    }

    async start() {
        this.error = '';
        const input = this.input;
        const { clock, pipeline } = this;
        this.starting = true;
        this.renderStartButton();
        try {
            await pipeline.start();
            const onAudio = (samples, startTime) => pipeline.pushAudio(samples, startTime);
            const onError = (message) => { this.showError(message); this.stop(); };
            this.source = await input.start({ clock, onAudio, onError });
            this.kind = input.kind;
            this.simulated = this.testMode;
            this.usesDial = this.kind !== 'test';
        } catch (err) {
            this.source = null;
            this.kind = null;
            this.showError(input.startError(err) ?? `Could not start receiving: ${err.message}`);
        }
        this.starting = false;
        this.render();
    }

    async stop() {
        if (!this.source) return;
        this.setUnfolded(false); // for the next start; everything is shown while not receiving
        await this.source.stop();
        this.source = null;
        this.kind = null;
        this.pipeline.flush();
        this.render();
    }

    /** Shows an error in the status line until the next start. */
    showError(message) {
        this.error = message;
        this.render();
    }

    setUnfolded(unfolded) {
        this.unfolded = unfolded;
        this.panel.classList.toggle('unfolded', unfolded);
        $('rx-fold').setAttribute('aria-expanded', String(unfolded));
        this.renderFold();
    }

    /** The button that shows the folded rows. It has the dial frequency, if the input uses one. */
    renderFold() {
        const hz = $('dial-field').hidden ? null : this.dial.hz;
        $('rx-fold').textContent = `Receive settings${hz ? `: dial ${formatMHz(hz)}` : ''}`;
    }

    setState(text, cls = '') {
        const el = $('rx-state');
        el.textContent = text;
        el.className = `rx-state ${cls}`;
    }

    render() {
        const { source } = this;
        const input = this.input;
        for (const i of Object.values(this.inputs)) i.show(i === input);
        this.renderDialChoice();
        this.renderStartButton();
        $('level-wrap').hidden = !source;
        this.panel.classList.toggle('receiving', !!source);

        if (this.starting && !this.error) return; // the input shows its own progress
        if (this.error) this.setState(this.error, 'error');
        else if (source) this.setState(this.inputs[this.kind].status(source), 'running');
        else if (!input.opensFile) this.setState('Not receiving');
        this.dispatchEvent(new CustomEvent('change'));
    }

    /** Start or Stop. While an input is connecting, neither it nor the input choice can be pressed. */
    renderStartButton() {
        $('rx-toggle').textContent = this.input.opensFile ? 'Open audio file…' : this.source ? 'Stop receiving' : 'Start receiving';
        $('rx-toggle').disabled = this.starting;
        document.querySelector('.source').inert = this.starting;
    }

    /** The Dial frequency list and help, which depend on radio control (called when it changes). */
    renderDialChoice() {
        this.dialControl.render(this.selectedKind);
        $('source-help').textContent = this.input.help;
        $('source-help').hidden = !!this.source; // it is about starting
        // Hide the settings row when the chosen input has no settings.
        this.renderFold();
        $('rx-settings').hidden = [...$('rx-settings').children].every((el) => el.hidden);
    }

    /** Input level meter; called about 10 times a second. */
    renderLevel() {
        const { source } = this;
        if (!source) return;
        $('level').value = Math.max(-60, Math.min(0, source.level));
        let text = Number.isFinite(source.level) ? `${source.level.toFixed(0)} dBFS` : '';
        if (source.level > -1) text += this.inputs[this.kind].levelWarning;
        $('level-db').textContent = text;
    }
}
