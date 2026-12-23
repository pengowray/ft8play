// FT8 QSO page: creates the slot clock, receive pipeline, transmitter, QSO controller and
// radio control, and connects them to the page's panels (ui/*.js).
//
// URL options: ?fake-rtlsdr  simulated RTL-SDR, for testing without one
//              ?fake-radio   simulated QMX or (tr)uSDX on a pretend serial port

import { SlotClock } from './slot_clock.js';
import { RxPipeline } from './rx_pipeline.js';
import { Waterfall } from './waterfall.js';
import { BandActivity, utcTime } from './band_activity.js';
import { Transmitter, SOUND_CARD } from './tx.js';
import { QsoController } from './qso_controller.js';
import { RadioControl } from './radio/radio_control.js';
import { senderOf } from '../ft8_parts.js';
import { $, store } from './ui/dom.js';
import { ReceivePanel } from './ui/receive_panel.js';
import { RadioPanel, connectPtt } from './ui/radio_panel.js';
import { TransmitPanel } from './ui/transmit_panel.js';
import { LogPanel } from './ui/log_panel.js';
import { StationPanel } from './ui/station_panel.js';
import { LogBook } from './logbook.js';
import { bandName } from './bands.js';
import { Dial } from './dial.js';
import { ClockDisplay } from './ui/clock_display.js';
import { TxFreqPicker } from './ui/tx_freq_picker.js';

const params = new URLSearchParams(location.search);

const clock = new SlotClock();
const pipeline = new RxPipeline({ clock });
const waterfall = new Waterfall(document.querySelector('.waterfall'));
const transmitter = new Transmitter({ clock });
// A recording says nothing about who is on my frequency now.
const receivingNow = () => receive.kind != null && receive.kind !== 'file';
const qso = new QsoController({ clock, transmitter, receiving: receivingNow, occupiedIn: (slot) => txFreqPicker.occupiedIn(slot) });
const fakeRadio = params.has('fake-radio');
const radio = new RadioControl({ fake: fakeRadio, clock, store: fakeRadio ? null : store });
const dial = new Dial();
const logbook = new LogBook();

const receive = new ReceivePanel({ clock, pipeline, dial, radio, fakeRtl: params.has('fake-rtlsdr') });
const onError = (message) => receive.showError(message);
const testMode = () => receive.testMode;
const transmit = new TransmitPanel({
    clock, transmitter, qso, radio, testMode, waterfall, onError,
    onAnswerChange: (answer) => bandActivity.setAnswer(answer),
    onDeselect: () => bandActivity.deselect(),
    onSetClear: () => txFreqPicker.find(),
});
const txFreqPicker = new TxFreqPicker({ waterfall, transmit, qso, receiving: () => receive.kind != null });
const bandActivity = new BandActivity(document.querySelector('.band-activity'), {
    onHover: (d) => waterfall.showSignal(d ? d.freqHz : null),
    onSelect: (d) => transmit.select(d),
    isOwn: (d, slot) => qso.isOwn(d, slot),
    worked: (call) => logbook.worked(call, { test: testMode() }),
    onPick: (d) => {
        transmit.select(d);
        // During a QSO this only selects the message: its Answer button says that the QSO will be abandoned.
        if (!qso.qsoWith) transmit.answerSelected();
    },
    onAnswer: () => {
        transmit.answerSelected();
        // The next step is Enable transmit, in the panel below the list.
        if (qso.next && !qso.enabled) $('tx-enable').scrollIntoView({ block: 'center', behavior: 'smooth' });
    },
});
new RadioPanel({ radio, dial, onDisconnect: () => { if (!testMode()) qso.halt(); }, onError });
radio.addEventListener('change', () => receive.renderDialChoice());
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

new StationPanel({ qso, onChange: (call) => { pipeline.setMyCall(call); bandActivity.setMyCall(call); } });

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
    for (const d of result.decodes) d.simulated = simulated;
    bandActivity.addSlot(result, receive.realSignals && receive.kind !== 'file' ? bandName(dial.hz) : null);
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
// it is connected that way, or else to the sound card. When that changes, transmitting halts, so
// a QSO with the simulated station can't carry on over the air (or the other way round), and a
// (tr)uSDX that disconnects doesn't leave the page playing FT8 through the computer's speakers.
function chooseTxOutput() {
    const output = receive.testMode ? null : radio.stream ?? SOUND_CARD;
    if (output === transmitter.output) return;
    transmit.halt();
    transmitter.output = output;
}
receive.addEventListener('change', () => { chooseTxOutput(); transmit.render(); bandActivity.render(); });
chooseTxOutput();
transmit.render();
// Signals from an earlier start, input or band say nothing about which frequencies are clear now.
let heardKind = null;
receive.addEventListener('change', () => {
    if (receive.kind !== heardKind) { heardKind = receive.kind; waterfall.history.forgetSlots(); transmit.fillOutputList(); } // names are listed once the microphone is allowed
    txFreqPicker.render();
});
dial.addEventListener('change', () => { waterfall.history.forgetSlots(); txFreqPicker.render(); });
radio.addEventListener('change', chooseTxOutput);
// Only Test signals has a station that answers; a simulated RTL-SDR doesn't.
transmitter.addLoopback((tx) => { if (receive.testMode) receive.source?.hear?.(tx); });

// ---- Log ----
qso.addEventListener('logged', (e) => {
    const c = e.detail;
    const test = receive.testMode;
    logbook.add({
        startTime: c.startTime, endTime: c.endTime,
        dxCall: c.dxCall, dxGrid: c.dxGrid, sentReport: c.sentReport, rcvdReport: c.rcvdReport,
        myCall: qso.myCall, myGrid: qso.myGrid,
        dialHz: test ? null : dial.hz,
        txFreqHz: qso.txFreqHz, mode: clock.mode.id, test,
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
window.qso = { clock, pipeline, waterfall, bandActivity, transmitter, controller: qso, radio, receive, transmit, logbook, dial };
