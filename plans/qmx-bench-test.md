# QMX bench test

Tests of the [QSO page](https://ft8play.pengowray.com/qso/) with a QRP Labs QMX over USB. The [(tr)uSDX bench test](trusdx-bench-test.md) has the safety rules and the failure tests, which apply here too.

## Results so far

2026-12-23, first QMX, firmware 1_00_027, on Linux, without transmitting. Scripts read the serial port and the sound card directly. The QSO page itself has not been tried with a QMX.

- The QMX appears as one serial port and a sound card with 48 kHz, 24-bit stereo input and output.
- It answers `ID;` with `ID020;` and `VN;` with `VN1_00_027QMX;`. It answers `OM;` with `?;`, so the page did not recognise it as a QMX and would have set upper sideband instead of Digi mode. The page now also checks `VN;`.
- Its mode is Digi (`MD6;`). VOX is off (`Q30;`), so the page must switch it to transmit with CAT commands.
- The CAT timeout is on, at 120 s (`QB1;`, `QC120;`): if the QMX gets no CAT command for 120 s while transmitting, it returns to receive by itself.
- Receive audio is the same on both channels. The noise level is about -89 dBFS without an antenna, with a filter from about 50 to 3,200 Hz or a little higher.

## Firmware

The newest stable version was 1_04_010 (2026-09-14) on that day. The [release list](https://qrp-labs.com/qmx.html) says that 1_04_002 does a factory reset when it is installed. It does not say whether going straight from 1_00_027 to 1_04_010 does one too. Before updating, copy the `EEPROM` file from the QMX's update drive, and write down the band version and the settings.

`TA` (sets the transmitted tone over CAT, without audio) needs 1_02_004 or later.
