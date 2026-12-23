# QMX bench test

Tests of the [QSO page](https://ft8play.pengowray.com/qso/) with a QRP Labs QMX over USB. The [(tr)uSDX bench test](trusdx-bench-test.md) has the safety rules and the failure tests, which apply here too.

## Results so far

### Receive and commands

2026-12-23, first QMX, firmware 1_00_027, on Linux, without transmitting. Scripts read the serial port and the sound card directly.

- The QMX appears as one serial port and a sound card with 48 kHz, 24-bit stereo input and output.
- It answers `ID;` with `ID020;` and `VN;` with `VN1_00_027QMX;`. It answers `OM;` with `?;`, so the page did not recognise it as a QMX and would have set upper sideband instead of Digi mode. The page now also checks `VN;`.
- Its mode is Digi (`MD6;`). VOX is off (`Q30;`), so the page must switch it to transmit with CAT commands.
- The CAT timeout is on, at 120 s (`QB1;`, `QC120;`): if the QMX gets no CAT command for 120 s while transmitting, it returns to receive by itself.
- Receive audio is the same on both channels. The noise level is about -89 dBFS without an antenna, with a filter from about 50 to 3,200 Hz or a little higher.

### Transmitting

2026-12-23, first QMX, firmware 1_00_027, 9.2 V supply, dummy load, dial 7.074 MHz, audio at 1,500 Hz. A Python script on the computer with the QMX sent `TX;` and `RX;` and played audio from the page's FT8 code. An RTL-SDR received the 9th harmonic, near 63.68 MHz.

| Test | Result |
|---|---|
| Stop after 1 s | The QMX confirmed receive (`TQ0;`) straight after `RX;` |
| Stop after 5 s | Same. The RTL-SDR received the signal during the transmission and not afterwards |
| "CQ VK3PGO QF22", full message | Received from 0.64 s to 13.26 s into the slot. The page's decoder read it with no errors |

- The received frequency was 7,075,550 Hz, 50 Hz above the intended one. The RTL-SDR's own error is not known, so this does not say how accurate the QMX is.
- Audio must be at full level: the QMX transmits nothing below 80% of full level in Digi mode (`Q426214;` is 80% of 32,768). The page's default of 50% would have keyed the radio without a signal. The page now uses 100% with a QMX.
- The computer's own volume for the QMX counts too. It was 40% (-24 dB) on this computer, which would have stopped the page from transmitting a signal. The script was not affected, because it bypassed that volume. The page can't read the volume, so its help text says to set it to 100%.
- Not measured: output power, signal quality on 40 m.

### The page in Chrome

2026-12-23, first QMX, Chrome 159 on Linux, same radio setup, TX frequency 1,560 Hz. The QMX was chosen under Receive from. A script in the page pressed Call CQ, Enable transmit and Halt TX, and turned transmit off after each test.

| Test | Result |
|---|---|
| Start receiving | The page recognised the QMX, received its audio and chose its sound card for transmitting. The page tuned it from 3.572 to 7.074 MHz |
| One full CQ, "CQ VK3PGO QF22" | On the air from 0.66 to 13.27 s into the slot with no gaps. The page's decoder read the RTL-SDR's recording with no errors. The QMX confirmed receive 0.1 s after the page's stop command |
| Halt TX, 4 s into the audio | Signal stopped after 3.97 s and did not come back. The QMX confirmed receive 0.1 s after Halt TX |
| Second full CQ | On the air for its full length, then receive again. It was meant to test Escape, but the key press came after the end |
| Close the tab, 3 s into the audio | Chrome asked whether to leave the page, and the transmission had already stopped: signal on the air for 2.97 s, receive confirmed 0.1 s after the page's stop command. The tab stayed open |
| Escape, 3 s into the audio | Signal on the air for 2.98 s, receive confirmed 0.1 s after the key press |
| Unplug the USB cable, 6 s into the audio | The page turned transmit off 0.1 s before Linux's USB device list changed, and the signal stopped within about 0.2 s. The page had stopped its audio before Chrome moved to the computer's speakers. The QMX got no command to return to receive |

- Received at 7,075,610 Hz, again 50 Hz above the intended frequency.
- Chrome's microphone prompt lets the user choose an input, and it did not start on the QMX. The page only uses that prompt to get permission, then opens the input named QMX itself, so another choice should also work. Not tested: the user chose the QMX.
- After an update, Chrome ran the new page with an old copy of one script (GitHub Pages lets browsers keep files for 10 minutes). Reload with Ctrl+Shift+R before testing a new version.

### Second QMX

2026-12-23, second QMX (20 m to 10 m), firmware 1_00_026, 9.2 V supply, dummy load, same computer and browser. The page was the version before the changes below, and a script sent the setting commands.

| Setting | First QMX | Second QMX as found | The page now sets |
|---|---|---|---|
| Split | off | on | off |
| VOX (`Q3`) | off | on | off |
| CAT timeout (`QB`, `QC`) | on, 120 s | off, 120 s | on, 20 s |
| IQ mode (`Q9`) | not read | on | off |

- With IQ mode on, the page received raw I and Q samples 24 kHz wide, which it can't decode. After `Q90;` the audio was the same on both channels, with a filter of about 3.2 kHz.
- On Disconnect, the page sets the last three settings back to what they were.

| Test | Result |
|---|---|
| Full CQ on 14.074 MHz (VOX, timeout and IQ mode on) | **Failed.** The page and its commands ran normally, but the RTL-SDR, on the 3rd harmonic, received a steady tone at 1,740 Hz until 3.4 s into the slot, then about 1,580 Hz for 0.1 s, then nothing |
| Full CQ on 28.074 MHz (VOX and timeout on, IQ mode off) | **Failed** in the same way: 2,102 Hz until 3.45 s, 1,577 Hz until 3.57 s, then nothing |

The third CQ, on 28.074 MHz with VOX and IQ mode off and the timeout on, **failed** too: no signal within 100 kHz of the right frequency.

- The QMX did go into transmit for the whole message each time. The display showed its transmit indicator, and the RTL-SDR received switching noise that drifts by about 40 kHz a second, from 0.7 to 13.2 s. The first QMX makes the same noise during a good transmission.
- So VOX with the CAT timeout is not the cause, and the timeout did not end the transmissions.
- The page's audio is not the cause: a 1,560 Hz tone from the page reached the QMX's sound card with nothing else in it, and the volume is 100%.
- The display showed no "S" (SWR protection) and no "E" was reported. The supply was 9.2 V, as for the first QMX.
- After `FR0;FT0;` the QMX answered `SP0;` and gave 28.074 MHz for VFO B, but its display still showed split with VFO B on 21.0946 MHz.
- Switching the radio off and on restored split, VOX, IQ mode and the timeout to its own settings, so it had not saved the page's changes.
- Its Diagnostics screen (Hardware tests in its terminal), read while receiving, showed no fault: supply 9.1 V, 3.34 V and 4.99 V supplies OK, transmitter enabled on 20 m.
- The fourth CQ, on 28.074 MHz after the restart, with split, VOX, IQ mode and the timeout off, **failed** too. The QMX answered `TQ1;` (transmitting) at 1.5, 3, 6 and 10 s, but the RTL-SDR received no FT8 signal between 27.4 and 29.4 MHz.
- A plain carrier on 28.074 MHz from the Diagnostics screen, without audio from the page: the QMX measured 2.4 W, SWR 1.27 and 7.7 V at the power amplifier. It stopped by itself within 0.8 s.
- **The RTL-SDR did not receive that carrier either**, only the switching noise, which lasted about 0.5 s. So its recordings do not show whether the third and fourth CQs were transmitted.
- The dummy load felt slightly loose. A loose connector can radiate much more than a tight one, which could be why only the first two CQs were received strongly. It does not explain why both signals started on the wrong frequency and stopped 3.5 s into the slot.
- After the dummy load was connected another way, the Diagnostics carrier measured 2.4 to 2.5 W and SWR 1.23 to 1.26, for about 0.5 s. The RTL-SDR again received only the switching noise.
- A fifth CQ, on 28.074 MHz with the same settings as the fourth, ran normally: the QMX answered `TQ1;` at 1.5, 3, 6 and 10 s, and the switching noise lasted for the whole message. The RTL-SDR did not receive the message, also when its recording was searched for this exact message. **Not known** whether it was transmitted correctly, because the RTL-SDR can't hear even a known 2.5 W carrier from this setup. Its gain can't be set through the Linux driver.

#### With a HackRF as the receiver

A HackRF One with a short wire near the dummy load, connected to the same computer, receives this setup at 14 MHz without harmonics.

| Test | Result |
|---|---|
| Diagnostics carrier on 14.074 MHz | The QMX measured 2.3 to 2.4 W and SWR 1.11. Received on 14,074,000 Hz, 34 dB above the noise in 20 Hz, for about 0.5 s |
| **Full CQ on 14.074 MHz** from the page, with split, VOX, IQ mode and the CAT timeout off | **Passed.** Received from about 0.6 to 13.2 s, at a steady level, about 7 Hz above the intended frequency. The page's decoder read "CQ VK3PGO QF22" with no errors. The QMX confirmed receive 0.1 s after the stop command |

- So the second QMX, its sound card and the page work together. The third to fifth CQs may have been fine too: the RTL-SDR could not hear them.
- Still not explained: the first two CQs started on the wrong frequency and stopped 3.5 s into the slot. They were sent with VOX and the 20 s CAT timeout both on, soon after split was turned off by command, and possibly with the loose dummy load.

Then with the next version of the page (not published yet), after switching the QMX off and on:

| Test | Result |
|---|---|
| Connect with VOX on, IQ mode on, CAT timeout off | The page turned VOX and IQ mode off, and set the timeout to 20 s |
| **Full CQ on 14.074 MHz with those settings**, after Enable transmit turned split off | **Passed.** Received from about 0.6 to 13.2 s, and decoded with no errors. The strength rose by 4 dB at 3.2 s, reason unknown |
| Disconnect | The QMX's own VOX, IQ mode and timeout settings were restored |
| Default audio input chosen in Chrome's microphone prompt | The page received from the QMX's sound card |

- So VOX off with the 20 s timeout is not the cause of the first two failed CQs.
- In split, with firmware 1_00_026, `IF;` gives VFO B's frequency although the QMX receives on VFO A. The page now reads VFO A's frequency with `FA;` when the radio is in split. Tested on the second QMX: with VFO A on 14.074 MHz and VFO B on 14.090 MHz in split, the page showed 14.074 MHz, and leaving split kept it.
- On this firmware `FT1;` selects VFO B, as the manual says, and `SP1;` turns split on.
- The QMX's USB connection failed several times during the session (error -71 in the kernel log), and so did the HackRF's.

#### HackRF transmitting, second QMX receiving

An FT8 signal of "CQ VK3PGO QF22", made on the computer, was sent with `hackrf_transfer` (tuned to 14.2 MHz, 2 Msps, amplifier off) into the dummy load. The QMX, with a wire on its antenna socket, received on 14.074 MHz with the page.

| Transmit gain | QMX's wire | Result |
|---|---|---|
| 0 | Near the dummy load | Not received |
| 30 | Near the dummy load | Not received, also in a search of the recorded audio for this message |
| 40 | Wrapped around the dummy load | **Decoded by the page**: SNR +12 dB, DT 0.0 s, 1494 Hz (sent at 1500 Hz) |

- This is the first FT8 message that the page decoded from the second QMX's receiver.
- The HackRF has no filter for harmonics, so it needs one before it is used with an antenna.

### Still to test

- After unplugging during a transmission: whether the QMX stays in transmit, and for how long. Its 120 s CAT timeout should end it.
- Starting to receive with another input chosen in Chrome's microphone prompt.
- Whether the QMX's 120 s CAT timeout works, and whether reading the frequency every 2 s holds it off.
- Receiving with an antenna.
- The second QMX on 10 m, received with the HackRF.
- A QSO between the two QMXs.

## Firmware

The newest stable version was 1_04_010 (2026-09-14) on that day. The [release list](https://qrp-labs.com/qmx.html) says that 1_04_002 does a factory reset when it is installed. It does not say whether going straight from 1_00_027 to 1_04_010 does one too. Before updating, copy the `EEPROM` file from the QMX's update drive, and write down the band version and the settings.

`TA` (sets the transmitted tone over CAT, without audio) needs 1_02_004 or later.

## HackRF on the page: receiving (2026-12-23)

HackRF One with a PortaPack (firmware n_260903, USB API 1.13), dummy load on its antenna socket, page open in Chrome on the laptop. Nothing was transmitted.

| Check | Result |
|---|---|
| Audio sample rate over 25 s | 12,000.5 samples/s, no gaps |
| CPU for converting 2.4 Msps to audio | 8% of one core |
| Retuning 20 m, 40 m, 10 m, 20 m | No errors; tuned 8 kHz above the dial each time |
| Stop and start again, 4 times | Receiving again after 21 ms each time; the browser doesn't ask for the device again |
| Cancelling USB transfers by releasing the interface | Works in Chrome on Linux |

Noise in the audio and peak input level by receive gain:

| Gain (dB) | Noise in the audio (dB) | Input level (dBFS) |
|---|---|---|
| 0 | -79.6 | -30 |
| 20 | -81.5 | -30 |
| 40 | -80.0 | -28 |
| 60 | -66.6 | -21 |
| 80 | -46.8 | -5 |
| 100 | -31.1 | 0 (overloaded) |

Up to 40 dB the noise doesn't change, so it comes from the HackRF's sampling and would hide weak signals. The page's default gain is now 60 dB.

Not tested yet: decoding a real signal with the HackRF as the page's receiver, and transmitting from the page with the HackRF.

The transmit test was skipped, because the QMX that should receive it wasn't connected. To do it later: dummy load on the HackRF, the QMX's wire wrapped around it, the QMX receiving in a second tab, one CQ from the page at 40 dB TX gain.

The HackRF's USB connection was interrupted twice at 21:48 local time. The page showed the error, and receiving started again without choosing the device.
