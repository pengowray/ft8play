# (tr)uSDX bench test

First test of the [QSO page](https://ft8play.pengowray.com/qso/) with a real (tr)uSDX over USB. Everything so far was tested with a simulated radio only. Do the parts in order, and stop at the first step that fails.

## What you need

- (tr)uSDX with firmware 2.00u or later, and a USB cable that carries data.
- Chrome or Edge on a computer. Close WSJT-X and any (tr)uSDX driver, because only one program can use the serial port.
- An antenna for part 1.
- A dummy load rated for at least the radio's full power, for parts 2 and 3.
- A second receiver for part 2, such as an RTL-SDR with the page open in a separate window, on the same dial frequency. Keep both windows visible, because browsers slow down hidden pages. Give the receiver a short wire near the dummy load, and never connect it to the (tr)uSDX's antenna socket.

**If the radio stays in transmit at any time, turn it off at its power switch.** Keep a hand near the switch in parts 2 and 3. If the radio stays on with USB power, unplug the USB cable as well.

Write down: date, firmware version, computer and browser, band, and power supply voltage.

## Results so far

2026-12-23, on Linux with a 10 W, 30 dB attenuator on the antenna socket. The firmware version is not written down yet. The QSO page has received and transmitted with the radio in Chrome.

### Receive

A Python script tested the serial port directly.

- The radio answers CAT commands at 115,200 baud, and `FA` changes its frequency on 80, 40, 20, 15 and 10 m.
- `UA2;` starts the receive audio. Over 60 s it arrived at 7,814 samples/s without a gap longer than 5 ms. That matches the 7,812.5 Hz that the page uses, not the 7,825 Hz in the spec.
- The radio still answers `FA;` while it sends audio.
- The audio was almost silent: every sample was 127 or 128 on all five bands. Check whether the radio's volume setting changes this, and check again with an antenna.

### Transmit

The page's own radio and transmit code (`RadioControl`, `TrusdxStream`, `Transmitter`) ran in Node on the computer with the radio. It sent the message "DUMMY LOAD" (and later "CQ VK3PGO") on 7,076 kHz at 1,500 Hz, with Output level at 30%.

| Transmission | Receive audio returned after transmit ended |
|---|---|
| Halted after 1 s | 0.47 s |
| Halted after 5 s | 0.46 s |
| Full message, 13.2 s | 0.22 s |
| "CQ VK3PGO", 13.2 s, sent four times | 0.22 s each time |

- The radio accepted the audio: it sent no `E;` replies. It stopped sending receive audio during each transmission.
- After each transmission, the radio's `IF;` reply said it was receiving, and streaming did not need another restart.
- Receive audio returned right after `RX;`, about 80 ms before the page sent `UA2;`. This firmware restarts streaming without `UA2;`.
- After a halt, the radio transmits for about 0.45 s more: the page lets the audio already sent finish (up to 0.25 s), then waits 0.2 s before `RX;`.
- Receive samples dipped to 83 after each transmission, from the usual 127 or 128. This is probably a click as the radio switches to receive.
- Ten more CQs, sent one after another with 17 s between them: every one ended on time (12.5 to 12.7 s of signal, measured by the RTL-SDR), and receive audio returned within 0.22 s each time.
- Program crash: the radio code was killed 3 s into a transmission, without a command to the radio. The signal stopped within about 0.5 s and did not return in the 9 s before the port was opened again. Whether the radio's display still showed transmit in that time is not known. Opening the port restarts the radio, which also ends a transmission.
- Not measured: output power, and the exact frequency and quality of the transmitted signal on 40 m.

### Signal heard by an RTL-SDR

The RTL-SDR was about 2 m from the radio, with a short wire as its antenna. It cannot tune to 40 m with the Linux kernel driver, so it received harmonics of the signal.

- During a CQ, signals rose by 15 to 26 dB at the 8th, 9th, 10th, 11th, 12th and 16th harmonics. The radio transmits.
- All 79 tones of a CQ recorded at the 11th harmonic (77.85 MHz) matched "CQ VK3PGO", and the page's decoder read the message from them.
- The message started 0.52 s after the start of the slot (expected: 0.50 s). The measurement is accurate to about 0.1 s.
- At the 11th harmonic there are several copies of the signal about 890 Hz apart. A harmonic exaggerates this kind of distortion, so the copies should be much weaker on 40 m. Check with a receiver on 40 m (part 2, step 5).
- Without the wire, the RTL-SDR heard neither the radio nor FM broadcast stations.

### Page in Chrome

- Receive works.
- A first try at transmitting was with **Test signals** chosen as the input, so the radio was not keyed. The simulated station's answer was mistaken for a real one. The page now marks such messages **Simulated**.
- With **(tr)uSDX** chosen, the page called CQ twice in a row. The RTL-SDR received both at the 11th harmonic, and both decoded as "CQ VK3PGO QF22". The second started 0.51 s after the start of the slot. The first was already in progress when the recording started, so its time was not measured.
- **Halt TX** pressed during a later CQ: the signal ended 2.9 s after it started, and the radio did not transmit again in the next 7 s.
- Not tested in the browser: Escape during a transmission, and part 3 (closing the tab or the browser, unplugging the cable).

## Part 1: receive (antenna connected)

Leave **Enable transmit** off.

1. [ ] Choose **(tr)uSDX**, press **Start receiving**, and choose the serial port. The radio restarts and does not transmit. After about 4 s the status is "Receiving".
2. [ ] The Dial frequency list shows the radio's frequency. Choose another band: the radio changes to it. Change the frequency on the radio: the list follows.
3. [ ] The waterfall shows signals on a busy band (20 m by day, 40 m at night), and messages appear within two slots (30 s).
4. [ ] Write down the usual DT of the decoded messages: ______ s. Check that the computer's clock is right first. If most are more than 0.5 s from 0, the radio or the USB link has a delay that the page should correct for.
5. [ ] Receive for 10 minutes. The audio doesn't stop, and the usual DT stays the same.
6. [ ] If a second receiver is on the same band, compare the Freq of the same messages. The difference should be the same near 500 Hz and near 2,800 Hz. If it is about 4 Hz more at the higher frequency, the receive sample rate is wrong. Freq is only accurate to about 3 Hz, so average at least 10 messages at each end.
7. [ ] Press **Stop receiving**, then **Start receiving**. It starts again without choosing the port.

## Part 2: transmit (dummy load connected)

Disconnect the antenna and connect the dummy load. Set **Output level** to 30%, and enter **My call** and **My grid**.

1. [ ] **Halt first.** Press **Call CQ**, then **Enable transmit**. When the radio starts to transmit, press **Halt TX** within 1 s. The radio returns to receive and does not transmit again.
2. [ ] Do the same, but halt after about 5 s, once with the button and once with the Escape key.
3. [ ] Let one CQ run to the end, about 13 s. The radio returns to receive by itself, and the waterfall continues.
4. [ ] The second receiver decodes the CQ. Write down its DT: ______ s, and frequency: ______ Hz (expected: the TX frequency, within about 10 Hz plus the error of both radios).
5. [ ] On the second receiver's waterfall, the CQ is one clean trace. Copies of the trace beside it mean the audio is distorted: lower Output level.
6. [ ] Raise Output level in steps of 10% and repeat step 5. Write down the highest level with a clean trace: ______ %.
7. [ ] Let the page call CQ 10 times. The radio returns to receive after every one. Feel whether the radio gets hot, and stop if it does.

## Part 3: failures during a transmission (dummy load connected)

Start a CQ for each step, and do the step about 3 s after the radio starts to transmit. Write down how long the radio keeps transmitting.

1. [ ] Close the tab. The browser asks for confirmation, and the radio is back in receive: ______ s
2. [ ] Press Cancel on that question. The page shows that transmit is off.
3. [ ] Close the whole browser: ______ s
4. [ ] Unplug the USB cable. The page shows "USB connection to the radio lost…". Radio: ______ s. The page can't stop a radio it isn't connected to, so be ready to turn it off.

## If a step fails

Copy the error text and the browser console (F12), and write down what the radio's display shows. The other drivers disagree on three details of the protocol, so these are the first things to change. They are listed under "Known limits" in [qso-page.md](qso-page.md), and the code is in `docs/qso/radio/trusdx_stream.js`:

| Problem | Try |
|---|---|
| The radio transmits without audio, or rejects the audio | Leave out `US` after `TX0;` |
| No audio after a transmission | Always turn streaming off and on again (`UA0;`, `UA2;`) after `RX;` |
| Freq differs from a second receiver by an amount that grows with the frequency (about 2 Hz at 1,500 Hz and 5 Hz at 3,000 Hz) | Receive sample rate 7,825 Hz instead of 7,812.5 Hz |
| The radio stays in transmit after a message | Wait longer than 200 ms before `RX;` |

## After the bench test

When all parts pass, connect the antenna and make a real QSO, at the level from part 2 step 6. Transmitting needs an amateur radio licence.
