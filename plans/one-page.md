# Plan: one page that receives, transmits and explains FT8

Status: the main goal of the project (Pengo, 2026-12-26). Nothing is built yet.

## Goal

1. Bring the main page (https://ft8play.pengowray.com/), or most of it, into the QSO page (`/qso/`). The main page breaks a message down into its symbols, bits and fields, but it is messy and wordy, so its parts are shortened and rearranged on the way, not copied.
2. Start the breakdown from a received signal: take a live recording, as audio or IQ, and show how the 79 symbols are read from it, which symbols noise damaged, and which of them the error correction repaired.
3. Let the user repair a message that did not decode: change doubtful symbols, see at once whether the message is valid, and get suggestions for changes that make it valid.
4. Replace the main page with the QSO page.

## Where the breakdown opens

Proposed, not decided: selecting a message in Band activity, or a signal in the waterfall, opens its breakdown on the same page. A typed message opens in the same breakdown. The Transmit panel keeps its place, because the user may be in a QSO while looking at a message.

## Parts of the main page

The page is about 3,000 px tall at 1440 px wide with a standard message. "Proposal" is a suggestion, except where it says that Pengo decided. **Pengo checks the other suggestions before any part is left out.**

| Part | Height | Proposal |
|---|---|---|
| Message box and Encode. Takes text, 79 or 58 symbols, packed hex, telemetry, and 77 to 237 bits | 50 px | Keep. The QSO page has no place to type a message yet |
| Tabs with other readings of the input: WSJT-X, MSHV and ft8_lib encoders, and free text cut on the left or right | 105 px | Shorten: show WSJT-X's reading, and list the others only when they differ |
| Play Audio, Play Next 15s Slot, Stop Audio, Download Audio | 40 px | Keep Play and Download beside the message |
| Audio settings: base frequency (Hz or a note such as A4) and sample rate | 30 px | Keep, folded |
| Tone chart: the 79 symbols by time and tone, with a line that shows the position while playing | 100 px | Keep. For a received signal it becomes the chart of tone strengths, with doubtful and repaired symbols marked |
| Frequency deviation, waveform and oscilloscope | 275 px | Keep (Pengo, 2026-12-26) |
| Bit diagram: hex, symbols, bits, sync, data, payload, CRC, parity, and the fields with their values | 225 px | Keep. It is the centre of the breakdown. It scrolls sideways today, so its layout needs work |
| Message Fields: each field with its value, raw bits and a note. R and /R are shown as switches that cannot be changed | about 550 px | Shorten: one line for each field, with raw bits and notes on request. Show R and /R as text |
| FT8 Packing: symbols, packed hex, 77 bits, checksum, parity, and for a damaged message the codeword and one-step repair | about 350 px | Shorten: the bit diagram has the same data. Keep a way to copy each form |
| Decoded text from the three decoders, and whether it matches the input | about 300 px | Shorten: one text, with the others only when they differ |
| Explanation in plain English | 60 px | Keep, and move to the top of the breakdown |
| Example messages and Test inputs | 170 px | Keep as one menu |
| Comparison to known reference, for the test inputs | varies | Keep (Pengo, 2026-12-26) |
| Space packets ("A Sign in Space") | none of its own | Keep (Pengo, 2026-12-26) |
| Keyboard shortcuts for the next tab and the next test input | none | Drop with the tabs |
| Dark and light theme button | 48 px | Drop: the QSO page follows the system's setting |

## Replacing the main page

- The QSO page moves from `docs/qso/index.html` to `docs/index.html`. `/qso/` stays as a page that forwards to the new address and keeps the part of the address after `?`, so old links and the test options (`?fake-radio`) work.
- The log, the settings and the permissions for the microphone, USB and serial devices belong to the site, not to `/qso/`, so they carry over.
- `README.md` describes the main page and says that audio decoding is not planned. Update it then.
- The old main page stays until Pengo is happy with the replacement.
- The two pages use different fonts and colours. The QSO page's style is the one to keep.

## Receiving: what the code can do already

- `FT8Receiver.waterfallRow()` in `docs/ft8_rx.js` gives the strength of all 8 tones for each symbol of a signal. The strongest tone is the received symbol. The difference in dB between the strongest and the second strongest tone tells how certain it is.
- `FT8Receiver.decode()` gives each signal's position (time and frequency) and its message. `tones()` gives the 79 correct symbols for that message. Comparing them with the received symbols shows what the error correction repaired.
- `docs/ft8_checks.js` checks sync, parity (83 checks) and CRC. `repairErrorsOnce()` flips the bits that appear in the most failed parity checks. It does not use the tone strengths, and one step is often not enough: on the main page's test message with several errors it reduces the failed parity checks from 21 to 6.
- The QSO page receives audio and IQ, and shows signals in a waterfall that can be clicked.

## Measurement, 2026-12-26

One simulated signal in white noise, 20 tries for each signal-to-noise ratio (SNR, in 2500 Hz). A message has 58 data symbols. The other 21 are for sync.

| SNR | Decoded | Wrong data symbols, average (most) | Of these, among the 10 least certain | Failed parity checks, of 83 |
|---|---|---|---|---|
| -14 dB | 20 of 20 | 0 | 0 | 0 |
| -16 dB | 20 of 20 | 0.4 (2) | 0.4 | 1.6 |
| -18 dB | 20 of 20 | 3.7 (8) | 2.9 | 14.6 |
| -19 dB | 20 of 20 | 7.2 (12) | 4.5 | 25.9 |
| -20 dB | 10 of 20 | 10.3 (15) | 4.6 | 32.7 |
| -21 dB | 0 of 20 | 16.6 (messages not decoded) | not measured | not measured |

- Signals between about -16 and -20 dB show the repair best: they decode, and some of their symbols are wrong.
- Marking the least certain symbols helps to find the wrong ones, but does not find all of them. At -19 dB, 4.5 of the 7.2 wrong symbols were among the 10 least certain.
- A message that just fails to decode has about 13 wrong symbols, so repairing it by hand needs suggestions. Changing one symbol at a time and watching the parity checks is realistic for messages with a few wrong symbols.
- Fading and other signals on the same frequency were not simulated.

## What is missing

- **Signals that did not decode.** The wasm decoder returns decoded messages only. Either return the other candidates too (a change to `rxft8.c` in ft8_lib), or let the user point at a signal in the waterfall and find its exact start by its sync symbols.
- **Keeping the tone strengths.** The QSO page's decoder worker clears them after each slot. Keeping 79 x 8 values for each decoded signal is enough to show the symbols (632 bytes).
- **A breakdown that can be used on both pages.** The main page's views build their HTML from one message object made from text or symbols (`docs/ft8_msg.js`, `docs/views*.js`). The received symbols, their tone strengths and the audio have to be added to it.
- **The repair, one step at a time.** The decoder does all its iterations in one call. Showing them needs the same algorithm in JavaScript, or a wasm function that does one iteration.

## Possible order of work

1. Pengo checks the list of parts above.
2. On the QSO page, open the breakdown of a decoded message: explanation, fields and bit diagram. This works from the 77 bits the page has now, so it needs no change to the decoder.
3. Add the received symbols with their tone strengths, the doubtful symbols and the repaired ones.
4. Add the message box, examples, Play and Download.
5. Replace the main page.
6. Let the user change a symbol to its next most likely tone, with the number of failed parity checks and the CRC result shown after each change.
7. Signals that did not decode, with suggested changes.

## To keep in mind

A repaired message is not proof of what was sent. The CRC has 14 bits, so about 1 in 16,384 wrong messages that pass all the parity checks also pass the CRC. Suggestions that try many combinations will find valid messages that nobody sent. The page has to mark a message repaired by hand or by suggestion as a guess, and it must not go into the log or count as received in a QSO.
