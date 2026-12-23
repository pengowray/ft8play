# QMX bench test

Tests of the [QSO page](https://ft8play.pengowray.com/qso/) with a QRP Labs QMX over USB. The [(tr)uSDX bench test](trusdx-bench-test.md) has the safety rules and the failure tests, which apply here too.

## Results so far

### Receive and commands

2026-12-23, first QMX, firmware 1_00_027, on Linux, without transmitting. Scripts read the serial port and the sound card directly. The QSO page itself has not been tried with a QMX.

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

### Still to test

- The page in Chrome with a QMX: choose QMX under Receive from, press Start receiving, call CQ, Halt TX, Escape, close the tab, unplug the cable.
- Whether the QMX's 120 s CAT timeout works, and whether reading the frequency every 2 s holds it off.
- Receiving with an antenna.
- The second QMX, and a QSO between the two.

## Firmware

The newest stable version was 1_04_010 (2026-09-14) on that day. The [release list](https://qrp-labs.com/qmx.html) says that 1_04_002 does a factory reset when it is installed. It does not say whether going straight from 1_00_027 to 1_04_010 does one too. Before updating, copy the `EEPROM` file from the QMX's update drive, and write down the band version and the settings.

`TA` (sets the transmitted tone over CAT, without audio) needs 1_02_004 or later.
