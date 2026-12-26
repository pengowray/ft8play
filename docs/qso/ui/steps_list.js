// The steps of the QSO in the Transmit panel: a heading, a row for each message, and what a screen
// reader announces. qso_steps.js decides what they say.

import { qsoNews, qsoSteps } from '../qso_steps.js';
import { $, ARROW_ICON, TICK_ICON } from './dom.js';

function element(tag, className, ...children) {
    const el = document.createElement(tag);
    if (className) el.className = className;
    el.append(...children);
    return el;
}

/** The nodes of some words of a message. A callsign in < > has a tooltip. */
function messageText(words) {
    return words.split(/(<[^<> ]+>)/).filter(Boolean).map((part) => {
        const call = part.match(/^<(.+)>$/)?.[1];
        if (!call || call === '...') return part;
        const el = element('span', '', part);
        el.title = `Angle brackets mean that ${call} is sent as a short code (a hash). A station that hasn't received ${call} in full before sees <...> instead.`;
        return el;
    });
}

/** One row: see qsoSteps(). */
function stepRow({ key, who, words, when, label, tries }) {
    const mark = element('span', 'step-mark');
    mark.innerHTML = { done: TICK_ICON, now: ARROW_ICON, later: '' }[when];
    const text = element('span', 'step-text');
    words.forEach((w, i) => text.append(i ? ' ' : '', ...(w.unknown ? [element('i', '', w.text)] : messageText(w.text))));
    const row = element('li', `step ${when} ${who}`, mark,
        element('span', 'visually-hidden', { done: 'Done: ', now: '', later: 'Later: ' }[when]),
        element('span', 'tx-key', { me: key.replace('tx', 'Tx'), them: 'Rx', log: '' }[who]),
        text);
    if (when === 'now') {
        row.setAttribute('aria-current', 'step');
        row.append(element('span', `step-label${label === 'Sending now' ? ' sending' : ''}`, element('strong', '', label), element('span', '', tries ?? '')));
    }
    return row;
}

export class StepsList {
    told = new WeakMap(); // for each received message and log entry, what has been announced about it

    /**
     * Call as often as needed: the page is changed only if the steps are different.
     * @param {{seq: object, preview: boolean}} subject see stepsSubject()
     * @param {object} now see qsoSteps()
     * @param {object|null} seq the CQ or QSO that has been started, whose replies and results are announced
     *   also while the steps show a preview
     */
    render({ seq: shownSeq, preview }, now, seq) {
        const { heading, duration, steps } = qsoSteps(shownSeq, preview ? { preview, slotSeconds: now.slotSeconds } : now);
        const shown = JSON.stringify([heading, duration, steps]);
        if (shown !== this.shown) {
            this.shown = shown;
            $('qso-state').textContent = heading;
            $('qso-duration').textContent = duration;
            $('qso-steps').replaceChildren(...steps.map(stepRow));
        }
        this.announce(qsoNews(seq, now));
    }

    /**
     * Announces what is new in the news, when its text has changed.
     * @param {Array<{text: string, about?: object}>} news see qsoNews()
     */
    announce(news) {
        const isNew = news.filter(({ text, about }) => !this.told.get(about)?.has(text));
        for (const { text, about } of news) {
            if (about) this.told.set(about, new Set(this.told.get(about)).add(text));
        }
        const text = news.map((n) => n.text).join(' ');
        if (text === this.news) return;
        this.news = text;
        $('qso-news').textContent = isNew.map((n) => n.text).join(' ');
    }
}
