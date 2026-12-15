import { useEffect, useRef, useState } from 'react';
import {
  Maximize2,
  MessageCircle,
  Mic,
  MicOff,
  Minimize2,
  Phone,
  PhoneIncoming,
  PhoneOff,
  RotateCw,
  Send,
  Video,
  VideoOff,
  X,
} from 'lucide-react';
import type { CallMode, CallSessionState, DirectMessage } from '../types/social.ts';

interface WhatsAppCallOverlayProps {
  callState: CallSessionState;
  myUserId: string;
  localStream: MediaStream | null;
  remoteStream: MediaStream | null;
  micMuted: boolean;
  camOff: boolean;
  facingMode: 'user' | 'environment';
  threadMessages: DirectMessage[];
  onAccept: (mode?: CallMode) => void;
  onDecline: () => void;
  onEnd: () => void;
  onToggleMic: () => void;
  onToggleCam: () => void;
  onFlipCamera: () => void;
  onSendInCallSms: (toUserId: string, text: string) => void;
  onClearNotice: () => void;
}

function formatCallDuration(ms: number): string {
  const sec = Math.max(0, Math.floor(ms / 1000));
  const m = Math.floor(sec / 60);
  const s = sec % 60;
  return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
}

export function WhatsAppCallOverlay({
  callState,
  myUserId,
  localStream,
  remoteStream,
  micMuted,
  camOff,
  facingMode,
  threadMessages,
  onAccept,
  onDecline,
  onEnd,
  onToggleMic,
  onToggleCam,
  onFlipCamera,
  onSendInCallSms,
  onClearNotice,
}: WhatsAppCallOverlayProps) {
  const [minimized, setMinimized] = useState(false);
  const [elapsedMs, setElapsedMs] = useState(0);
  const [inCallChatOpen, setInCallChatOpen] = useState(false);
  const [smsDraft, setSmsDraft] = useState('');

  const remoteAudioRef = useRef<HTMLAudioElement | null>(null);
  const remoteVideoRef = useRef<HTMLVideoElement | null>(null);
  const localVideoRef = useRef<HTMLVideoElement | null>(null);

  useEffect(() => {
    if (callState.status !== 'active' || !callState.startedAt) {
      setElapsedMs(0);
      return;
    }
    const tick = () => setElapsedMs(Date.now() - callState.startedAt!);
    tick();
    const timer = window.setInterval(tick, 1000);
    return () => window.clearInterval(timer);
  }, [callState.status, callState.startedAt]);

  useEffect(() => {
    if (callState.status === 'idle') {
      setMinimized(false);
      setInCallChatOpen(false);
    }
  }, [callState.status]);

  useEffect(() => {
    if (remoteAudioRef.current) {
      remoteAudioRef.current.srcObject = remoteStream;
      if (remoteStream) {
        void remoteAudioRef.current.play().catch(() => {});
      }
    }
    if (remoteVideoRef.current) {
      remoteVideoRef.current.srcObject = remoteStream;
      if (remoteStream) {
        void remoteVideoRef.current.play().catch(() => {});
      }
    }
  }, [remoteStream, minimized, callState.mode, callState.status]);

  useEffect(() => {
    if (localVideoRef.current) {
      localVideoRef.current.srcObject = localStream;
      if (localStream) {
        void localVideoRef.current.play().catch(() => {});
      }
    }
  }, [localStream, minimized, callState.mode, callState.status]);

  // Brief toast notice when call ended / friend offline / mic permission issue
  if (callState.status === 'idle') {
    if (!callState.notice) return null;
    return (
      <div className="fixed top-4 right-4 z-[140] flex max-w-sm items-center gap-3 rounded-2xl border border-zinc-700 bg-zinc-900/95 px-4 py-3 text-xs text-zinc-100 shadow-2xl backdrop-blur-md">
        <PhoneOff className="h-4 w-4 text-rose-400 shrink-0" aria-hidden="true" />
        <p className="flex-1 leading-relaxed">{callState.notice}</p>
        <button
          type="button"
          onClick={onClearNotice}
          aria-label="Dismiss call notice"
          className="inline-flex min-h-[32px] min-w-[32px] items-center justify-center rounded-lg text-zinc-400 hover:bg-zinc-800 hover:text-white"
        >
          <X className="h-3.5 w-3.5" aria-hidden="true" />
        </button>
      </div>
    );
  }

  // Incoming WhatsApp-Style Ring Banner
  if (callState.status === 'ringing_in' && callState.peer) {
    return (
      <div className="fixed inset-x-3 top-3 sm:inset-x-auto sm:right-5 sm:top-5 sm:w-96 z-[150] rounded-2xl border border-emerald-500/50 bg-[#0b141a]/95 p-4 shadow-2xl backdrop-blur-xl space-y-4">
        <div className="flex items-center gap-3">
          <div
            className="flex h-12 w-12 items-center justify-center rounded-full text-base font-bold text-white shrink-0"
            style={{ backgroundColor: callState.peer.avatarColor }}
          >
            {callState.peer.displayName.slice(0, 1).toUpperCase()}
          </div>
          <div className="min-w-0 flex-1">
            <p className="text-[11px] font-semibold uppercase tracking-wider text-emerald-400 flex items-center gap-1.5">
              <PhoneIncoming className="h-3.5 w-3.5" aria-hidden="true" />
              <span>
                {callState.mode === 'video' ? 'Incoming Video Call' : 'Incoming Voice Call'}
              </span>
            </p>
            <p className="truncate text-base font-bold text-white">{callState.peer.displayName}</p>
            <p className="truncate text-xs text-zinc-400">{callState.peer.handle}</p>
          </div>
        </div>

        <div className="grid grid-cols-3 gap-2">
          <button
            type="button"
            onClick={onDecline}
            className="inline-flex min-h-[44px] items-center justify-center gap-1.5 rounded-xl bg-rose-600 px-3 text-xs font-semibold text-white hover:bg-rose-500 transition-colors"
          >
            <PhoneOff className="h-4 w-4" aria-hidden="true" />
            <span>Decline</span>
          </button>
          <button
            type="button"
            onClick={() => onAccept('audio')}
            className="inline-flex min-h-[44px] items-center justify-center gap-1.5 rounded-xl bg-emerald-600 px-3 text-xs font-semibold text-white hover:bg-emerald-500 transition-colors"
          >
            <Phone className="h-4 w-4" aria-hidden="true" />
            <span>Audio</span>
          </button>
          <button
            type="button"
            onClick={() => onAccept('video')}
            className="inline-flex min-h-[44px] items-center justify-center gap-1.5 rounded-xl bg-sky-600 px-3 text-xs font-semibold text-white hover:bg-sky-500 transition-colors"
          >
            <Video className="h-4 w-4" aria-hidden="true" />
            <span>Video</span>
          </button>
        </div>
      </div>
    );
  }

  const peer = callState.peer;
  if (!peer) return null;

  // Minimized floating call pill (keeps audio/video live while browsing Reels or Movies!)
  if (minimized) {
    return (
      <>
        <audio ref={remoteAudioRef} autoPlay playsInline className="hidden" />
        <div className="fixed bottom-16 right-3 md:bottom-5 md:right-5 z-[140] flex items-center gap-3 rounded-2xl border border-emerald-500/40 bg-[#0b141a]/95 px-3.5 py-2.5 shadow-2xl backdrop-blur-xl">
          <div
            className="flex h-9 w-9 items-center justify-center rounded-full text-xs font-bold text-white shrink-0"
            style={{ backgroundColor: peer.avatarColor }}
          >
            {peer.displayName.slice(0, 1).toUpperCase()}
          </div>
          <div className="min-w-0">
            <p className="truncate max-w-[120px] text-xs font-semibold text-white">
              {peer.displayName}
            </p>
            <p className="font-mono-tabular text-[11px] text-emerald-400">
              {callState.status === 'ringing_out' ? 'Calling...' : formatCallDuration(elapsedMs)}
            </p>
          </div>
          <button
            type="button"
            onClick={() => setMinimized(false)}
            aria-label="Expand call"
            className="inline-flex min-h-[38px] min-w-[38px] items-center justify-center rounded-xl bg-zinc-800 text-zinc-100 hover:bg-zinc-700"
          >
            <Maximize2 className="h-4 w-4" aria-hidden="true" />
          </button>
          <button
            type="button"
            onClick={onEnd}
            aria-label="End call"
            className="inline-flex min-h-[38px] min-w-[38px] items-center justify-center rounded-xl bg-rose-600 text-white hover:bg-rose-500"
          >
            <PhoneOff className="h-4 w-4" aria-hidden="true" />
          </button>
        </div>
      </>
    );
  }

  const hasRemoteVideo =
    Boolean(remoteStream) && remoteStream!.getVideoTracks().some((t) => t.enabled);

  return (
    <div className="fixed inset-0 z-[150] flex flex-col bg-[#0b141a] text-white">
      <audio ref={remoteAudioRef} autoPlay playsInline className="hidden" />

      {/* Top Call Bar */}
      <div className="relative z-20 flex items-center justify-between gap-3 bg-gradient-to-b from-black/85 to-transparent px-4 py-4">
        <button
          type="button"
          onClick={() => setMinimized(true)}
          className="inline-flex min-h-[40px] items-center gap-1.5 rounded-xl border border-white/15 bg-black/50 px-3 text-xs font-medium text-zinc-200 hover:bg-zinc-800 backdrop-blur-md"
        >
          <Minimize2 className="h-4 w-4" aria-hidden="true" />
          <span>Minimize</span>
        </button>

        <div className="text-center min-w-0">
          <p className="truncate text-sm font-semibold text-white">{peer.displayName}</p>
          <p className="font-mono-tabular text-xs text-emerald-400">
            {callState.status === 'ringing_out'
              ? 'Ringing...'
              : `${callState.mode === 'video' ? 'Video' : 'Voice'} · ${formatCallDuration(
                  elapsedMs
                )}`}
          </p>
        </div>

        <button
          type="button"
          onClick={() => setInCallChatOpen((v) => !v)}
          className={`inline-flex min-h-[40px] items-center gap-1.5 rounded-xl border px-3 text-xs font-medium backdrop-blur-md ${
            inCallChatOpen
              ? 'border-rose-500 bg-rose-600 text-white'
              : 'border-white/15 bg-black/50 text-zinc-200 hover:bg-zinc-800'
          }`}
        >
          <MessageCircle className="h-4 w-4" aria-hidden="true" />
          <span>SMS</span>
        </button>
      </div>

      {/* Main Call Stage (Remote Video OR WhatsApp Voice Avatar Backdrop) */}
      <div className="relative flex-1 overflow-hidden flex items-center justify-center">
        {hasRemoteVideo ? (
          <video
            ref={remoteVideoRef}
            autoPlay
            playsInline
            className="h-full w-full object-cover"
          />
        ) : (
          <div className="flex flex-col items-center justify-center gap-4 px-6 text-center">
            <div
              className="flex h-28 w-28 sm:h-32 sm:w-32 items-center justify-center rounded-full text-4xl font-bold text-white shadow-2xl border-2 border-white/15"
              style={{ backgroundColor: peer.avatarColor }}
            >
              {peer.displayName.slice(0, 1).toUpperCase()}
            </div>
            <div className="space-y-1">
              <h2 className="font-display text-2xl font-bold text-white">{peer.displayName}</h2>
              <p className="text-sm text-zinc-400">{peer.handle}</p>
              <p className="font-mono-tabular text-xs text-emerald-400 pt-1">
                {callState.status === 'ringing_out'
                  ? 'Waiting for friend to answer...'
                  : 'Connected · End-to-End WebRTC Audio'}
              </p>
            </div>
          </div>
        )}

        {/* Local Self Video PiP */}
        {localStream && localStream.getVideoTracks().length > 0 && !camOff && (
          <div className="absolute bottom-4 right-4 z-20 h-40 w-28 sm:h-48 sm:w-32 overflow-hidden rounded-2xl border border-white/25 bg-black shadow-2xl">
            <video
              ref={localVideoRef}
              autoPlay
              playsInline
              muted
              className={`h-full w-full object-cover ${
                facingMode === 'user' ? '-scale-x-100' : ''
              }`}
            />
          </div>
        )}

        {/* Quick In-Call SMS Drawer */}
        {inCallChatOpen && (
          <div className="absolute inset-y-2 left-3 right-3 sm:left-auto sm:right-4 sm:w-80 z-30 flex flex-col rounded-2xl border border-zinc-800 bg-zinc-950/95 backdrop-blur-xl shadow-2xl overflow-hidden">
            <div className="flex items-center justify-between border-b border-zinc-800 px-3.5 py-2.5">
              <span className="text-xs font-semibold text-white">In-Call SMS Chat</span>
              <button
                type="button"
                onClick={() => setInCallChatOpen(false)}
                className="text-zinc-400 hover:text-white"
              >
                <X className="h-4 w-4" aria-hidden="true" />
              </button>
            </div>
            <div className="flex-1 overflow-y-auto p-3 space-y-2">
              {threadMessages.length === 0 ? (
                <p className="text-center text-xs text-zinc-500 pt-6">
                  Send a quick SMS without leaving the call.
                </p>
              ) : (
                threadMessages.slice(-30).map((m) => {
                  const mine = m.fromUserId === myUserId;
                  return (
                    <div
                      key={m.id}
                      className={`flex ${mine ? 'justify-end' : 'justify-start'}`}
                    >
                      <div
                        className={`max-w-[82%] rounded-xl px-3 py-1.5 text-xs ${
                          mine ? 'bg-rose-600 text-white' : 'bg-zinc-800 text-zinc-100'
                        }`}
                      >
                        {m.text}
                      </div>
                    </div>
                  );
                })
              )}
            </div>
            <form
              onSubmit={(e) => {
                e.preventDefault();
                if (!smsDraft.trim()) return;
                onSendInCallSms(peer.userId, smsDraft);
                setSmsDraft('');
              }}
              className="flex items-center gap-2 border-t border-zinc-800 p-2.5"
            >
              <input
                type="text"
                value={smsDraft}
                onChange={(e) => setSmsDraft(e.target.value)}
                placeholder="Type SMS..."
                className="flex-1 min-h-[40px] rounded-xl border border-zinc-800 bg-zinc-900 px-3 text-xs text-white focus:border-rose-500 focus:outline-none"
              />
              <button
                type="submit"
                aria-label="Send SMS"
                className="inline-flex min-h-[40px] min-w-[40px] items-center justify-center rounded-xl bg-rose-600 text-white hover:bg-rose-500"
              >
                <Send className="h-4 w-4" aria-hidden="true" />
              </button>
            </form>
          </div>
        )}
      </div>

      {/* Bottom WhatsApp Call Controls Bar */}
      <div className="relative z-20 border-t border-white/10 bg-zinc-950/95 px-4 py-4">
        <div className="mx-auto flex max-w-md items-center justify-around gap-2">
          <button
            type="button"
            onClick={onToggleMic}
            aria-label={micMuted ? 'Unmute microphone' : 'Mute microphone'}
            className={`inline-flex h-13 w-13 items-center justify-center rounded-full border transition-colors ${
              micMuted
                ? 'border-white bg-white text-zinc-950'
                : 'border-white/15 bg-zinc-800 text-white hover:bg-zinc-700'
            }`}
          >
            {micMuted ? <MicOff className="h-5 w-5" aria-hidden="true" /> : <Mic className="h-5 w-5" aria-hidden="true" />}
          </button>

          <button
            type="button"
            onClick={onToggleCam}
            aria-label={camOff ? 'Turn camera on' : 'Turn camera off'}
            className={`inline-flex h-13 w-13 items-center justify-center rounded-full border transition-colors ${
              camOff
                ? 'border-white/15 bg-zinc-800 text-zinc-300 hover:bg-zinc-700'
                : 'border-rose-500 bg-rose-600 text-white'
            }`}
          >
            {camOff ? <VideoOff className="h-5 w-5" aria-hidden="true" /> : <Video className="h-5 w-5" aria-hidden="true" />}
          </button>

          {!camOff && (
            <button
              type="button"
              onClick={onFlipCamera}
              aria-label="Flip camera"
              className="inline-flex h-13 w-13 items-center justify-center rounded-full border border-white/15 bg-zinc-800 text-white hover:bg-zinc-700 transition-colors"
            >
              <RotateCw className="h-5 w-5" aria-hidden="true" />
            </button>
          )}

          <button
            type="button"
            onClick={onEnd}
            aria-label="End call"
            className="inline-flex h-14 w-14 items-center justify-center rounded-full bg-rose-600 text-white shadow-lg hover:bg-rose-500 transition-colors"
          >
            <PhoneOff className="h-6 w-6" aria-hidden="true" />
          </button>
        </div>
      </div>
    </div>
  );
}
