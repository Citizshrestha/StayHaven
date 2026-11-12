const debugLog = import.meta.env?.DEV ? console.log.bind(console) : () => {};
/**
 * Call Sound Effects — Web Audio API (OscillatorNode)
 *
 * Uses direct oscillator synthesis for maximum reliability.
 * No WAV blobs, no Audio elements, no file loading.
 * Sounds play through the AudioContext destination (speakers).
 *
 * Handles browser autoplay restrictions gracefully:
 * - Pre-unlocks AudioContext on first user interaction anywhere in the app
 * - Re-attempts resume on subsequent gestures if an incoming call arrives
 *   before the user has clicked anything on the page
 * - Never throws console errors if audio is blocked or context is closed
 * - Properly disconnects all one-shot oscillator and gain nodes on end
 */

let audioCtx = null;
let dialState = null;
let ringState = null;
let _autoUnlockBound = false;
let _userHasInteracted = false;
let _pendingRingRetryBound = false;

function _bindPendingResume() {
    if (_pendingRingRetryBound || typeof document === 'undefined') return;
    _pendingRingRetryBound = true;
    const events = ['pointerdown', 'keydown', 'click', 'touchstart'];
    const handler = () => {
        _userHasInteracted = true;
        events.forEach(e => document.removeEventListener(e, handler, true));
        _pendingRingRetryBound = false;
        if (audioCtx && audioCtx.state === 'suspended') {
            audioCtx.resume().catch(() => {});
        }
    };
    events.forEach(e => document.addEventListener(e, handler, true));
}

function _autoUnlock() {
    _userHasInteracted = true;
    try { unlockAudio(); } catch { /* ignore */ }
    const events = ['pointerdown', 'keydown', 'click', 'touchstart'];
    events.forEach(e => document.removeEventListener(e, _autoUnlock, true));
    _autoUnlockBound = false;
}

if (typeof document !== 'undefined' && !_autoUnlockBound) {
    _autoUnlockBound = true;
    ['pointerdown', 'keydown', 'click', 'touchstart'].forEach(e =>
        document.addEventListener(e, _autoUnlock, true)
    );
}

function getCtx() {
    if (typeof window === 'undefined') return null;
    const AudioContextClass = window.AudioContext || window.webkitAudioContext;
    if (!AudioContextClass) return null;

    if (!audioCtx || audioCtx.state === 'closed') {
        audioCtx = new AudioContextClass();
    }
    if (audioCtx.state === 'suspended') {
        if (_userHasInteracted) {
            audioCtx.resume().catch(() => {});
        } else {
            _bindPendingResume();
        }
    }
    return audioCtx;
}

/**
 * Pre-unlock the AudioContext so future play calls succeed.
 * Must be called during a user gesture (click / keydown / tap).
 */
export function unlockAudio() {
    _userHasInteracted = true;
    try {
        const ctx = getCtx();
        if (!ctx) return;
        if (ctx.state === 'suspended') {
            ctx.resume().catch(() => {});
        }
        // Play a silent oscillator for 1 ms to fully unlock in all browsers
        const osc = ctx.createOscillator();
        const gain = ctx.createGain();
        gain.gain.value = 0;
        osc.connect(gain);
        gain.connect(ctx.destination);
        osc.onended = () => {
            try { osc.disconnect(); } catch { /* ignore */ }
            try { gain.disconnect(); } catch { /* ignore */ }
        };
        osc.start();
        osc.stop(ctx.currentTime + 0.001);
    } catch { /* ignore */ }
}

// ─── Helpers ────────────────────────────────────────────────────────

function makeOsc(ctx, freq, gainNode) {
    const osc = ctx.createOscillator();
    osc.type = 'sine';
    osc.frequency.value = freq;
    osc.connect(gainNode);
    osc.start();
    return osc;
}

function safeStop(nodes) {
    if (!nodes) return;
    if (nodes.oscs) {
        nodes.oscs.forEach(o => {
            try { o.stop(); } catch { /* ignore */ }
            try { o.disconnect(); } catch { /* ignore */ }
        });
    }
    if (nodes.gain) {
        try { nodes.gain.disconnect(); } catch { /* ignore */ }
    }
}

// ─── DIAL TONE (outgoing — caller hears this) ──────────────────────
// US ringback: 440 + 480 Hz, 2 s ON / 4 s OFF

export function startDialTone() {
    stopDialTone();
    try {
        const ctx = getCtx();
        if (!ctx) return;
        if (ctx.state === 'suspended' && _userHasInteracted) {
            ctx.resume().catch(() => {});
        }

        const gain = ctx.createGain();
        gain.connect(ctx.destination);

        const osc1 = makeOsc(ctx, 440, gain);
        const osc2 = makeOsc(ctx, 480, gain);

        // Schedule a 2-on / 4-off pattern for ~2 minutes with smooth attack/release
        const now = ctx.currentTime;
        gain.gain.setValueAtTime(0.0001, now);
        for (let i = 0; i < 20; i++) {
            const t = now + i * 6;
            gain.gain.setValueAtTime(0.0001, t);
            gain.gain.linearRampToValueAtTime(0.22, t + 0.02);
            gain.gain.setValueAtTime(0.22, t + 1.96);
            gain.gain.linearRampToValueAtTime(0.0001, t + 2.0);
        }

        dialState = { oscs: [osc1, osc2], gain };
        debugLog('[CallSounds] Dial tone started');
    } catch (e) {
        debugLog('[CallSounds] Dial tone skipped:', e?.message);
    }
}

export function stopDialTone() {
    safeStop(dialState);
    dialState = null;
}

// ─── RING TONE (incoming — callee hears this) ──────────────────────
// Telephone-style: two short bursts then silence, 3 s cycle

export function startRingTone() {
    stopRingTone();
    try {
        const ctx = getCtx();
        if (!ctx) return;
        if (ctx.state === 'suspended') {
            if (_userHasInteracted) {
                ctx.resume().catch(() => {});
            } else {
                _bindPendingResume();
            }
        }

        const gain = ctx.createGain();
        gain.connect(ctx.destination);

        const osc1 = makeOsc(ctx, 440, gain);
        const osc2 = makeOsc(ctx, 480, gain);

        // Schedule burst pattern for ~90 s with smooth attack/release to prevent clicks
        const now = ctx.currentTime;
        gain.gain.setValueAtTime(0.0001, now);
        for (let i = 0; i < 30; i++) {
            const t = now + i * 3;
            // Burst 1: 0.0 s → 0.4 s
            gain.gain.setValueAtTime(0.0001, t);
            gain.gain.linearRampToValueAtTime(0.30, t + 0.02);
            gain.gain.setValueAtTime(0.30, t + 0.38);
            gain.gain.linearRampToValueAtTime(0.0001, t + 0.40);
            // Burst 2: 0.6 s → 1.0 s
            gain.gain.setValueAtTime(0.0001, t + 0.60);
            gain.gain.linearRampToValueAtTime(0.30, t + 0.62);
            gain.gain.setValueAtTime(0.30, t + 0.98);
            gain.gain.linearRampToValueAtTime(0.0001, t + 1.00);
        }

        ringState = { oscs: [osc1, osc2], gain };
        debugLog('[CallSounds] Ring tone started');
    } catch (e) {
        debugLog('[CallSounds] Ring tone skipped:', e?.message);
    }
}

export function stopRingTone() {
    safeStop(ringState);
    ringState = null;
}

// ─── CONNECTED CHIME ────────────────────────────────────────────────

export function playConnectedSound() {
    try {
        const ctx = getCtx();
        if (!ctx) return;
        if (ctx.state === 'suspended' && _userHasInteracted) {
            ctx.resume().catch(() => {});
        }

        const gain = ctx.createGain();
        gain.connect(ctx.destination);

        const osc = ctx.createOscillator();
        osc.type = 'sine';
        osc.connect(gain);

        const now = ctx.currentTime;
        osc.frequency.setValueAtTime(523.25, now);        // C5
        osc.frequency.setValueAtTime(659.25, now + 0.12); // E5

        gain.gain.setValueAtTime(0.25, now);
        gain.gain.exponentialRampToValueAtTime(0.001, now + 0.40);

        osc.onended = () => {
            try { osc.disconnect(); } catch { /* ignore */ }
            try { gain.disconnect(); } catch { /* ignore */ }
        };

        osc.start(now);
        osc.stop(now + 0.40);
        debugLog('[CallSounds] Connected chime');
    } catch { /* ignore */ }
}

// ─── ENDED TONE ─────────────────────────────────────────────────────

export function playEndedSound() {
    try {
        const ctx = getCtx();
        if (!ctx) return;
        if (ctx.state === 'suspended' && _userHasInteracted) {
            ctx.resume().catch(() => {});
        }

        const gain = ctx.createGain();
        gain.connect(ctx.destination);

        const osc = ctx.createOscillator();
        osc.type = 'sine';
        osc.connect(gain);

        const now = ctx.currentTime;
        osc.frequency.setValueAtTime(493.88, now);        // B4
        osc.frequency.setValueAtTime(392.00, now + 0.15); // G4

        gain.gain.setValueAtTime(0.25, now);
        gain.gain.exponentialRampToValueAtTime(0.001, now + 0.50);

        osc.onended = () => {
            try { osc.disconnect(); } catch { /* ignore */ }
            try { gain.disconnect(); } catch { /* ignore */ }
        };

        osc.start(now);
        osc.stop(now + 0.50);
        debugLog('[CallSounds] Ended tone');
    } catch { /* ignore */ }
}

// ─── STOP ALL ───────────────────────────────────────────────────────

export function stopAllCallSounds() {
    stopDialTone();
    stopRingTone();
}
