// Standard and nonstandard callsigns, and how the messages of a QSO are written with them. No DOM.
//
// An FT8 message has room for two standard callsigns, such as K1ABC, VK3PGO or K1ABC/P, and a grid or a
// report. A nonstandard callsign, such as VK3FABC, GB100RSGB or PJ4/K1ABC, takes more room, so one of the two
// callsigns is sent as a short code (a hash), written in < >. A receiver shows the callsign for that code if it
// has received the callsign in full before, and <...> if it hasn't. With W9XYZ, WSJT-X sends:
//
//   CQ VK3FABC                  no grid: there is no room for it
//   <VK3FABC> W9XYZ EN37        with a grid or a report, the nonstandard callsign is the code
//   W9XYZ <VK3FABC> -10
//   <VK3FABC> W9XYZ R-08
//   <W9XYZ> VK3FABC RR73        without, the standard one is
//   VK3FABC <W9XYZ> 73
//
// A station with a nonstandard callsign answers a CQ with "<W9XYZ> VK3FABC". A QSO of two nonstandard callsigns,
// or of a nonstandard one and one that ends in /P or /R, is not supported, as in WSJT-X: both callsigns would have
// to be sent as codes in the messages with a report. See QsoController.canSend().

// As in WSJT-X (stdCall in mainwindow.cpp).
const STANDARD = /^([A-Z]{0,2}|[A-Z]\d|\d[A-Z])\d[A-Z]{0,3}(\/[RP])?$/;

/** Whether a callsign has the form that FT8's standard messages have room for. */
export const isStandardCall = (call) => STANDARD.test(call);

/** The longest nonstandard callsign that a message has room for. */
export const MAX_CALL_LENGTH = 11;

/**
 * Whether this can be a callsign at all. As in WSJT-X, a letter has to be beside a digit. WSJT-X also accepts a
 * callsign such as VK3PGO/ or VK3//PGO, but those are mistyped. It can be longer than MAX_CALL_LENGTH.
 */
export const isCallsign = (call) => /^(?=.{3})[A-Z0-9]+(\/[A-Z0-9]+)*$/.test(call) && /[A-Z]\d|\d[A-Z]/.test(call);

/** Whether the CQ and the first reply of this station contain its grid. True for a callsign that isn't known yet. */
export const sendsGrid = (call) => !call || isStandardCall(call);

/**
 * The callsigns at the start of a message, with < > around the one that is sent as a code.
 * @param {string} to the station it is sent to. An empty callsign, or one that isn't known yet, counts as standard
 * @param {string} from the station that sends it
 * @param {boolean} hasGridOrReport what follows the callsigns: a grid or a report, or else RR73, RRR, 73 or nothing
 * @returns {[string, string]}
 */
export function callsInMessage(to, from, hasGridOrReport) {
    const [toIsStandard, fromIsStandard] = [to, from].map((call) => !call || isStandardCall(call));
    if (toIsStandard === fromIsStandard) return [to, from];
    return toIsStandard === hasGridOrReport ? [to, `<${from}>`] : [`<${to}>`, from];
}
