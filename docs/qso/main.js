// FT8 QSO page: creates the slot clock, receive pipeline, transmitter, QSO controller and
// radio control, and connects them to the page's panels (ui/*.js).
//
// URL options: ?fake-rtlsdr  simulated RTL-SDR, for testing without one
//              ?fake-hackrf  simulated HackRF, also for transmitting
//              ?fake-radio   simulated QMX or (tr)uSDX on a pretend serial port

import { SlotClock } from './slot_clock.js';
import { RxPipeline } from './rx_pipeline.js';
import { Waterfall } from './waterfall.js';
import { BandActivity, utcTime } from './band_activity.js';
import { Transmitter, SOUND_CARD } from './tx.js';
import { QsoController } from './qso_controller.js';
import { CountryCheck } from './country_check.js';
import { RadioControl } from './radio/radio_control.js';
import { HackRfOutput } from './radio/hackrf_output.js';
import { senderOf } from '../ft8_parts.js';
import { $, placeName, store } from './ui/dom.js';
import { ReceivePanel } from './ui/receive_panel.js';
import { RadioPanel, connectPtt } from './ui/radio_panel.js';
import { TransmitPanel } from './ui/transmit_panel.js';
import { LogPanel } from './ui/log_panel.js';
import { StationPanel } from './ui/station_panel.js';
import { LogBook } from './logbook.js';
import { Dial } from './dial.js';
import { ClockDisplay } from './ui/clock_display.js';
import { TxFreqPicker } from './ui/tx_freq_picker.js';

const SIGNAL_MS = 13200; // FT8 signals end this long after the start of their slot
const params = new URLSearchParams(location.search);

const clock = new SlotClock();
const pipeline = new RxPipeline({ clock });
const waterfall = new Waterfall(document.querySelector('.waterfall'));
const transmitter = new Transmitter({ clock });
// A recording says nothing about who is on my frequency now.
const receivingNow = () => receive.kind != null && receive.kind !== 'file';
const country = new CountryCheck({ store });
const qso = new QsoController({
    clock, transmitter, receiving: receivingNow, occupiedIn: (slot) => txFreqPicker.occupiedIn(slot),
    dialHz: () => dial.hz, mayTransmit: () => transmit.rules.mayUse(qso.txFreqHz),
});
const fakeRadio = params.has('fake-radio');
const radio = new RadioControl({ fake: fakeRadio, clock, store: fakeRadio ? null : store });
const dial = new Dial();
const logbook = new LogBook();

const hackrfOutput = new HackRfOutput();
const receive = new ReceivePanel({
    clock, pipeline, dial, radio, country, hackrfOutput,
    fakeRtl: params.has('fake-rtlsdr'), fakeHackrf: params.has('fake-hackrf'),
});
const onError = (message) => receive.showError(message);
const testMode = () => receive.testMode;
// Told apart from the dial frequency now, and from those of the messages in Band activity.
const nameDial = (hz) => placeName(hz, [dial.hz, ...bandActivity.slots.map((s) => s.dialHz)]);
const transmit = new TransmitPanel({
    clock, transmitter, qso, radio, dial, country, testMode, waterfall, onError, nameDial,
    onAnswerChange: (answer) => bandActivity.setAnswer(answer),
    onDeselect: () => bandActivity.deselect(),
    onSetClear: () => txFreqPicker.find(),
    goTo: (id) => {
        if (id === 'dial') receive.setUnfolded(true); // folded on phones while receiving
        if (id === 'my-country') station.setOpen(true);
        $(id).focus(); // also scrolls to it
    },
});
const txFreqPicker = new TxFreqPicker({ waterfall, settings: transmit.settings, rules: transmit.rules, qso, receiving: () => receive.kind != null });
const bandActivity = new BandActivity(document.querySelector('.band-activity'), {
    onHover: (d) => waterfall.showSignal(d ? d.freqHz : null),
    onSelect: (d) => transmit.select(d),
    isOwn: (d, slot) => qso.isOwn(d, slot),
    sentIn: (slot) => qso.sentIn(slot),
    isTunedTo: (hz) => dial.isTunedTo(hz),
    placeName: nameDial,
    worked: (call) => logbook.worked(call, { test: testMode() }),
    onPick: (d) => {
        transmit.select(d);
        // During a QSO this only selects the message: its Answer button says that the QSO will be abandoned.
        // The same for a message from another band, where Answer would change the dial frequency.
        if (!qso.qsoWith && dial.isTunedTo(d.dialHz)) transmit.answerSelected();
    },
    onAnswer: () => {
        transmit.answerSelected();
        // The next step is Enable transmit, in the panel below the list.
        if (qso.next && !qso.enabled) $('tx-enable').scrollIntoView({ block: 'center', behavior: 'smooth' });
    },
});
// Before RadioPanel, which makes the radio's frequency the dial's: that is no band change for a HackRF
// that the radio has just replaced as the transmitter.
radio.addEventListener('change', chooseTxOutput);
const radioPanel = new RadioPanel({ radio, dial, hackrf: () => !!transmitter.output?.ptt, onDisconnect: () => { if (!testMode()) qso.halt(); }, onError });
radio.addEventListener('change', () => receive.renderDialChoice());
radio.addEventListener('refused', (e) => receive.dialControl.showRefused(e.detail.hz)); // after RadioPanel's listener
connectPtt({ transmitter, radio, testMode, halt: () => qso.halt(), onError });
transmitter.addEventListener('stalled', () => {
    qso.halt();
    onError('Transmit stopped: the audio output stopped working, or the computer was asleep. Check the audio output, then enable transmit again.');
});
new LogPanel(logbook);
logbook.addEventListener('change', () => bandActivity.render());
for (const option of document.querySelectorAll('input[name="ba-filter"]')) {
    option.checked = option.value === store.get('baFilter', 'all');
    if (option.checked) bandActivity.setFilter(option.value);
    option.addEventListener('change', () => { store.set('baFilter', option.value); bandActivity.setFilter(option.value); });
}
const clockDisplay = new ClockDisplay(clock);

const station = new StationPanel({ qso, country, onChange: (call) => { pipeline.setMyCall(call); bandActivity.setMyCall(call); } });

// The waterfall help starts closed on a phone, where it would fill a third of the screen.
if (matchMedia('(max-width: 640px)').matches) document.querySelector('.wf-help').open = false;

// ---- Receiving ----
pipeline.addEventListener('ready', (e) => waterfall.setGeometry(e.detail));
pipeline.addEventListener('slot', (e) => {
    const { slot, start, label } = e.detail;
    waterfall.markSlot(start != null ? utcTime(start) : label, slot);
    txFreqPicker.render();
});
pipeline.addEventListener('row', (e) => waterfall.addRow(e.detail.row, e.detail.time));
pipeline.addEventListener('decodes', (e) => {
    const result = e.detail;
    // The last slot is decoded after its input has stopped, so this can't use receive.testMode.
    const simulated = result.start != null && receive.simulated; // a file has no start time
    // The dial may have changed since the messages were sent, or during the slot.
    const { start, receivedFrom, receivedSeconds } = result;
    const dialHz = start != null && receive.usesDial ? dial.during(
        clock.toDeviceTime(receivedFrom),
        clock.toDeviceTime(Math.min(start + SIGNAL_MS, receivedFrom + receivedSeconds * 1000)),
    ) : null;
    for (const d of result.decodes) {
        // Received back, my last message to VK3FABC would be "VK3FABC <...> 73": see callsigns.js.
        const text = qso.ownTransmission(d, result.slot)?.text ?? d.text;
        Object.assign(d, { text, simulated, dialHz });
    }
    bandActivity.addSlot(result, dialHz);
    waterfall.addDecodes(result.slot, result.decodes.map((d) => ({ ...d, from: senderOf(d), kind: qso.isOwn(d, result.slot) ? 'own' : bandActivity.classify(d.text) })));
    txFreqPicker.render();
    qso.onDecodes(result);
    // Correct the clock from received signals, but not from simulated ones.
    if (receive.realSignals && typeof result.slot === 'number') {
        clock.addSlotDts(result.slot, result.decodes.filter(d => d.snr == null || d.snr > -18).map(d => d.dt));
    }
});
pipeline.addEventListener('error', (e) => onError(`Decoder error: ${e.detail.message}`));

// Transmit audio goes to the simulated band in test mode, to a (tr)uSDX over its USB cable when
// it is connected that way, or else to the sound card. While a HackRF is the input, it transmits,
// unless a radio is connected as well. When that changes, transmitting halts, so
// a QSO with the simulated station can't carry on over the air (or the other way round), and a
// (tr)uSDX that disconnects doesn't leave the page playing FT8 through the computer's speakers.
function chooseTxOutput() {
    const hackrf = receive.chosenKind === 'hackrf' && !radio.link;
    const output = hackrf ? hackrfOutput : receive.testMode ? null : radio.stream ?? SOUND_CARD;
    if (output !== transmitter.output) {
        transmit.halt();
        transmitter.output = output;
    }
    transmit.checkOutput();
    transmit.render();
    radioPanel.render();
}
receive.addEventListener('change', () => { chooseTxOutput(); bandActivity.render(); });
chooseTxOutput();
// Signals from an earlier start, input or band say nothing about which frequencies are clear now.
let heardKind = null;
receive.addEventListener('change', () => {
    if (receive.kind !== heardKind) { heardKind = receive.kind; waterfall.history.forgetSlots(); transmit.settings.fillOutputList(); } // names are listed once the microphone is allowed
    txFreqPicker.render();
});
// A QSO or CQ doesn't carry on by itself on another band. Messages decoded after the change still
// count for it, so a QSO that they complete is logged.
let lastDialHz = dial.hz;
dial.addEventListener('change', () => {
    if (!dial.isTunedTo(lastDialHz)) qso.halt();
    lastDialHz = dial.hz ?? lastDialHz;
});
dial.addEventListener('change', () => { transmit.checkOutput(); transmit.render(); bandActivity.render(); waterfall.history.forgetSlots(); txFreqPicker.render(); });
country.addEventListener('change', () => { transmit.checkOutput(); transmit.render(); receive.renderDialChoice(); });
// Only Test signals has a station that answers; a simulated RTL-SDR doesn't.
transmitter.addLoopback((tx) => { if (receive.testMode) receive.source?.hear?.(tx); });

// ---- Log ----
qso.addEventListener('change', () => pipeline.setDxCall(qso.seq?.dxCall));
qso.addEventListener('logged', (e) => {
    const c = e.detail;
    const test = receive.testMode;
    logbook.add({
        startTime: c.startTime, endTime: c.endTime,
        dxCall: c.dxCall, dxGrid: c.dxGrid, sentReport: c.sentReport, rcvdReport: c.rcvdReport,
        myCall: qso.myCall, myGrid: qso.myGrid,
        dialHz: test ? null : c.dialHz,
        txFreqHz: c.txFreqHz, mode: clock.mode.id, test,
    });
});

// ---- Clock, level meter, transmit timing: about 10 times a second ----
setInterval(() => {
    clockDisplay.render();
    receive.renderLevel();
    qso.tick();
    transmit.renderTransmitting();
}, 100);
clockDisplay.render();
receive.render();
pipeline.start().catch((err) => onError(`Decoder failed to load: ${err.message}. Reload the page to try again.`));

// For debugging from the browser console.
window.qso = { clock, pipeline, waterfall, bandActivity, transmitter, controller: qso, radio, receive, transmit, logbook, dial, country };
