// ADIF (Amateur Data Interchange Format): writes logged QSOs as an .adi text file that logging
// programs, LoTW, QRZ and Club Log import, and reads FT8 QSOs from such a file. No DOM.
// Spec: https://adif.org/314/ADIF_314.htm

import { adifBand, FT8_DIAL_FREQUENCIES } from './bands.js';

const ADIF_VERSION = '3.1.4';
const PROGRAM_ID = 'FT8Play';

/** One field, <NAME:length>value; empty for a missing value. */
function field(name, value) {
    if (value == null || value === '') return '';
    const v = String(value);
    return `<${name}:${v.length}>${v} `;
}

const pad = (n, width = 2) => String(n).padStart(width, '0');
const adifDate = (d) => `${d.getUTCFullYear()}${pad(d.getUTCMonth() + 1)}${pad(d.getUTCDate())}`;
const adifTime = (d) => `${pad(d.getUTCHours())}${pad(d.getUTCMinutes())}${pad(d.getUTCSeconds())}`;

/**
 * @param {{startTime?: number, endTime: number, dxCall: string, dxGrid?: string, sentReport?: string,
 *          rcvdReport?: string, myCall?: string, myGrid?: string, dialHz?: number|null,
 *          txFreqHz?: number, band?: string, mode?: string}} q
 */
export function adifRecord(q) {
    const start = new Date(q.startTime ?? q.endTime);
    const end = new Date(q.endTime);
    // FREQ is the transmit frequency, dial + audio offset, in MHz (as WSJT-X writes it).
    const rfHz = q.dialHz ? q.dialHz + (q.txFreqHz ?? 0) : null;
    return [
        field('CALL', q.dxCall),
        field('GRIDSQUARE', q.dxGrid),
        field('MODE', q.mode ?? 'FT8'),
        field('RST_SENT', q.sentReport),
        field('RST_RCVD', q.rcvdReport),
        field('QSO_DATE', adifDate(start)),
        field('TIME_ON', adifTime(start)),
        field('QSO_DATE_OFF', adifDate(end)),
        field('TIME_OFF', adifTime(end)),
        field('BAND', adifBand(rfHz) ?? q.band),
        field('FREQ', rfHz ? (rfHz / 1e6).toFixed(6) : null),
        field('STATION_CALLSIGN', q.myCall),
        field('MY_GRIDSQUARE', q.myGrid),
    ].join('') + '<EOR>';
}

/** A whole .adi file: header, then one record per line. */
export function toAdif(qsos, { now = Date.now() } = {}) {
    const created = new Date(now);
    const header = `FT8 QSO log exported from ft8play.pengowray.com/qso/\n`
        + field('ADIF_VER', ADIF_VERSION) + field('PROGRAMID', PROGRAM_ID)
        + field('CREATED_TIMESTAMP', `${adifDate(created)} ${adifTime(created)}`) + '<EOH>\n';
    return header + qsos.map(adifRecord).join('\n') + '\n';
}

const FT8_AUDIO_MAX_HZ = 3000;

/** Splits an ADIF file into records: a Map of field name (upper case) to value for each. */
function adifRecords(text) {
    const records = [];
    let record = new Map();
    const tag = /<([^:<>]+)(?::(\d+)(?::[^<>]*)?)?>/g; // <NAME:length>, <NAME:length:type>, <EOH> or <EOR>
    for (let m; (m = tag.exec(text));) {
        const name = m[1].trim().toUpperCase();
        if (name === 'EOH') {
            record = new Map(); // what came before was the header
        } else if (name === 'EOR') {
            if (record.size) records.push(record);
            record = new Map();
        } else if (m[2] != null) {
            const end = tag.lastIndex + Number(m[2]);
            record.set(name, text.slice(tag.lastIndex, end).trim());
            tag.lastIndex = end; // the value may contain < and >
        }
    }
    return records;
}

/** ADIF date (YYYYMMDD) and time (HHMM or HHMMSS), both UTC, as ms; null if missing or invalid. */
function adifMs(date = '', time = '') {
    if (!/^\d{8}$/.test(date) || !/^(\d{4}|\d{6})$/.test(time)) return null;
    const ms = Date.parse(`${date.slice(0, 4)}-${date.slice(4, 6)}-${date.slice(6)}T${time.slice(0, 2)}:${time.slice(2, 4)}:${time.slice(4) || '00'}Z`);
    return Number.isNaN(ms) ? null : ms;
}

/**
 * Splits ADIF FREQ (the transmit frequency) into dial and audio frequency. FREQ doesn't say
 * which part is which: within an FT8 channel the usual dial frequency is assumed, elsewhere FREQ
 * is taken as the dial frequency. Either way the sum, which is exported again, is unchanged.
 */
function splitFrequency(rfHz) {
    const channel = FT8_DIAL_FREQUENCIES.find(({ hz }) => rfHz >= hz && rfHz <= hz + FT8_AUDIO_MAX_HZ);
    return channel ? { dialHz: channel.hz, txFreqHz: rfHz - channel.hz } : { dialHz: rfHz, txFreqHz: 0 };
}

/**
 * Reads the FT8 QSOs from an ADIF file.
 * @param {string} text the file, decoded with one character per byte (field lengths are in bytes)
 * @returns {{entries: import('./logbook.js').LogEntry[], records: number, otherModes: number, incomplete: number}}
 *   records: QSOs in the file; otherModes: not FT8; incomplete: no call, date or start time
 */
export function parseAdif(text) {
    const records = adifRecords(text);
    const entries = [];
    let otherModes = 0, incomplete = 0;
    for (const r of records) {
        const get = (name) => r.get(name) || undefined;
        const upper = (name) => get(name)?.toUpperCase();
        if (upper('MODE') !== 'FT8' && upper('SUBMODE') !== 'FT8') { otherModes++; continue; }
        const dxCall = upper('CALL');
        const startTime = adifMs(get('QSO_DATE'), get('TIME_ON'));
        if (!dxCall || startTime == null) { incomplete++; continue; }
        let endTime = adifMs(get('QSO_DATE_OFF') ?? get('QSO_DATE'), get('TIME_OFF')) ?? startTime;
        if (endTime < startTime) endTime = get('QSO_DATE_OFF') ? startTime : endTime + 86400000; // past midnight
        const rfHz = Math.round(Number(get('FREQ')) * 1e6) || null;
        entries.push({
            startTime, endTime, dxCall,
            dxGrid: get('GRIDSQUARE'), sentReport: get('RST_SENT'), rcvdReport: get('RST_RCVD'),
            myCall: upper('STATION_CALLSIGN') ?? upper('OPERATOR') ?? '', myGrid: get('MY_GRIDSQUARE') ?? '',
            ...(rfHz ? splitFrequency(rfHz) : { dialHz: null, txFreqHz: 0, band: get('BAND')?.toLowerCase() }),
            mode: 'FT8',
        });
    }
    return { entries, records: records.length, otherModes, incomplete };
}
