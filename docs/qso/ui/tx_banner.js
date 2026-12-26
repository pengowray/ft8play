// The banner at the bottom of the window: what is being sent, or when the next message is, with
// Halt TX. While CQ is paused it says why, and leads to the Transmit panel. Escape halts too.

import { utcTime } from '../band_activity.js';
import { $ } from './dom.js';

const STAYS_MS = 2000; // the banner stays this long after transmit is turned off

export class TxBanner {
    /**
     * @param {{clock: import('../slot_clock.js').SlotClock, transmitter: import('../tx.js').Transmitter,
     *          qso: import('../qso_controller.js').QsoController, testMode: () => boolean}} options
     */
    constructor({ clock, transmitter, qso, testMode }) {
        Object.assign(this, { clock, transmitter, qso, testMode });
        this.until = 0; // performance.now() when the banner goes
        this.keepInView();
        const enable = $('tx-enable');
        new IntersectionObserver(([e]) => { this.enableInView = e.isIntersecting; }, { threshold: 1 }).observe(enable);
        $('tx-banner-show').addEventListener('click', () => enable.scrollIntoView({ block: 'center', behavior: 'smooth' }));
        document.querySelectorAll('[data-halt]').forEach((b) => b.addEventListener('click', () => qso.halt()));
        document.addEventListener('keydown', (e) => {
            if (e.key !== 'Escape') return;
            // Escape also closes an open dialog or popover. Then it halts only if a transmission is
            // on or about to start: a dialog blocks the Halt TX button, so Escape has to work.
            const closesSomething = document.querySelector('dialog[open], :popover-open');
            if (transmitter.current || ((qso.enabled || qso.enabling) && !closesSomething)) qso.halt();
        });
    }

    /** Keeps the banner, with Halt TX, in the part of the page that can be seen: above a phone's
        keyboard, and inside the visible part, at its normal size, when the page is pinch-zoomed.
        Most browsers make the page shorter while the keyboard is open (interactive-widget in
        index.html); Safari on iPhone doesn't. */
    keepInView() {
        const view = window.visualViewport;
        if (!view) return;
        const update = () => {
            const root = document.documentElement;
            const zoomed = view.scale > 1.01;
            // Safari's innerHeight is the height of the visible part when the page is zoomed.
            const height = zoomed ? root.clientHeight : window.innerHeight;
            root.style.setProperty('--hidden-below', `${Math.max(0, height - view.height - view.offsetTop)}px`);
            root.classList.toggle('zoomed', zoomed);
            root.style.setProperty('--view-middle', `${view.offsetLeft + view.width / 2}px`);
            root.style.setProperty('--view-width', `${view.width}px`);
            root.style.setProperty('--view-scale', view.scale);
        };
        view.addEventListener('resize', update);
        view.addEventListener('scroll', update);
        update();
    }

    /**
     * Called about 10 times a second.
     * @param {{sending: boolean, occupied: boolean, occupant: string|null}} state sending: a message
     *   is on air now; occupied, occupant: whether another station is on my frequency, and which
     */
    render({ sending, occupied, occupant }) {
        const { qso } = this;
        const tx = this.transmitter.current;
        const now = this.clock.now();
        const test = this.testMode();
        // It has the only Halt TX, so it is there all the time that transmit is on. It stays
        // a little longer, so that a second press doesn't land on what is behind it.
        if (sending || qso.enabled) this.until = performance.now() + STAYS_MS;
        const banner = $('tx-banner');
        const paused = qso.cqPaused && !sending; // the user has to decide, and the panel may be out of view
        banner.hidden = paused ? this.enableInView : performance.now() >= this.until;
        document.querySelector('.tx-banner .halt').hidden = paused;
        $('tx-banner-show').hidden = !paused;
        if (!banner.hidden) {
            banner.dataset.state = sending ? 'sending' : qso.enabled ? 'waiting' : 'off';
            const next = qso.nextTxTime;
            const [label, text] = sending ? [test ? 'Test mode: sending' : 'Transmitting', tx.sent]
                : paused ? ['CQ paused', `TX ${qso.txFreqHz} Hz ${!occupied ? 'is no longer occupied' : occupant ? `occupied by ${occupant}` : 'is occupied'}`]
                : !qso.enabled ? ['Transmit off', '']
                : [test ? 'Test mode: waiting' : 'Waiting to transmit', next == null ? '' : `Next TX at ${utcTime(next)} UTC`];
            $('tx-banner-label').textContent = label;
            $('tx-banner-text').textContent = text || '\u00a0'; // keeps the height of the line
            $('tx-banner-freq').textContent = sending ? ` · ${tx.freqHz} Hz` : '';
            // A digit-wide space, so that nothing moves.
            $('tx-banner-left').textContent = sending
                ? `${Math.max(0, (tx.audioEnd - now) / 1000).toFixed(0).padStart(2, '\u2007')}\u00a0s\u00a0left` : '';
        }
    }
}
