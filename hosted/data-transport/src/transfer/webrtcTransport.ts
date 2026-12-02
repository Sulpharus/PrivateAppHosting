import type { MiniNodeClient, RealtimeChannel } from '../mininode';
import { buildChannelTopic, deriveSafetyCode } from './code';
import { base64ToBytes, bytesToBase64 } from './framing';
import type { ControlMessage, TransferTransport, TransportMode } from './protocol';

type Role = 'sender' | 'receiver';

interface SignalEnvelope {
  from: string;
  to?: string;
  kind:
    | 'HELLO'
    | 'WELCOME'
    | 'OFFER'
    | 'ANSWER'
    | 'ICE'
    | 'RELAY_READY'
    | 'RELAY_CTRL'
    | 'RELAY_BIN';
  sdp?: RTCSessionDescriptionInit;
  candidate?: RTCIceCandidateInit;
  ctrl?: ControlMessage;
  bin?: string;
}

// Cloudflare's public STUN server for cross-network WebRTC NAT traversal; if blocked by strict
// firewalls, the transport falls back to the MiniNode Realtime relay (TLS to MiniNode, not end to end).
const RTC_CONFIG: RTCConfiguration = {
  iceServers: [{ urls: 'stun:stun.cloudflare.com:3478' }],
};

const DIRECT_CHUNK_SIZE = 64 * 1024;
const RELAY_CHUNK_SIZE = 24 * 1024;
const DIRECT_WINDOW_SIZE = 16;
const RELAY_WINDOW_SIZE = 4;
const WEBRTC_CONNECT_TIMEOUT_MS = 6500;
const RECEIVER_DISCOVERY_TIMEOUT_MS = 20000;

/**
 * Dual-path MiniNode transport:
 * 1. Signals via `mn.realtime('dt-<CODE>')` (works across accounts, networks, and firewalls).
 * 2. Establishes a direct WebRTC DataChannel for full-speed, unlimited P2P transfer.
 * 3. Automatically switches to the MiniNode Realtime relay (TLS) if a firewall blocks WebRTC,
 *    or reconnects cleanly after brief network outages without losing transfer progress.
 */
export class MiniNodeDualTransport implements TransferTransport {
  private readonly mn: MiniNodeClient;
  private readonly code: string;
  private readonly role: Role;
  private readonly peerId: string;

  private channel: RealtimeChannel | null = null;
  private pc: RTCPeerConnection | null = null;
  private dc: RTCDataChannel | null = null;
  private remotePeerId: string | null = null;

  private _mode: TransportMode = 'negotiating';
  private relayActive = false;
  private closed = false;
  private fallbackTimer: ReturnType<typeof setTimeout> | null = null;
  private discoveryTimer: ReturnType<typeof setTimeout> | null = null;
  private helloInterval: ReturnType<typeof setInterval> | null = null;
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  private reconnectAttempt = 0;

  private controlCb: ((msg: ControlMessage) => void) | null = null;
  private binaryCb: ((buf: ArrayBuffer) => void) | null = null;
  private stateCb:
    | ((state: 'open' | 'reconnecting' | 'closed', mode: TransportMode) => void)
    | null = null;
  private safetyCb: ((code: string) => void) | null = null;
  private onlineUnsub: (() => void) | null = null;

  constructor(mn: MiniNodeClient, code: string, role: Role) {
    this.mn = mn;
    this.code = code;
    this.role = role;
    this.peerId =
      typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
        ? crypto.randomUUID()
        : `${Date.now()}-${Math.random().toString(16).slice(2)}`;

    this.onlineUnsub = this.mn.offline.onChange((isOnline) => {
      if (this.closed) return;
      if (!isOnline) {
        this.stateCb?.('reconnecting', this._mode);
      } else {
        this.scheduleReconnect();
      }
    });

    this.openSignalingChannel();
  }

  get mode(): TransportMode {
    return this._mode;
  }

  get chunkSize(): number {
    return this._mode === 'direct' ? DIRECT_CHUNK_SIZE : RELAY_CHUNK_SIZE;
  }

  get windowSize(): number {
    return this._mode === 'direct' ? DIRECT_WINDOW_SIZE : RELAY_WINDOW_SIZE;
  }

  isOpen(): boolean {
    if (this.closed) return false;
    if (this._mode === 'direct') {
      return this.dc?.readyState === 'open';
    }
    if (this._mode === 'relay') {
      return this.relayActive && this.channel !== null;
    }
    return false;
  }

  getBufferedAmount(): number {
    if (this._mode === 'direct' && this.dc) {
      return this.dc.bufferedAmount;
    }
    return 0;
  }

  onControl(cb: (msg: ControlMessage) => void): void {
    this.controlCb = cb;
  }

  onBinary(cb: (buf: ArrayBuffer) => void): void {
    this.binaryCb = cb;
  }

  onStateChange(
    cb: (state: 'open' | 'reconnecting' | 'closed', mode: TransportMode) => void,
  ): void {
    this.stateCb = cb;
  }

  onSafetyCode(cb: (code: string) => void): void {
    this.safetyCb = cb;
  }

  async sendControl(msg: ControlMessage): Promise<void> {
    if (this.closed) return;
    if (this._mode === 'direct' && this.dc?.readyState === 'open') {
      this.dc.send(JSON.stringify(msg));
      return;
    }
    await this.sendSignal({ kind: 'RELAY_CTRL', ctrl: msg });
  }

  async sendBinary(buffer: ArrayBuffer): Promise<void> {
    if (this.closed) return;
    if (this._mode === 'direct' && this.dc?.readyState === 'open') {
      this.dc.send(buffer);
      return;
    }
    if (this._mode === 'relay' && this.relayActive) {
      await this.sendSignal({
        kind: 'RELAY_BIN',
        bin: bytesToBase64(new Uint8Array(buffer)),
      });
      return;
    }
    throw new Error('Transport channel is not open');
  }

  private openSignalingChannel(): void {
    const topic = buildChannelTopic(this.code);
    const ch = this.mn.realtime(topic);
    this.channel = ch;

    ch.on<SignalEnvelope>('broadcast', { event: 'sig' }, ({ payload }) => {
      if (!payload || payload.from === this.peerId) return;
      if (payload.to && payload.to !== this.peerId) return;
      void this.handleSignal(payload);
    }).subscribe((status) => {
      if (this.closed) return;
      if (status === 'SUBSCRIBED') {
        this.reconnectAttempt = 0;
        if (this.role === 'receiver') {
          this.startReceiverDiscovery();
        }
      } else if (status === 'CHANNEL_ERROR' || status === 'TIMED_OUT' || status === 'CLOSED') {
        this.stateCb?.('reconnecting', this._mode);
        this.scheduleReconnect();
      }
    });
  }

  private startReceiverDiscovery(): void {
    this.clearDiscoveryTimers();
    const sendHello = () => {
      if (this.closed || this.remotePeerId) return;
      void this.sendSignal({ kind: 'HELLO' });
    };
    sendHello();
    this.helloInterval = setInterval(sendHello, 1800);
    this.discoveryTimer = setTimeout(() => {
      if (!this.closed && !this.remotePeerId) {
        this.clearDiscoveryTimers();
        this.stateCb?.('closed', this._mode);
      }
    }, RECEIVER_DISCOVERY_TIMEOUT_MS);
  }

  private async sendSignal(partial: Omit<SignalEnvelope, 'from' | 'to'>): Promise<void> {
    if (!this.channel || this.closed) return;
    const envelope: SignalEnvelope = {
      ...partial,
      from: this.peerId,
      ...(this.remotePeerId ? { to: this.remotePeerId } : {}),
    };
    await this.channel.send({
      type: 'broadcast',
      event: 'sig',
      payload: envelope,
    });
  }

  private async handleSignal(msg: SignalEnvelope): Promise<void> {
    if (this.closed) return;
    // Once paired, only the paired peer is heard: a second tab, a stale receiver or anyone else
    // on the channel can neither take over nor disturb a running transfer.
    if (msg.to && msg.to !== this.peerId) return;
    if (this.remotePeerId && msg.from !== this.remotePeerId) return;

    switch (msg.kind) {
      case 'HELLO': {
        if (this.role !== 'sender') return;
        this.remotePeerId = msg.from;
        this.safetyCb?.(deriveSafetyCode(this.code, this.peerId, msg.from));
        await this.sendSignal({ kind: 'WELCOME' });
        await this.startWebRtcSender();
        break;
      }
      case 'WELCOME': {
        if (this.role !== 'receiver') return;
        this.clearDiscoveryTimers();
        this.remotePeerId = msg.from;
        this.safetyCb?.(deriveSafetyCode(this.code, msg.from, this.peerId));
        this.armRelayFallback();
        break;
      }
      case 'OFFER': {
        if (this.role !== 'receiver' || !msg.sdp) return;
        this.clearDiscoveryTimers();
        this.remotePeerId = msg.from;
        this.safetyCb?.(deriveSafetyCode(this.code, msg.from, this.peerId));
        await this.handleWebRtcOffer(msg.sdp);
        break;
      }
      case 'ANSWER': {
        if (this.role !== 'sender' || !msg.sdp || !this.pc) return;
        try {
          if (this.pc.signalingState === 'have-local-offer') {
            await this.pc.setRemoteDescription(msg.sdp);
          }
        } catch {
          this.activateRelay();
        }
        break;
      }
      case 'ICE': {
        if (!msg.candidate || !this.pc) return;
        try {
          await this.pc.addIceCandidate(msg.candidate);
        } catch {
          // Ignore stale ICE candidates from previous attempts.
        }
        break;
      }
      case 'RELAY_READY': {
        this.activateRelay(false);
        break;
      }
      case 'RELAY_CTRL': {
        if (msg.ctrl) this.controlCb?.(msg.ctrl);
        break;
      }
      case 'RELAY_BIN': {
        if (msg.bin) {
          const bytes = base64ToBytes(msg.bin);
          const buf = bytes.buffer.slice(
            bytes.byteOffset,
            bytes.byteOffset + bytes.byteLength,
          ) as ArrayBuffer;
          this.binaryCb?.(buf);
        }
        break;
      }
      default:
        break;
    }
  }

  private async startWebRtcSender(): Promise<void> {
    if (typeof RTCPeerConnection === 'undefined') {
      this.activateRelay();
      return;
    }
    this.cleanupRtc();
    this.armRelayFallback();

    try {
      const pc = new RTCPeerConnection(RTC_CONFIG);
      this.pc = pc;
      this.bindPeerEvents(pc);

      const dc = pc.createDataChannel('data-transport', { ordered: true });
      this.bindDataChannel(dc);

      const offer = await pc.createOffer();
      await pc.setLocalDescription(offer);
      await this.sendSignal({ kind: 'OFFER', sdp: offer });
    } catch {
      this.activateRelay();
    }
  }

  private async handleWebRtcOffer(offer: RTCSessionDescriptionInit): Promise<void> {
    if (typeof RTCPeerConnection === 'undefined') {
      this.activateRelay();
      return;
    }
    this.cleanupRtc();
    this.armRelayFallback();

    try {
      const pc = new RTCPeerConnection(RTC_CONFIG);
      this.pc = pc;
      this.bindPeerEvents(pc);

      pc.ondatachannel = (event) => {
        this.bindDataChannel(event.channel);
      };

      await pc.setRemoteDescription(offer);
      const answer = await pc.createAnswer();
      await pc.setLocalDescription(answer);
      await this.sendSignal({ kind: 'ANSWER', sdp: answer });
    } catch {
      this.activateRelay();
    }
  }

  private bindPeerEvents(pc: RTCPeerConnection): void {
    pc.onicecandidate = (event) => {
      if (event.candidate && !this.closed) {
        void this.sendSignal({ kind: 'ICE', candidate: event.candidate.toJSON() });
      }
    };

    pc.onconnectionstatechange = () => {
      if (this.closed) return;
      const state = pc.connectionState;
      if (state === 'disconnected') {
        this.stateCb?.('reconnecting', this._mode);
      } else if (state === 'failed') {
        // Firewall or NAT dropped UDP: seamlessly continue via WSS relay without resetting progress.
        this.activateRelay();
      }
    };
  }

  private bindDataChannel(dc: RTCDataChannel): void {
    this.dc = dc;
    dc.binaryType = 'arraybuffer';

    dc.onopen = () => {
      if (this.closed) return;
      this.clearFallbackTimer();
      this.relayActive = false;
      this._mode = 'direct';
      this.stateCb?.('open', 'direct');
    };

    dc.onmessage = (event) => {
      if (this.closed) return;
      if (typeof event.data === 'string') {
        try {
          const parsed = JSON.parse(event.data) as ControlMessage;
          this.controlCb?.(parsed);
        } catch {
          // Ignore malformed JSON control frame.
        }
      } else if (event.data instanceof ArrayBuffer) {
        this.binaryCb?.(event.data);
      }
    };

    dc.onclose = () => {
      if (this.closed || this._mode !== 'direct') return;
      this.stateCb?.('reconnecting', this._mode);
      this.activateRelay();
    };

    dc.onerror = () => {
      if (this.closed) return;
      this.activateRelay();
    };
  }

  private armRelayFallback(): void {
    this.clearFallbackTimer();
    this.fallbackTimer = setTimeout(() => {
      if (!this.closed && this._mode !== 'direct') {
        this.activateRelay();
      }
    }, WEBRTC_CONNECT_TIMEOUT_MS);
  }

  private activateRelay(announce = true): void {
    if (this.closed) return;
    this.clearFallbackTimer();
    this.cleanupRtc();
    this._mode = 'relay';
    this.relayActive = true;
    if (announce) {
      void this.sendSignal({ kind: 'RELAY_READY' }).catch(() => {});
    }
    this.stateCb?.('open', 'relay');
  }

  private scheduleReconnect(): void {
    if (this.closed || this.reconnectTimer) return;
    const delayMs = Math.min(10000, 1000 * 2 ** this.reconnectAttempt);
    this.reconnectAttempt += 1;
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null;
      if (this.closed) return;
      if (this.channel) {
        void this.channel.unsubscribe().catch(() => {});
        this.channel = null;
      }
      this.openSignalingChannel();
      if (this.remotePeerId) {
        if (this.role === 'sender') {
          void this.startWebRtcSender();
        } else {
          this.armRelayFallback();
        }
      }
    }, delayMs);
  }

  private clearFallbackTimer(): void {
    if (this.fallbackTimer) {
      clearTimeout(this.fallbackTimer);
      this.fallbackTimer = null;
    }
  }

  private clearDiscoveryTimers(): void {
    if (this.discoveryTimer) {
      clearTimeout(this.discoveryTimer);
      this.discoveryTimer = null;
    }
    if (this.helloInterval) {
      clearInterval(this.helloInterval);
      this.helloInterval = null;
    }
  }

  private cleanupRtc(): void {
    if (this.dc) {
      this.dc.onopen = null;
      this.dc.onmessage = null;
      this.dc.onclose = null;
      this.dc.onerror = null;
      try {
        this.dc.close();
      } catch {
        // ignore
      }
      this.dc = null;
    }
    if (this.pc) {
      this.pc.onicecandidate = null;
      this.pc.onconnectionstatechange = null;
      this.pc.ondatachannel = null;
      try {
        this.pc.close();
      } catch {
        // ignore
      }
      this.pc = null;
    }
  }

  async close(): Promise<void> {
    if (this.closed) return;
    this.closed = true;
    this.relayActive = false;
    this.clearFallbackTimer();
    this.clearDiscoveryTimers();
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    this.onlineUnsub?.();
    this.onlineUnsub = null;
    this.cleanupRtc();
    if (this.channel) {
      await this.channel.unsubscribe().catch(() => {});
      this.channel = null;
    }
  }
}
