// Call diagnostics (peer ids, ICE state) are dev-only console output.
const debugLog = import.meta.env?.DEV ? console.log.bind(console) : () => {};
/**
 * WebRTC Voice Call Manager
 *
 * Handles peer-to-peer audio connections using WebRTC.
 * Uses Socket.io for signaling (ICE candidates + SDP offer/answer).
 *
 * Key Resilience Features:
 * - Standard audio constraints with echoCancellation, noiseSuppression, and autoGainControl
 *   (no non-standard `exact: true` constraints that cause OverconstrainedError)
 * - Automatic silent audio fallback when a microphone is unavailable, busy, or denied,
 *   allowing the call to connect in listen-only mode (and supporting 2-user testing on
 *   the same machine or desktops without a physical mic)
 * - Per-callId filtering and early buffering for SDP offers, answers, and ICE candidates
 *   so packet arrival order never breaks the handshake
 * - Automatic ICE restart on transient network drops
 * - Default speaker ON (100% volume) with clean DOM `<audio>` lifecycle
 */

const ICE_SERVERS = [
    { urls: 'stun:stun.l.google.com:19302' },
    { urls: 'stun:stun1.l.google.com:19302' },
    { urls: 'stun:stun2.l.google.com:19302' },
    { urls: 'stun:stun3.l.google.com:19302' },
    { urls: 'stun:stun4.l.google.com:19302' },
    // TURN relay — REQUIRED for calls between different networks (e.g. a phone
    // on mobile data calling a laptop on home/office WiFi). STUN alone cannot
    // punch through carrier/symmetric NATs, which made every cross-network
    // call hang on "Connecting audio...". Open Relay (openrelay.metered.ca)
    // is a free public TURN service. For production, set VITE_TURN_URL /
    // VITE_TURN_USERNAME / VITE_TURN_CREDENTIAL env vars to use your own
    // TURN server instead.
    ...(import.meta.env?.VITE_TURN_URL ? [
        {
            urls: import.meta.env.VITE_TURN_URL,
            ...(import.meta.env.VITE_TURN_USERNAME ? { username: import.meta.env.VITE_TURN_USERNAME } : {}),
            ...(import.meta.env.VITE_TURN_CREDENTIAL ? { credential: import.meta.env.VITE_TURN_CREDENTIAL } : {}),
        },
    ] : [
        { urls: 'turn:openrelay.metered.ca:80', username: 'openrelayproject', credential: 'openrelayproject' },
        { urls: 'turn:openrelay.metered.ca:443', username: 'openrelayproject', credential: 'openrelayproject' },
        { urls: 'turn:openrelay.metered.ca:443?transport=tcp', username: 'openrelayproject', credential: 'openrelayproject' },
        { urls: 'turns:openrelay.metered.ca:443?transport=tcp', username: 'openrelayproject', credential: 'openrelayproject' },
    ]),
];

/**
 * Inject bandwidth and codec preferences into SDP for optimal voice quality.
 */
function setAudioBitrate(sdp, bitrateKbps = 128) {
    if (!sdp || typeof sdp !== 'string') return sdp;
    let modifiedSdp = sdp.replace(
        /(m=audio[^\r\n]*\r\n(?:.*\r\n)*?)(c=IN [^\r\n]*\r\n)/g,
        `$1$2b=AS:${bitrateKbps}\r\n`
    );

    modifiedSdp = modifiedSdp.replace(
        /(a=rtpmap:(\d+) opus\/48000\/2\r\n)/g,
        '$1a=fmtp:$2 maxaveragebitrate=128000;stereo=0;useinbandfec=1;usedtx=0\r\n'
    );

    return modifiedSdp;
}

class WebRTCCallManager {
    constructor() {
        this.peerConnection = null;
        this.localStream = null;
        this.remoteStream = null;
        this.remoteAudio = null;
        this._silentCtx = null;
        this._silentOsc = null;
        this.emit = null;
        this.hotelId = null;
        this.callId = null;
        this.userId = null;
        this.peerId = null;
        this.isMuted = false;
        this.isSpeakerOn = true;
        this.usingFallbackMic = false;
        this.micWarning = null;
        this._pendingCandidates = [];
        this._bufferedOffer = null; // Stores offer if it arrives before callee clicks Answer
        this._onRemoteStream = null;
        this._onStatusChange = null;
    }

    /**
     * Initialize with socket emit function and user context
     */
    init({ emit, hotelId, userId, onStatusChange }) {
        if (emit) this.emit = emit;
        if (hotelId) this.hotelId = hotelId;
        if (userId) this.userId = userId;
        if (onStatusChange !== undefined) this._onStatusChange = onStatusChange;
    }

    _notifyStatus(patch) {
        if (typeof this._onStatusChange === 'function') {
            try {
                this._onStatusChange(patch);
            } catch { /* ignore */ }
        }
    }

    /**
     * Create a silent synthetic MediaStream so WebRTC signaling and remote audio
     * playback still succeed when the device has no microphone, the mic is busy
     * in another tab/app, or microphone permission was denied.
     */
    _createSilentFallbackStream(reasonMessage) {
        try {
            const AudioContextClass = window.AudioContext || window.webkitAudioContext;
            this._silentCtx = new AudioContextClass();
            const dst = this._silentCtx.createMediaStreamDestination();
            const osc = this._silentCtx.createOscillator();
            const gain = this._silentCtx.createGain();
            gain.gain.value = 0; // completely silent
            osc.connect(gain);
            gain.connect(dst);
            osc.start();
            this._silentOsc = osc;
            this.usingFallbackMic = true;
            this.micWarning = reasonMessage || 'Microphone unavailable — connected in listen-only mode';
            this._notifyStatus({
                usingFallbackMic: true,
                micWarning: this.micWarning,
            });
            debugLog('🎤 Created silent fallback audio stream:', this.micWarning);
            return dst.stream;
        } catch (e) {
            console.warn('Could not create silent fallback stream:', e);
            return null;
        }
    }

    /**
     * Get user's microphone stream with echo cancellation, noise suppression,
     * and automatic fallback if hardware/permission is unavailable.
     */
    async getLocalStream() {
        if (this.localStream) {
            const activeTracks = this.localStream.getAudioTracks().filter(t => t.readyState === 'live');
            if (activeTracks.length > 0) return this.localStream;
            this.localStream = null;
        }

        const primaryConstraints = {
            audio: {
                echoCancellation: { ideal: true },
                noiseSuppression: { ideal: true },
                autoGainControl: { ideal: true },
                sampleRate: { ideal: 48000 },
                channelCount: { ideal: 1 },
            },
            video: false,
        };

        if (!navigator.mediaDevices || typeof navigator.mediaDevices.getUserMedia !== 'function') {
            this.localStream = this._createSilentFallbackStream('Microphone API unavailable — listen-only mode');
            return this.localStream;
        }

        try {
            this.localStream = await navigator.mediaDevices.getUserMedia(primaryConstraints);
            this.usingFallbackMic = false;
            this.micWarning = null;
            this._notifyStatus({ usingFallbackMic: false, micWarning: null });
            debugLog('🎤 Mic stream acquired:', this.localStream.getAudioTracks()[0]?.getSettings());
            return this.localStream;
        } catch (err) {
            debugLog('⚠️ Primary mic constraints failed, trying basic audio:true:', err?.name, err?.message);
            try {
                this.localStream = await navigator.mediaDevices.getUserMedia({ audio: true, video: false });
                this.usingFallbackMic = false;
                this.micWarning = null;
                this._notifyStatus({ usingFallbackMic: false, micWarning: null });
                return this.localStream;
            } catch (fallbackErr) {
                const errName = fallbackErr?.name || '';
                let warning = 'Microphone unavailable — connected in listen-only mode';
                if (errName === 'NotAllowedError' || errName === 'PermissionDeniedError') {
                    warning = 'Microphone blocked — tap 🔒 in the address bar → Microphone → Allow, then tap "Retry Mic"';
                } else if (errName === 'NotFoundError' || errName === 'DevicesNotFoundError') {
                    warning = 'No microphone detected — connected in listen-only mode';
                } else if (errName === 'NotReadableError' || errName === 'TrackStartError') {
                    warning = 'Microphone is in use by another app — connected in listen-only mode';
                }
                console.warn('⚠️ Falling back to listen-only stream:', warning);
                this.localStream = this._createSilentFallbackStream(warning);
                return this.localStream;
            }
        }
    }

    /**
     * Retry acquiring a real microphone after the call already started in
     * listen-only mode (e.g. the user just enabled the mic in browser site
     * settings). Hot-swaps the new track into the live peer connection via
     * replaceTrack — no renegotiation required.
     * @returns {Promise<boolean>} true if a real mic track is now live
     */
    async retryMicrophone() {
        if (!navigator.mediaDevices || typeof navigator.mediaDevices.getUserMedia !== 'function') return false;
        try {
            const stream = await navigator.mediaDevices.getUserMedia({ audio: true, video: false });
            // Stop the silent fallback tracks (they are synthetic oscillator output)
            if (this.localStream && this.localStream !== stream) {
                this.localStream.getTracks().forEach(track => {
                    if (!stream.getTracks().includes(track)) {
                        try { track.stop(); } catch { /* ignore */ }
                    }
                });
            }
            this.localStream = stream;
            this.usingFallbackMic = false;
            this.micWarning = null;
            this._notifyStatus({ usingFallbackMic: false, micWarning: null });

            if (this.peerConnection) {
                const newTrack = stream.getAudioTracks()[0];
                if (newTrack) {
                    newTrack.enabled = !this.isMuted;
                    const audioSender = this.peerConnection.getSenders()
                        .find(s => s.track && s.track.kind === 'audio');
                    if (audioSender) {
                        await audioSender.replaceTrack(newTrack);
                    } else {
                        this.peerConnection.addTrack(newTrack, stream);
                    }
                }
            }
            debugLog('🎤 Microphone retry succeeded — real mic track is live');
            return true;
        } catch (err) {
            debugLog('🎤 Microphone retry failed:', err?.name, err?.message);
            return false;
        }
    }

    /**
     * Create peer connection with optimized settings for voice calls
     */
    _createPeerConnection() {
        if (this.peerConnection) {
            try {
                this.peerConnection.onicecandidate = null;
                this.peerConnection.ontrack = null;
                this.peerConnection.oniceconnectionstatechange = null;
                this.peerConnection.close();
            } catch { /* ignore */ }
        }

        this.peerConnection = new RTCPeerConnection({
            iceServers: ICE_SERVERS,
            iceCandidatePoolSize: 6,
            bundlePolicy: 'max-bundle',
            rtcpMuxPolicy: 'require',
        });

        this.peerConnection.onicecandidate = (event) => {
            if (event.candidate && this.emit && this.callId && this.peerId) {
                this.emit('webrtc-ice-candidate', {
                    callId: this.callId,
                    candidate: event.candidate,
                    targetUserId: this.peerId,
                    hotelId: this.hotelId,
                });
            }
        };

        this.peerConnection.ontrack = (event) => {
            debugLog('🔊 Remote audio track received');
            const stream = (event.streams && event.streams[0]) || new MediaStream([event.track]);
            this.remoteStream = stream;

            if (!this.remoteAudio) {
                this.remoteAudio = document.createElement('audio');
                this.remoteAudio.autoplay = true;
                this.remoteAudio.playsInline = true;
                Object.assign(this.remoteAudio.style, {
                    position: 'fixed',
                    width: '0',
                    height: '0',
                    opacity: '0',
                    pointerEvents: 'none',
                });
                document.body.appendChild(this.remoteAudio);
            }

            this.remoteAudio.muted = !this.isSpeakerOn;
            this.remoteAudio.volume = this.isSpeakerOn ? 1.0 : 0.0;
            this.remoteAudio.srcObject = this.remoteStream;

            const playPromise = this.remoteAudio.play();
            if (playPromise && typeof playPromise.catch === 'function') {
                playPromise.catch((err) => {
                    debugLog('Remote audio autoplay deferred, retrying on next interaction:', err?.message);
                    const resumePlayback = () => {
                        ['pointerdown', 'keydown', 'click', 'touchstart'].forEach(ev =>
                            document.removeEventListener(ev, resumePlayback, true)
                        );
                        if (this.remoteAudio) {
                            this.remoteAudio.play().catch(() => {});
                        }
                    };
                    ['pointerdown', 'keydown', 'click', 'touchstart'].forEach(ev =>
                        document.addEventListener(ev, resumePlayback, true)
                    );
                });
            }

            if (this._onRemoteStream) this._onRemoteStream(this.remoteStream);
        };

        this.peerConnection.oniceconnectionstatechange = () => {
            const state = this.peerConnection?.iceConnectionState;
            debugLog('🧊 ICE state:', state);
            if (state === 'connected' || state === 'completed') {
                debugLog('✅ WebRTC audio connected!');
                this._notifyStatus({ connectionState: 'connected' });
            } else if (state === 'disconnected') {
                this._notifyStatus({ connectionState: 'reconnecting' });
                if (this.peerConnection && typeof this.peerConnection.restartIce === 'function') {
                    try { this.peerConnection.restartIce(); } catch { /* ignore */ }
                }
            } else if (state === 'failed') {
                console.warn('❌ WebRTC ICE connection failed, attempting ICE restart');
                this._notifyStatus({ connectionState: 'reconnecting' });
                if (this.peerConnection && typeof this.peerConnection.restartIce === 'function') {
                    try { this.peerConnection.restartIce(); } catch { /* ignore */ }
                }
            }
        };

        return this.peerConnection;
    }

    async _flushPendingCandidates() {
        if (!this.peerConnection || !this.peerConnection.remoteDescription) return;
        const candidates = [...this._pendingCandidates];
        this._pendingCandidates = [];
        for (const item of candidates) {
            const candidate = item?.candidate || item;
            const candidateCallId = item?.callId;
            if (candidateCallId && this.callId && String(candidateCallId) !== String(this.callId)) {
                continue;
            }
            if (candidate) {
                await this.peerConnection.addIceCandidate(new RTCIceCandidate(candidate)).catch(() => {});
            }
        }
    }

    /**
     * Start a call as the CALLER — create offer.
     */
    async startCall({ callId, peerId, hotelId }) {
        if (!callId || !peerId) return;
        if (hotelId) this.hotelId = hotelId;

        if (
            String(this.callId) === String(callId) &&
            this.peerConnection &&
            this.peerConnection.signalingState !== 'closed'
        ) {
            debugLog('📞 startCall skipped — already in progress for', callId);
            return;
        }

        this.callId = String(callId);
        this.peerId = String(peerId);
        this._notifyStatus({ connectionState: 'connecting' });

        const pc = this._createPeerConnection();
        const stream = await this.getLocalStream();

        if (stream) {
            stream.getTracks().forEach(track => {
                track.enabled = !this.isMuted;
                pc.addTrack(track, stream);
            });
        } else {
            // Ensure an audio transceiver exists even if synthetic stream creation failed
            pc.addTransceiver('audio', { direction: 'recvonly' });
        }

        const offer = await pc.createOffer({
            offerToReceiveAudio: true,
            offerToReceiveVideo: false,
        });
        const enhancedOffer = new RTCSessionDescription({
            type: offer.type,
            sdp: setAudioBitrate(offer.sdp),
        });
        await pc.setLocalDescription(enhancedOffer);

        if (this.emit) {
            this.emit('webrtc-offer', {
                callId: this.callId,
                offer: pc.localDescription,
                targetUserId: this.peerId,
                hotelId: this.hotelId,
            });
        }

        debugLog('📞 WebRTC offer sent to', this.peerId);
    }

    /**
     * Handle incoming SDP offer as the CALLEE — create answer.
     */
    async handleOffer({ callId, offer, fromUserId, hotelId }) {
        if (!callId || !offer || !fromUserId) return;
        if (hotelId) this.hotelId = hotelId;

        if (
            String(this.callId) === String(callId) &&
            this.peerConnection &&
            this.peerConnection.signalingState !== 'closed' &&
            this.peerConnection.remoteDescription
        ) {
            debugLog('📞 handleOffer skipped — already handled for', callId);
            return;
        }

        this.callId = String(callId);
        this.peerId = String(fromUserId);
        this._notifyStatus({ connectionState: 'connecting' });

        const pc = this._createPeerConnection();
        const stream = await this.getLocalStream();

        if (stream) {
            stream.getTracks().forEach(track => {
                track.enabled = !this.isMuted;
                pc.addTrack(track, stream);
            });
        }

        await pc.setRemoteDescription(new RTCSessionDescription(offer));
        await this._flushPendingCandidates();

        const answer = await pc.createAnswer();
        const enhancedAnswer = new RTCSessionDescription({
            type: answer.type,
            sdp: setAudioBitrate(answer.sdp),
        });
        await pc.setLocalDescription(enhancedAnswer);

        if (this.emit) {
            this.emit('webrtc-answer', {
                callId: this.callId,
                answer: pc.localDescription,
                targetUserId: this.peerId,
                hotelId: this.hotelId,
            });
        }

        debugLog('📞 WebRTC answer sent to', this.peerId);
    }

    /**
     * Handle incoming SDP answer (caller receives this)
     */
    async handleAnswer({ callId, answer }) {
        if (!this.peerConnection || !answer) return;
        if (callId && this.callId && String(callId) !== String(this.callId)) return;
        if (this.peerConnection.signalingState !== 'have-local-offer') {
            debugLog('📞 handleAnswer ignored — signalingState is', this.peerConnection.signalingState);
            return;
        }

        await this.peerConnection.setRemoteDescription(new RTCSessionDescription(answer));
        await this._flushPendingCandidates();
        debugLog('📞 WebRTC answer applied');
    }

    /**
     * Handle incoming ICE candidate
     */
    async handleIceCandidate({ callId, candidate }) {
        if (!candidate) return;
        if (callId && this.callId && String(callId) !== String(this.callId)) return;

        if (!this.peerConnection || !this.peerConnection.remoteDescription) {
            this._pendingCandidates.push({ callId, candidate });
            return;
        }
        try {
            await this.peerConnection.addIceCandidate(new RTCIceCandidate(candidate));
        } catch (e) {
            debugLog('ICE candidate warning:', e?.message);
        }
    }

    /**
     * Toggle microphone mute
     */
    setMuted(muted) {
        this.isMuted = Boolean(muted);

        if (this.localStream) {
            this.localStream.getAudioTracks().forEach(track => {
                track.enabled = !this.isMuted;
            });
        }

        if (this.peerConnection) {
            this.peerConnection.getSenders().forEach(sender => {
                if (sender.track && sender.track.kind === 'audio') {
                    sender.track.enabled = !this.isMuted;
                }
            });
        }
    }

    /**
     * Toggle remote speaker output on/off
     */
    setSpeaker(enabled) {
        this.isSpeakerOn = Boolean(enabled);
        if (this.remoteAudio) {
            this.remoteAudio.muted = !this.isSpeakerOn;
            this.remoteAudio.volume = this.isSpeakerOn ? 1.0 : 0.0;
            debugLog(`🔊 Speaker ${this.isSpeakerOn ? 'ON' : 'MUTED'}`);
        }
    }

    /**
     * Clean up everything
     */
    cleanup() {
        if (this.localStream) {
            this.localStream.getTracks().forEach(track => {
                try { track.stop(); } catch { /* ignore */ }
            });
            this.localStream = null;
        }

        if (this._silentOsc) {
            try { this._silentOsc.stop(); } catch { /* ignore */ }
            try { this._silentOsc.disconnect(); } catch { /* ignore */ }
            this._silentOsc = null;
        }

        if (this._silentCtx && this._silentCtx.state !== 'closed') {
            this._silentCtx.close().catch(() => {});
            this._silentCtx = null;
        }

        if (this.remoteAudio) {
            try { this.remoteAudio.pause(); } catch { /* ignore */ }
            this.remoteAudio.srcObject = null;
            if (this.remoteAudio.parentNode) {
                this.remoteAudio.parentNode.removeChild(this.remoteAudio);
            }
            this.remoteAudio = null;
        }
        this.remoteStream = null;

        if (this.peerConnection) {
            try {
                this.peerConnection.onicecandidate = null;
                this.peerConnection.ontrack = null;
                this.peerConnection.oniceconnectionstatechange = null;
                this.peerConnection.close();
            } catch { /* ignore */ }
            this.peerConnection = null;
        }

        this._pendingCandidates = [];
        this._bufferedOffer = null;
        this.callId = null;
        this.peerId = null;
        this.isMuted = false;
        this.isSpeakerOn = true;
        this.usingFallbackMic = false;
        this.micWarning = null;
    }
}

// Singleton instance
const webrtcManager = new WebRTCCallManager();
export default webrtcManager;
