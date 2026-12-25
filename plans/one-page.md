# Plan: from a received signal to its message, step by step

Status: a main goal of the project (Pengo, 2026-12-26). Nothing is built yet. The measurement below was made with a script, not on a page.

## Goal

The main page breaks an FT8 message down into its bits and fields, starting from text or symbols. It should also start from a received signal:

1. Take a live recording, as audio or IQ.
2. Show how the 79 symbols are read from it.
3. Show which symbols were damaged by noise, and which of them the error correction repaired.
4. Let the user repair a message that did not decode: change doubtful symbols, see at once whether the message is valid, and get suggestions for changes that make it valid.

## What the code can do already

- `FT8Receiver.waterfallRow()` in `docs/ft8_rx.js` gives the strength of all 8 tones for each symbol of a signal. The strongest tone is the received symbol. The difference in dB between the strongest and the second strongest tone tells how certain it is.
- `FT8Receiver.decode()` gives each signal's position (time and frequency) and its message. `tones()` gives the 79 correct symbols for that message. Comparing them with the received symbols shows what the error correction repaired.
- `docs/ft8_checks.js` checks sync, parity (83 checks) and CRC. `repairErrorsOnce()` flips the bits that appear in the most failed parity checks, without using the tone strengths.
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
- **Opening a received signal on the main page.** The main page takes text or symbols. It needs the received symbols, their tone strengths and the audio as well.
- **The repair, one step at a time.** The decoder does all its iterations in one call. Showing them needs the same algorithm in JavaScript, or a wasm function that does one iteration.

## Possible order of work

1. On the main page, open a WAV file, list the decoded messages, and show the 79 symbols of the chosen one with the tone strengths, the doubtful symbols and the repaired ones.
2. Open a decoded message from the QSO page in the same view.
3. Let the user change a symbol to its next most likely tone, with the number of failed parity checks and the CRC result shown after each change.
4. Signals that did not decode, with suggested changes.

## To keep in mind

A repaired message is not proof of what was sent. The CRC has 14 bits, so about 1 in 16,384 wrong messages that pass all the parity checks also pass the CRC. Suggestions that try many combinations will find valid messages that nobody sent. The page has to mark a message repaired by hand or by suggestion as a guess, and it must not go into the log or count as received in a QSO.
