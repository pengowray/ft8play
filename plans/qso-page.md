# Plan: two-way FT8 page (TX and RX)

Status: steps 1 to 5 below are built at `docs/qso/` (live at /qso/), tested here with simulated inputs only. Written 2026-10-13, updated 2026-12-26.

Built so far:
- Receive: ft8_lib's decoder in wasm (`docs/ft8_rx.js`, checked against native ft8_lib on 69 recordings), slot clock with DT-based correction, inputs from a sound card, an RTL-SDR (WebUSB, `docs/vendor/webrtlsdr`), test signals, or an audio file; zoomable waterfall with decode labels; band activity.
- Transmit: `gen_ft8wave` port, transmitter scheduled on the AudioContext clock, WSJT-X-style sequencer (Tx1 to Tx6), controller that books messages per slot, transmit panel and log; Enable transmit per QSO (it turns off when the QSO is complete), Halt TX (in the banner at the bottom of the window, which is shown all the time that transmit is on, and Escape). During a QSO, Call CQ is disabled and answering another station needs its "Abandon QSO and answer" button. Halt TX keeps the QSO; Abandon QSO (Stop CQ, Stop calling) drops it. Both turn transmit off.
- Steps of the QSO (`docs/qso/qso_steps.js`, `docs/qso/ui/steps_list.js`): the Transmit panel lists the QSO's messages, mine and the other station's, in the order in which they are expected.
  - Before the user presses Call CQ or Answer, the list shows what that button would start. The preview is made by the sequencer itself, so it is the same as the QSO that follows.
  - Done messages have a tick, the current one has an arrow and says what is happening ("Sending now", "Listening for a report"), and later ones are grey. Parts that aren't known yet, such as the report, are in italics. The row "QSO will be logged" is after the message with which the page logs the QSO. A preview also says how long the QSO takes, with one message in each slot ("takes at least 75 s").
  - The steps are only for reading. The messages Tx1 to Tx5 are in a fold, "Choose the next message", because some of them aren't in the QSO that is under way, and a mistaken press on the last step would send 73 and log the QSO. Tx6 is the Call CQ button.
  - A message chosen there is repeated until a reply comes, as in WSJT-X. Until December 2026 it was sent once. The choice changes only what is sent: the page still knows what has been sent and received, so that RR73 or 73 logs the QSO whatever was chosen, if my R+report has been on air. If the other station repeats its last message before the chosen one is sent, the choice stays.
  - When the next message changes while another one is on air, the one on air has its own row, with the text that is being sent.
  - If the same station calls again with its grid or a report after a complete QSO, that is a new QSO with its own log entry. If it repeats R+report or RR73 of the QSO that is logged already, RR73 or 73 is sent again and nothing is logged. That is also so after Call CQ (R+report only) and with Answer.
  - The page sends in the slots in which the other station doesn't, also if one of them changes slots during the QSO. After the user changes slots, the slot after the last message is left free, because the reply to it comes then.
  - If the user abandons a QSO after sending a report, and the station's R+report comes later, the log has the report and grid of the abandoned QSO.
  - After 12 tries without a reply, transmit turns off. The message stays ready, and a late reply still counts.
  - The list always has the height of six rows and a label, so that the buttons below it don't move.
- Radio control: Web Serial with Kenwood TS-480 CAT (QMX, (tr)uSDX) or RTS/DTR PTT.
- (tr)uSDX over one USB cable: receive audio, transmit audio and CAT on the same serial port (`docs/qso/radio/trusdx_stream.js`; the facts it relies on and their sources are in its header comment). The connection belongs to Radio control; the (tr)uSDX audio input connects it if needed. Transmit audio goes to `Transmitter.output`, which is the sound card, the (tr)uSDX, or nothing (test mode).
- QMX over one USB cable: the QMX choice under Receive from connects CAT, sets Digi mode and receives from the QMX's USB sound card, which it finds by name (`docs/qso/sources/qmx_audio.js`). While a QMX is connected, transmit audio goes to its sound card too, and the user's saved audio output is used again afterwards. If exactly one QMX sound card isn't found, the user chooses the output, and transmit stays off until then.
- Log: saved in the browser (localStorage, `docs/qso/logbook.js`) and downloaded as ADIF (`docs/qso/adif.js`). Test-mode QSOs are shown but never saved or exported. The plan said IndexedDB; a JSON list in localStorage is enough for thousands of QSOs and needs no async code or schema versions. A QSO that fails to save stays pending and is saved with the next one.
- Clock: automatic correction from decoded DTs, or a manual correction (popover on the header's clock button).
- Sound card input: the AudioContext runs at the device rate and `docs/qso/dsp/resample.js` converts to 12 kHz, so Firefox (which won't resample a microphone into a 12 kHz context) should work.
- Test doubles: `?fake-rtlsdr` (simulated stick), `?fake-radio` (simulated QMX or (tr)uSDX), and test signals with a simulated station (WA9XYZ) that completes QSOs.
- Dial frequency: one setting (`docs/qso/dial.js`, list in `docs/qso/ui/dial_control.js`) used by the RTL-SDR, the radio and the log. The user's choice tunes the radio (CAT) and the RTL-SDR; while CAT is connected the radio's own frequency becomes the dial and the RTL-SDR follows it. If the radio stays on its frequency, for example because it doesn't have the chosen band, a note beside the list says so, and the choice is not saved. Checked with the simulated radio only (`?fake-radio`, which has no band above 54 MHz). With a sound card and no CAT it starts unset and is only recorded in the log.
- Regions in the Dial frequency list: there is a Country setting (next item) and no ITU region setting, because FT8's usual dial frequencies on HF, 6 m and 2 m are the same in all three regions. Without a country, the list ends with the frequencies that only some countries use, under headings that say where: 60 m (some countries in every region), 4 m (some countries in Region 1), 1.25 m (some countries in Region 2), 432.313 MHz, which Australia uses instead of 432.174 MHz, and the four that Japanese stations use for contacts within Japan (3.531, 7.041, 144.460 and 430.510 MHz). Sources, checked 2026-12-26: WSJT-X 3.0.2 `models/FrequencyList.cpp` and the Australian band plan of February 2026.
- Country setting (`docs/qso/countries.js`, `docs/qso/country_check.js`): the page compares the dial frequency and the TX frequency with the frequencies that a country's amateurs may use. For example, Australia has no 60 m band, and in the UK nothing may be transmitted above 5.358 MHz, so with the dial on 5.357 MHz the TX frequency can be at most 950 Hz, because an FT8 signal is 50 Hz wide.
  - The country is found from My call. Another one can be chosen, or "Other country (rules not checked)". Callsigns of islands and territories whose rules weren't looked up give no country.
  - When the rules are against a frequency, Enable transmit stays off until the user ticks "My licence or permit allows TX on 60 m" or changes the frequency. The tick is saved for that country and band, or for that limit. While transmit is on, a TX frequency that is against the rules is refused, and another dial frequency or country turns transmit off.
  - The page can only find something wrong. It doesn't know the licence class, the power or conditions such as the place, so it never says that transmitting is allowed. In test mode nothing is checked.
  - The dial list stays complete, for listening. Frequencies that the country doesn't allow come last, under "TX not allowed in Australia", for example.
  - The ranges are from each regulator's current document, checked on 2026-12-26, and named in a comment for each country. Three more were looked up and left out. Argentina's band plan lists digital modes only in some parts of 160 m, 2 m and 70 cm, and doesn't say whether FT8 may be used in the parts for RTTY. Thailand's current band list (2017) couldn't be read. India's only published licence list is from 2010 and differs from its 2025 frequency plan.
  - To check in 2027: Germany (the frequency ordinance prepares for 4 m), Italy (whether the experiments on 1810 to 1830 kHz and 4 m are renewed), Spain (contests on 1850 to 2000 kHz).
- Receive panel: one module per input in `docs/qso/ui/inputs/` (sound card, QMX, (tr)uSDX, RTL-SDR, test signals, audio file), all with the same shape, so a new input is one new module.
- Node tests: `node --test "tools/qso-tests/*.test.mjs"` (slot clock, receive pipeline, QSO controller, waveform, IQ to audio, resampler, sequencer, CAT, (tr)uSDX streaming, log and ADIF, dial, country rules, steps of the QSO, nonstandard callsigns).

Known limits:
- Nonstandard callsigns (VK3FABC, GB100RSGB, PJ4/K1ABC) work as My call and as the other station's, with the same messages as WSJT-X: see `docs/qso/callsigns.js`. A QSO of two nonstandard callsigns, or of a nonstandard one and one that ends in /P or /R, is refused, as in WSJT-X. My call can have up to 11 characters, the most that a message has room for. The encoder accepts `<VK3FABC> <GB100RSGB> -10`, with both callsigns as codes, but WSJT-X would not answer it.
- When a station with a nonstandard callsign calls me, my call in its message is a code of 12 bits. If the page has received another callsign with the same code, the message is shown as one to that station (WSJT-X does the same). In a QSO this can't happen, because the decoder is told which station the QSO is with.
- Untested with real hardware: sound card input and output, RTL-SDR, CAT and PTT. Exception: (tr)uSDX CAT and keying, tested into a dummy load. Nothing has been transmitted on air.
- Firefox sound card input is untested. If no audio arrives, check first whether Firefox runs the input AudioWorkletNode, which has no outputs and isn't connected to the destination (one fix: give it an output and connect it). Firefox and Safari have no WebUSB or Web Serial, so no RTL-SDR or radio control there.
- The SNR scale matches synthetic signals; comparing with current WSJT-X on the same recording is still to do.
- The log is kept in one browser only; there is no upload to LoTW, QRZ or Club Log (download the ADIF file and upload it). ADIF import adds FT8 QSOs only and skips other modes; ADIF fields the page doesn't use are dropped.
- (tr)uSDX USB audio was tried with a real radio with the page's radio code running in Node: receive audio arrives, and seven times the radio went into transmit, accepted the audio and returned to receive. An RTL-SDR received one CQ at a harmonic, and it decoded correctly. Output power and the signal on 40 m were not measured, and the page has since received and transmitted with the radio in Chrome (two CQs, both decoded). Halt TX stopped a transmission in Chrome. Check first: that the radio is back in receive after every transmission (the W5PL driver's author saw it stay keyed when the audio was too fast), that a second receiver hears clean audio (try Output level at 30 % first), and the DT of received signals (the radio's own delay isn't known). Also check that the radio stops transmitting when the page or the browser is closed during a transmission. The sources disagree on three points (with a real radio, the third is settled, and the first two caused no errors as written here), so if something fails, try the other way:
  - `US` after `TX0;`: sent here, as in the spec and the W5PL driver; jasiek's bridge leaves it out.
  - After a transmission: `RX;` then `UA2;` here, as in the W5PL driver; jasiek's bridge always turns streaming off and on again (here only if no audio comes back).
  - Receive sample rate: 7,812.5 Hz here, as both drivers measured; the spec says 7,825 Hz. Settled: a real radio sent 7,814 samples/s over 60 s, so 7,812.5 Hz stays.
- HackRF, receiving and transmitting: driver in `docs/qso/radio/hackrf.js` (own code, following libhackrf; no browser library with transmit and a suitable licence was found). The RF amplifier is always off. Transmitting needs firmware 2022.09.1 or later, and a tick for "Dummy load or 20 m filter connected" that is cleared by a band change or Stop receiving. If a radio is connected by radio control, that radio transmits instead. Receiving is tested with a real HackRF in Chrome on Linux, into a dummy load, so without signals (see `plans/qmx-bench-test.md`). Transmitting from the page is tested only with a simulated HackRF (`?fake-hackrf`).
- The WebUSB CH340 driver for Android is not started.
- QMX: CAT command `TA` can set the transmitted tone directly in Digi mode. Sending FT8 that way would need no audio connection at all, which suits phones; worth trying.

First real tests, in order (bench safety: transmit into a dummy load, never directly into an SDR input):
1. RTL-SDR on 20 m or 40 m with a wire antenna: decodes should appear within two slots.
2. QMX as the receive sound card: same, and compare decodes with WSJT-X.
3. QMX transmit into a dummy load, with the second QMX (or the RTL-SDR, heavily attenuated) receiving: the page should decode its own signal at DT near 0.
4. (tr)uSDX over USB: receive, then transmit into a dummy load at low power. Follow [trusdx-bench-test.md](trusdx-bench-test.md).
5. A real QSO.

Goal: a second page, `docs/qso/index.html` (served at `/qso/`), that can hold a complete FT8 QSO in the browser.
Stage 1 uses audio only: a sound card or an SDR for receive, a sound card for transmit, manual PTT or VOX.
Stage 2 adds radio control (PTT, then frequency and mode).

The existing FT8 Player page stays as it is. The new page reuses its modules where they fit.

## Decisions so far

| Question | Decision |
|---|---|
| Page location | `docs/qso/index.html`, modules beside it in `docs/qso/`. |
| Platforms | Chromium desktop browsers and Chrome on Android, both required. Firefox and Safari get the page without radio or SDR control (they have no Web Serial or WebUSB). |
| Long-term Android use | An app version makes more sense; see "Android app" below. The page comes first. |
| Hosting | GitHub Pages for now (ft8play.pengowray.com). See "Hosting" below for when that would change. |
| Test hardware | 2 × QRP Labs QMX, (tr)uSDX, HackRF (PortaPack Mayhem H4M), RTL-SDR V3, RTL-SDR V4. See "Test hardware". |

## What already exists

| Need | Existing piece | Notes |
|---|---|---|
| Text to 77 bits and back | `docs/wsjtx/packjt77.js` | Port of WSJT-X 2.7.0 `packjt77.f90`, checked against gfortran. Has the hash tables and `mycall13`/`dxcall13` handling that a receiver needs (`unpack77(c77, nrx=1)`). |
| Message model | `docs/ft8_msg.js`, `docs/ft8_engines.js` | `FT8Message` has no DOM or audio code, so the QSO page can use it directly. |
| 77 bits to 79 tones | ft8_lib wasm (`packedDataToSymbols`), `ft8_checks.js` (CRC, LDPC), `ft8_constants.js` (Gray map) | Same in every implementation. |
| Tones to audio | ft8_lib wasm `synth_gfsk_custom`, used by `docs/ft8_audio.js` | GFSK, BT 2.0. Port WSJT-X `gen_ft8wave.f90` too, so the TX waveform matches WSJT-X sample for sample (ramp shape, dummy first and last symbols). |
| Play at the next slot | `MessageAudio.queueAudio()` | Uses the device clock and `getSeconds()`; needs replacing with a slot clock (below). |
| Clock check | `docs/timekeep.js` (untracked work in progress) | HTTP `Date` headers only give 1 second resolution. |
| Decoder | none in the page | ft8_lib has one in C (`ft8/decode.c`, `demo/decode_ft8.c`). MSHV has a C++ port of the WSJT-X decoder (`src/HvDecoderMs/decoderft8.cpp`, 2,670 lines) with bundled FFTW. |
| SDR over WebUSB | none | References: [webrtlsdr](https://github.com/jtarrio/webrtlsdr) by Jacobo Tarrio, the library behind [Radio Receiver](https://radio.ea1iti.es/) (TypeScript, Apache-2.0; RTL-SDR V3 direct sampling and V4 upconverter, desktop and Android Chrome), [hackrf.js](https://github.com/mildsunrise/hackrf.js) (MIT; HackRF RX and TX over WebUSB), BrowSDR (Rust/wasm DSP in workers, HackRF and RTL-SDR V4). |
| DSP and spectrogram code | Oversample (`~/projects/batchi`) | See "Overlap with Oversample". |
| Rig control | none | Kenwood TS-480 CAT covers all the test transceivers; Hamlib (LGPL) later for other radios. See section 9. |

## Receive sources and transmit sinks

The FT8 code works on 12 kHz real audio with sample-accurate UTC timestamps. Everything that receives or transmits sits behind two small interfaces, so the decoder and sequencer don't care where audio comes from:

- `RxSource`: emits 12 kHz Float32 chunks, each with the UTC time of its first sample. Implementations:
  - sound card (`getUserMedia`): any radio's audio output, or the QMX's USB sound card;
  - RTL-SDR over WebUSB: IQ samples, tuned to the dial frequency, mixed and filtered to the 0 to 3 kHz USB passband, decimated to 12 kHz;
  - HackRF over WebUSB: the same, from 8-bit IQ;
  - (tr)uSDX audio over its serial port (7,812.5 Hz, resampled to 12 kHz).
- `TxSink`: takes the 79 tones (or samples) and a start time. Implementations:
  - sound card (`setSinkId` to pick the radio's USB sound card);
  - HackRF over WebUSB: FT8 generated directly as complex IQ at the RF offset, with no audio stage;
  - (tr)uSDX audio over its serial port (10,473 Hz; the spec's 11,520 Hz can leave the radio keyed).

Accurate timestamps matter: DT (time offset) is measured from them, and the slot clock uses DT to correct the device clock.

## Stage 1: audio only

### 1. Slot clock (`qso/slot_clock.js`)
- One source of truth for "time now", "current slot", "seconds into slot", "even or odd slot". Slot length comes from the mode settings (15 s for FT8), not a constant.
- Clock offset = device clock correction in ms. Sources, in order of preference:
  1. Median DT of recent decodes. Every decoded signal reports its time offset (DT); if the median DT of strong decodes drifts from 0, the device clock is off by that much. This is how JTSync works and needs no network.
  2. HTTP `Date` header round trips (timekeep.js) as a coarse first guess at page load.
  3. Manual offset in settings.
- Show the current offset and its source on the page.

### 2. Sound card input (`qso/sources/audio_in.js`)
- `getUserMedia` with `echoCancellation`, `noiseSuppression` and `autoGainControl` all set to `false`. Without this, browsers filter out FT8 signals.
- Input device picker (`enumerateDevices`), so a USB sound card or the radio's built-in codec can be chosen. On Android, check whether Chrome lists the QMX's USB sound card as its own input or just routes it as the default microphone.
- AudioWorklet passes samples to the page with `postMessage` (no SharedArrayBuffer needed; see "Hosting").
- Resample from the context rate (usually 48 kHz) to 12 kHz, the WSJT-X decoder rate: low-pass FIR, then decimate by 4.
- Input level meter and a waterfall (canvas, scrolling spectrogram, 0 to 3,000 Hz).

### 3. SDR input (`qso/sources/rtlsdr.js`, `hackrf.js`, DSP in `qso/dsp/`)
- WebUSB works in Chromium on desktop and on Android, which makes the RTL-SDR the easiest way to receive real FT8 on a phone.
- RTL-SDR V4: HF through its built-in upconverter (up to about 28.8 MHz). RTL-SDR V3: HF through direct sampling (Q branch). Use or follow webrtlsdr for both (Apache-2.0, compatible with this project with attribution).
- DSP chain: complex mix so the dial frequency sits at 0 Hz, low-pass at about 3 kHz, decimate to 12 kHz, take the real part (upper sideband). Run it in a worker; write it in JS first, and move it to wasm only if it's too slow on a phone.
- The waterfall uses the same 12 kHz audio as for the sound card, so it looks the same whatever the source.

### 4. Decoder (`qso/decoder_worker.js`, Web Worker)
- At about 13.5 s into each slot, hand the worker the slot's 12 kHz samples (15 s = 180,000 samples).
- First decoder: ft8_lib's, compiled to wasm in the existing fork (add an export that takes float samples and returns candidates with SNR, DT, frequency and the 77 bits). It is small and already builds with emscripten.
- Unpack in the main thread with a PackJT77 instance that lives for the whole session, `nrx=1`, with `mycall13` and `dxcall13` set, so hashed calls resolve the same way WSJT-X resolves them.
- Later: a more sensitive decoder. Options, best first:
  1. MSHV `decoderft8.cpp` compiled with emscripten (C++, same algorithm as WSJT-X including a-priori decoding and signal subtraction). Needs its FFTW build and some Qt types replaced, as was done for pack/unpack.
  2. WSJT-X's own Fortran decoder via flang-wasm (r-wasm toolchain). Exact, but heavy, and needs FFTW in wasm.
- Test with recorded WAVs: `../rr73-bug/wsjt-x wavs/` has WSJT-X recordings; also loop the page's own TX audio straight into the decoder, and record off-air slots from the RTL-SDR as test files.

### 5. Band activity and QSO panel (UI)
- Left: decodes for the current and previous slots, one row per decode: UTC, SNR dB, DT s, frequency Hz, message text. Highlight lines that contain my call, CQs, and the station in QSO.
- Right: the steps of the QSO, and the standard messages (WSJT-X Tx1 to Tx5), generated from my call, my grid, DX call, DX grid and reports.
- Settings: my call, my grid, TX frequency (Hz offset), RX frequency, TX on even or odd slots, receive source, transmit sink, TX level.
- Double-click (or tap) a decode to answer it: sets DX call, picks the TX slot opposite to theirs, and selects the right next message.
- Phone layout: band activity and the QSO panel as two views, switched with tabs, rather than squeezed side by side.

### 6. Sequencer (`qso/sequencer.js`)
- State machine with the WSJT-X auto-sequence rules: CQ, grid reply, report, R+report, RRR or RR73, 73.
- Inputs: decodes addressed to my call from the DX call; outputs: the next message to send.
- Stops transmitting after a set number of unanswered repeats (WSJT-X default: watchdog after N minutes). "Halt TX" always available and keyboard-accessible.
- Pure module with no DOM, so it can be unit tested with scripted decodes.

### 7. Transmit (`qso/tx.js`, `qso/sinks/`)
- Build the message with PackJT77 (`pack77`, then `unpack77(nrx=0)` to show the text actually sent, as `genft8` does).
- Generate audio at 48 kHz (or the sink's rate) using the port of `gen_ft8wave.f90`.
- Start 0.5 s after the slot boundary (FT8 signals start at DT = 0, which is 0.5 s into the slot), scheduled with `AudioContext` time rather than `setTimeout`.
- PTT in stage 1: VOX on the radio, or the operator keys manually. Show a clear "Transmitting" state.
- Require a callsign and an explicit "Enable TX" each session; transmitting needs an amateur licence.

### 8. Logging
- ~~Log completed QSOs to ADIF (download), stored in IndexedDB until exported.~~ Done, stored in localStorage instead.
- Later, with a server: sync logs and recordings between devices, upload to QRZ, LoTW, Club Log, and send PSK Reporter spots (see "Hosting").

## Stage 2: radio control

### Web Serial availability
- Chromium desktop: yes.
- Chrome on Android: Web Serial arrived in Chrome 148 (2026). Wired serial ports only show up on phones whose Android version exposes them, and devices using vendor USB-serial chips (CH340, FTDI, CP210x) have been reported as still needing WebUSB there. Standard USB CDC-ACM devices are the most likely to work.
- Fallback on Android: WebUSB, with Google's web-serial-polyfill for CDC-ACM and small drivers for CH340/CP210x/FTDI if needed. The Android app (below) avoids the problem with a native USB serial library.
- Firefox and Safari: no Web Serial or WebUSB. Option B in section 10 (rigctld) is the only route there.

### 9. PTT
- CAT PTT (`TX;` / `RX;`) for both test transceivers.
- RTS or DTR line via `port.setSignals({ requestToSend: true })`, for interfaces like Digirig and SignaLink-style boxes.

### 10. CAT (`qso/radio/*.js`)
Same interface whichever option is used: `connect`, `setPtt(on)`, `getFrequency`, `setFrequency(hz)`, `setMode('DATA-USB')`.

**First: a hand-written Kenwood TS-480 module.** Both test transceivers use a subset of Kenwood TS-480 CAT (`FA00014074000;`, `TX;`, `RX;`, `MD...;`), so one small module covers all of them:
- QMX: one USB cable gives a 24-bit 48 kHz USB sound card and up to three virtual COM ports. CAT commands end in `;` with no CR or LF; sending a CR switches that port to terminal mode, so never send one. QRP Labs adds its own commands on top of the TS-480 set (see the QMX CAT manual).
- (tr)uSDX: TS-480 CAT emulation, plus receive and transmit audio streamed over the same serial port (the `UA` commands; about 7,825 Hz receive and 11,520 Hz transmit, according to the [truSDX-Linux](https://github.com/miltonics/truSDX-Linux) driver). This makes the whole radio work over one serial connection, with no sound card.

**Later: Hamlib, for other people's radios.**
- Option A, Hamlib compiled to wasm. [Hamlib](https://hamlib.github.io/) is the rig control library used by WSJT-X, JTDX, fldigi and most other ham software. It supports 300+ radios and handles each radio's quirks. The library is LGPL-2.1, compatible with this project's GPLv3 parts; linking it statically into wasm is fine as long as the source and build scripts are published. Hamlib's serial I/O is synchronous (file descriptors, termios, `select()` timeouts) and Web Serial is promise-based, so the bridge is a small Hamlib port backend whose read and write call JavaScript, made synchronous with Emscripten Asyncify or JSPI. Run it in a worker. I don't know of a maintained wasm build, so start with a spike: `rig_open`, `rig_set_freq`, `rig_get_freq`, `rig_set_ptt` for one radio.
- Option B, Hamlib's `rigctld` on the user's computer, through a WebSocket bridge (for example websockify), since browsers can't open TCP sockets. Works in any browser, but needs installed software.
- Hand-written Yaesu (`FA014074000;`, `TX1;`, `TX0;`) and Icom CI-V (`FE FE <addr> E0 <cmd> ... FD`; PTT is `1C 00`) modules only if Hamlib doesn't work out.

For all options:
- Band and frequency picker with the standard FT8 dial frequencies.
- Poll frequency every second while idle; don't poll during TX on radios that drop CAT during TX.

## Test hardware

| Device | Receive | Transmit | Connection | Use in testing |
|---|---|---|---|---|
| RTL-SDR V4 | HF via upconverter, up to about 28.8 MHz | no | WebUSB | First off-air decodes: needs only a receive antenna (a wire), no licence or TX antenna. Desktop and Android. |
| RTL-SDR V3 | HF via direct sampling | no | WebUSB | Same, and to compare with the V4. |
| QMX (×2) | yes | yes, about 5 W | USB: sound card + CAT serial | Two QMXs into dummy loads give a full bench QSO without an antenna; then on-air. |
| (tr)uSDX | yes | yes | USB serial: CAT + audio | The serial-audio source and sink. |
| HackRF (PortaPack Mayhem H4M, in HackRF mode) | yes | yes, low power at HF | WebUSB | IQ source and sink; bench TX into the RTL-SDR. Its output needs a low-pass filter before going near an antenna (harmonics). |

Bench safety: never connect a transmitter directly to an RTL-SDR or HackRF input. Use a dummy load and heavy attenuation (40 to 60 dB for 5 W); a direct 5 W connection destroys the receiver.

Before testing (user): update the QMX and (tr)uSDX firmware, set up an antenna for TX, and check that the H4M's HackRF mode works over WebUSB.

## Hosting

- Now: GitHub Pages. Design the page so it doesn't need SharedArrayBuffer: audio moves from the worklet and workers with `postMessage` (15 s of 12 kHz Float32 is 720 KB per slot, which is cheap).
- If SharedArrayBuffer or wasm threads become necessary (for example a heavier multi-threaded decoder): [coi-serviceworker](https://github.com/gzuidhof/coi-serviceworker) works on GitHub Pages. Caveats: the page reloads once on the first visit, and every cross-origin resource must allow embedding, or the page uses COEP `credentialless` (supported by coi-serviceworker in Chromium). The QSO page should load no third-party resources anyway.
- Cloudflare Pages sets COOP/COEP headers with a `_headers` file, on the free plan, if the service worker becomes a problem.
- Later server, for accounts, saved logs and recordings, and bridges to logging sites:
  - Cloudflare Workers + D1 (SQL) + R2 (files): little to maintain, free tier, fits accounts, logs, recordings and HTTP-based uploads (QRZ, LoTW, Club Log).
  - A small VPS (Oracle Cloud free tier, DigitalOcean) for anything that needs long-running processes or UDP, such as PSK Reporter spots (sent over UDP) or WebSocket bridges.
  - These can be combined: static page and API on Cloudflare, a VPS only for the UDP relay.

## Android app (long term)

- A Tauri 2 Android app around the same page, as Oversample does. Native code fixes the browser's Android gaps: USB serial for every chip (usb-serial-for-android), direct USB audio, running with the screen off, and no permission prompts each session.
- Oversample already has the pieces to copy: the Tauri 2 Android project, `UsbAudioPlugin.kt` and the Rust USB audio streaming in `src-tauri/src/usb_audio.rs`, and cpal audio.
- The page should keep its radio and audio access behind the `RxSource`/`TxSink`/CAT interfaces, so the app can swap in native implementations.

## Overlap with Oversample (`~/projects/batchi`)

- Useful:
  - `oversample-core` (Rust, MIT OR Apache-2.0): STFT with realfft, filters, heterodyne mixing, AGC, PSD, spectrogram tile store and colour maps. Candidates for the waterfall and the SDR DSP chain, built with wasm-bindgen into a small module and shipped prebuilt, like the ft8_lib and MSHV modules.
  - The Tauri Android shell and USB audio plugin, for the app version.
  - The recording and crash-recovery code, for saving off-air recordings.
- Not useful: the Leptos UI (this project is plain JS) and the bat-specific analysis.
- Option for later: move the shared DSP into a small crate that both projects use.

## Later: JS8Call

- JS8 uses FT8's modulation and coding (8-tone GFSK, 79 symbols, LDPC (174,91)) with different sync arrays, its own message framing, and four speeds: Slow (30 s slots, 25 Hz wide), Normal (15 s, 50 Hz), Fast (10 s, 80 Hz) and Turbo (6 s, 160 Hz). Check the JS8Call source for the sync arrays and framing.
- What this means now: keep mode parameters as data (slot length, symbol period, tone spacing, sync pattern) in the slot clock, decoder interface, TX generator and waterfall, rather than FT8 constants. Keep the FT8 QSO sequencer separate from the modem, since JS8 is message-based (heartbeats, directed messages, relays).
- JS8Call is GPLv3, derived from WSJT-X; JS8Call-improved is the active fork.

## Suggested module layout

```
docs/qso/index.html
docs/qso/slot_clock.js
docs/qso/modes.js                 (FT8 parameters now; JS8 later)
docs/qso/sources/audio_in.js      (+ audio_in_worklet.js)
docs/qso/sources/rtlsdr.js
docs/qso/sources/hackrf.js
docs/qso/dsp/                     (IQ mixing, filters, decimation, resampling)
docs/qso/decoder_worker.js        (+ ft8 decoder wasm)
docs/qso/sequencer.js
docs/qso/tx.js                    (+ gen_ft8wave port)
docs/qso/sinks/audio_out.js, hackrf_tx.js
docs/qso/log_adif.js
docs/qso/radio/serial.js          (Web Serial / WebUSB fallback, RTS/DTR PTT)
docs/qso/radio/kenwood.js         (QMX, (tr)uSDX)
docs/qso/radio/trusdx_stream.js   (serial audio, both ways)
docs/qso/radio/hamlib/            (later)
docs/qso/radio/rigctld.js         (later)
```

## Order of work

1. ~~Slot clock, sound card input and waterfall.~~ Done; check levels with a QMX.
2. ~~ft8_lib decoder in a worker; decode recorded WAVs.~~ Done.
3. ~~RTL-SDR source.~~ Done with a simulated stick; untested with a real one. Next: decode real FT8 off-air with a wire antenna, on desktop and on an Android phone.
4. ~~TX: port `gen_ft8wave`, sound card sink, Kenwood CAT PTT.~~ Done; untested with a radio. Next: bench QSO between the two QMXs into dummy loads.
5. ~~Sequencer with unit tests.~~ Done (simulated QSOs complete). Next: full bench QSO, then on-air once the antenna is up.
6. ~~(tr)uSDX: Kenwood CAT plus serial audio.~~ Done with a simulated radio. Next: receive from a real one, then transmit into a dummy load.
7. HackRF source and sink (bench only).
8. Better decoder (MSHV port).
9. Hamlib wasm spike, and the rigctld bridge, for other radios.
10. Android app (Tauri) once the page works.

## Open questions

- Does Chrome on your Android phone list the QMX's sound card as an input, and its serial ports in Web Serial? (Needs Chrome 148 or later, and depends on the phone's Android version.) To check.
- (tr)uSDX USB-serial chip: CH340 (or CH341). On desktop Chromium, Web Serial works through the OS driver. On Android it will probably need a WebUSB CH340 driver in the page (the CH34x protocol is small: a few vendor control requests for baud rate and line control, then bulk transfers), or the Android app.
- H4M in HackRF mode over WebUSB: probably works, since its firmware can be updated from a Chrome web page. Not yet tested on Android.
