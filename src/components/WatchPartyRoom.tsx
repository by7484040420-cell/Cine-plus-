import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import {
  Check,
  ChevronDown,
  ChevronUp,
  Copy,
  Expand,
  Film,
  Languages,
  Link2,
  Loader2,
  LogIn,
  Maximize2,
  MessageCircle,
  Mic,
  MicOff,
  Minimize2,
  PanelRightClose,
  PanelRightOpen,
  Pause,
  Play,
  RefreshCw,
  RotateCcw,
  RotateCw,
  Send,
  Share2,
  SlidersHorizontal,
  Upload,
  Users,
  Video,
  VideoOff,
  Volume2,
  VolumeX,
} from 'lucide-react';
import type { VideoItem } from '../types/video.ts';
import { parseEmbedInput } from '../utils/embedParser.ts';
import {
  computeLipSyncRate,
  DEMO_SINTEL_CUES,
  getBcp47ForLang,
  getVoicePitchForSpeaker,
  parseSrtOrVtt,
  pickDeviceVoice,
  STARTER_BASE_ENGLISH_CUES,
  translateSubtitleCues,
  WATCH_LANGUAGES,
  type SubtitleCue,
} from '../utils/onDeviceDub.ts';
import { CleanCinemaFrame } from './CleanCinemaFrame.tsx';
import {
  apiUrl,
  applyWebRtcBitrateCap,
  buildInviteUrl,
  copyTextSafe,
  detectSlowNetwork,
  isWatchPartySyncSupported,
  parseAppInviteLink,
  prewarmStreamForVideo,
  resolveMediaUrl,
  setNativeImmersiveMode,
  wsUrl,
} from '../utils/appRuntime.ts';
import { isHlsStreamUrl, useHlsVideo } from '../utils/useHlsVideo.ts';

function formatClockTime(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds < 0) return '0:00';
  const total = Math.floor(seconds);
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  if (h > 0) {
    return `${h}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
  }
  return `${m}:${String(s).padStart(2, '0')}`;
}

interface PartyMember {
  peerId: string;
  name: string;
  color: string;
  micEnabled: boolean;
  camEnabled: boolean;
  isHost?: boolean;
  joinedAt: number;
}

interface PartyChatMessage {
  id: string;
  peerId: string;
  senderName: string;
  senderColor: string;
  text: string;
  createdAt: number;
}

interface WatchPartyRoomProps {
  catalogVideos: VideoItem[];
  initialVideo?: VideoItem | null;
  initialRoomCode?: string | null;
  dataSaver?: boolean;
  onFullDisplayChange?: (full: boolean) => void;
  onRoomCodeChange?: (roomCode: string) => void;
}

const RTC_CONFIG: RTCConfiguration = {
  iceServers: [
    { urls: 'stun:stun.l.google.com:19302' },
    { urls: 'stun:stun1.l.google.com:19302' },
    { urls: 'stun:stun2.l.google.com:19302' },
    { urls: 'stun:stun.cloudflare.com:3478' },
  ],
};

function makeRoomCode(): string {
  return String(100000 + Math.floor(Math.random() * 900000));
}

function pickPreferredPartyServer(video: VideoItem | null | undefined, lowData: boolean) {
  if (!video || !video.servers || video.servers.length === 0) return undefined;
  const videoServers = video.servers.filter((s) => s.kind === 'video');
  if (lowData && videoServers.length > 0) {
    const lowNetServer =
      videoServers.find((s) => /360|480|saver|low|sd|hdtc/i.test(s.label)) ??
      videoServers.find((s) => !/1080|4k|2160/i.test(s.label)) ??
      videoServers[0];
    return lowNetServer;
  }
  return videoServers[0] ?? video.servers[0];
}

function getOrCreatePeerId(): string {
  try {
    const existing = sessionStorage.getItem('openframe_party_peer_id');
    if (existing) return existing;
    const created = `u-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
    sessionStorage.setItem('openframe_party_peer_id', created);
    return created;
  } catch {
    return `u-${Date.now().toString(36)}`;
  }
}

export function WatchPartyRoom({
  catalogVideos,
  initialVideo,
  initialRoomCode,
  dataSaver = false,
  onFullDisplayChange,
  onRoomCodeChange,
}: WatchPartyRoomProps) {
  const [lowDataParty, setLowDataParty] = useState<boolean>(() =>
    Boolean(dataSaver || detectSlowNetwork())
  );

  const defaultMovie = useMemo(() => {
    if (initialVideo && initialVideo.servers.length > 0) return initialVideo;
    return (
      catalogVideos.find((v) => v.servers.some((s) => s.kind === 'video')) ??
      catalogVideos[0] ??
      null
    );
  }, [catalogVideos, initialVideo]);

  const defaultServer = useMemo(
    () => pickPreferredPartyServer(defaultMovie, lowDataParty),
    [defaultMovie, lowDataParty]
  );

  const [myPeerId] = useState<string>(getOrCreatePeerId);
  const [displayName, setDisplayName] = useState<string>(() => {
    try {
      return localStorage.getItem('openframe_party_name') || 'Viewer';
    } catch {
      return 'Viewer';
    }
  });
  const [activeRoomId, setActiveRoomId] = useState<string>(() =>
    initialRoomCode
      ? initialRoomCode.toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 12) || makeRoomCode()
      : makeRoomCode()
  );
  const [joinCodeInput, setJoinCodeInput] = useState<string>('');

  // Compact drawers so Movie + Call + Live Chat are all visible on mobile without scrolling
  const [showRoomSetup, setShowRoomSetup] = useState(false);
  const [showMediaOptions, setShowMediaOptions] = useState(false);
  const [showChatOverlay, setShowChatOverlay] = useState(true);

  const [connState, setConnState] = useState<'connecting' | 'connected' | 'disconnected'>(
    'connecting'
  );
  const [partyError, setPartyError] = useState<string | null>(null);
  const [syncNotice, setSyncNotice] = useState<string | null>(null);
  const [copiedLink, setCopiedLink] = useState(false);
  const [copiedCode, setCopiedCode] = useState(false);

  // Authoritative synced room media state
  const [roomVideoId, setRoomVideoId] = useState<string>(defaultMovie?.id ?? 'open-sintel');
  const [roomVideoTitle, setRoomVideoTitle] = useState<string>(defaultMovie?.title ?? 'Sintel');
  const [roomEmbedUrl, setRoomEmbedUrl] = useState<string>(
    defaultServer?.embedUrl ?? '/api/dub/demo-video.mp4'
  );
  const [roomKind, setRoomKind] = useState<'video' | 'iframe'>(
    defaultServer?.kind ?? 'video'
  );

  const [members, setMembers] = useState<PartyMember[]>([]);
  const [hostPeerId, setHostPeerId] = useState<string | null>(null);
  const [hostControlOnly, setHostControlOnly] = useState<boolean>(true);
  const hostTokenRef = useRef<string | null>(null);
  const [messages, setMessages] = useState<PartyChatMessage[]>([]);
  const [typingPeers, setTypingPeers] = useState<Record<string, string>>({});
  const [chatInput, setChatInput] = useState('');

  // Voice + Video Call state (WebRTC P2P Mesh)
  const [micEnabled, setMicEnabled] = useState(false);
  const [camEnabled, setCamEnabled] = useState(false);
  const [localPreviewStream, setLocalPreviewStream] = useState<MediaStream | null>(null);
  const [voiceMuteOutput, setVoiceMuteOutput] = useState(false);
  const [remoteStreams, setRemoteStreams] = useState<Record<string, MediaStream>>({});

  // Dual Audio Mixer state (1: Movie Volume 0-100%, 2: Group Call Voice Volume 0-150% boost)
  const [movieVolume, setMovieVolume] = useState<number>(() => {
    try {
      const saved = Number(localStorage.getItem('openframe_party_movie_vol'));
      return Number.isFinite(saved) && saved >= 0 && saved <= 100 ? Math.round(saved) : 100;
    } catch {
      return 100;
    }
  });
  const [voiceVolume, setVoiceVolume] = useState<number>(() => {
    try {
      const saved = Number(localStorage.getItem('openframe_party_voice_vol'));
      return Number.isFinite(saved) && saved >= 0 && saved <= 150 ? Math.round(saved) : 100;
    } catch {
      return 100;
    }
  });
  const [fullDisplayAudioOpen, setFullDisplayAudioOpen] = useState(false);

  // Personal in-room dubbing language
  const [selectedLang, setSelectedLang] = useState('en');
  const [translatedCache, setTranslatedCache] = useState<Record<string, SubtitleCue[]>>({});
  const [translatingLang, setTranslatingLang] = useState<string | null>(null);
  const [currentTimeSec, setCurrentTimeSec] = useState(0);
  const [durationSec, setDurationSec] = useState(0);
  const [isVideoPlaying, setIsVideoPlaying] = useState(false);
  const [movieMuted, setMovieMuted] = useState(false);
  const [playbackRate, setPlaybackRate] = useState(1);

  // Full Display Watch Party state (Side Chat + Incoming SMS Popups + Hand-Zoom/Drag Faces)
  const [isFullDisplay, setIsFullDisplay] = useState(false);
  const [fillCover, setFillCover] = useState(false);
  const [hudVisible, setHudVisible] = useState(true);
  const [fullDisplayChatOpen, setFullDisplayChatOpen] = useState(false);
  const [faceScale, setFaceScale] = useState(1);
  const [facePos, setFacePos] = useState<{ x: number; y: number } | null>(null);
  const [unreadFullDisplayCount, setUnreadFullDisplayCount] = useState(0);
  const [toastMessages, setToastMessages] = useState<PartyChatMessage[]>([]);

  // Custom Direct Link, <iframe>, or Phone/PC Video Upload inside Watch Party
  const [customLinkInput, setCustomLinkInput] = useState('');
  const [customTitleInput, setCustomTitleInput] = useState('');
  const [customLinkError, setCustomLinkError] = useState<string | null>(null);
  const [uploadPct, setUploadPct] = useState<number | null>(null);
  const [uploadError, setUploadError] = useState<string | null>(null);

  const wsRef = useRef<WebSocket | null>(null);
  const transportModeRef = useRef<'ws' | 'http'>('ws');
  const httpPollTimerRef = useRef<number | null>(null);
  const activeRoomIdRef = useRef(activeRoomId);
  const roomVideoIdRef = useRef(roomVideoId);
  const roomEmbedUrlRef = useRef(roomEmbedUrl);
  const httpInitialSyncDoneRef = useRef(false);
  const lowDataPartyRef = useRef(lowDataParty);
  const displayNameRef = useRef(displayName);
  const micEnabledRef = useRef(micEnabled);
  const camEnabledRef = useRef(camEnabled);
  const stageWrapperRef = useRef<HTMLDivElement | null>(null);
  const usedNativeFullscreenRef = useRef(false);
  const hudHideTimerRef = useRef<number | null>(null);
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const chatBottomRef = useRef<HTMLDivElement | null>(null);
  const fullChatBottomRef = useRef<HTMLDivElement | null>(null);
  const fullChatInputRef = useRef<HTMLInputElement | null>(null);
  const localStreamRef = useRef<MediaStream | null>(null);
  const peerConnectionsRef = useRef<Map<string, RTCPeerConnection>>(new Map());
  const pendingIceByPeerRef = useRef<Map<string, RTCIceCandidateInit[]>>(new Map());
  const pendingChatQueueRef = useRef<Array<{ id: string; text: string }>>([]);
  const isRemoteSyncRef = useRef(false);
  const typingTimerRef = useRef<number | null>(null);
  const lastCueIdxRef = useRef<number>(-1);
  const reconnectTimerRef = useRef<number | null>(null);
  const pendingStateRef = useRef<{ isPlaying: boolean; currentTime: number } | null>(null);
  const membersRef = useRef<PartyMember[]>([]);
  const isFullDisplayRef = useRef(false);
  const fullDisplayChatOpenRef = useRef(false);

  // Hand gesture refs for Call Faces (Drag to move + Pinch / Corner-Drag to zoom)
  const faceDragRef = useRef<{
    startX: number;
    startY: number;
    origX: number;
    origY: number;
    moved: boolean;
  } | null>(null);
  const faceZoomRef = useRef<{
    startX: number;
    startY: number;
    origScale: number;
  } | null>(null);
  const pinchRef = useRef<{
    startDist: number;
    origScale: number;
  } | null>(null);

  useEffect(() => {
    membersRef.current = members;
  }, [members]);

  useEffect(() => {
    activeRoomIdRef.current = activeRoomId;
  }, [activeRoomId]);

  useEffect(() => {
    roomVideoIdRef.current = roomVideoId;
  }, [roomVideoId]);

  useEffect(() => {
    roomEmbedUrlRef.current = roomEmbedUrl;
  }, [roomEmbedUrl]);

  useEffect(() => {
    httpInitialSyncDoneRef.current = false;
  }, [activeRoomId]);

  useEffect(() => {
    lowDataPartyRef.current = lowDataParty;
    for (const pc of peerConnectionsRef.current.values()) {
      void applyWebRtcBitrateCap(pc, lowDataParty);
    }
  }, [lowDataParty]);

  useEffect(() => {
    displayNameRef.current = displayName;
  }, [displayName]);

  useEffect(() => {
    micEnabledRef.current = micEnabled;
  }, [micEnabled]);

  useEffect(() => {
    camEnabledRef.current = camEnabled;
  }, [camEnabled]);

  useEffect(() => {
    isFullDisplayRef.current = isFullDisplay;
  }, [isFullDisplay]);

  useEffect(() => {
    fullDisplayChatOpenRef.current = fullDisplayChatOpen;
    if (fullDisplayChatOpen) {
      setUnreadFullDisplayCount(0);
      setToastMessages([]);
    }
  }, [fullDisplayChatOpen]);

  useEffect(() => {
    try {
      localStorage.setItem('openframe_party_name', displayName);
    } catch {
      // Ignore storage errors
    }
  }, [displayName]);

  const userAdjustedMovieVolRef = useRef(false);
  const prevActiveCallRef = useRef(false);

  // Apply independent Movie Volume (and auto-duck gently when call starts unless user already set custom volume)
  const hasActiveVoiceCall = micEnabled || Object.keys(remoteStreams).length > 0;
  useEffect(() => {
    if (hasActiveVoiceCall && !prevActiveCallRef.current && !userAdjustedMovieVolRef.current) {
      setMovieVolume((prev) => (prev > 45 ? 30 : prev));
    }
    prevActiveCallRef.current = hasActiveVoiceCall;
  }, [hasActiveVoiceCall]);

  useEffect(() => {
    try {
      localStorage.setItem('openframe_party_movie_vol', String(movieVolume));
    } catch {
      // Ignore storage failure
    }
  }, [movieVolume]);

  useEffect(() => {
    try {
      localStorage.setItem('openframe_party_voice_vol', String(voiceVolume));
    } catch {
      // Ignore storage failure
    }
  }, [voiceVolume]);

  useEffect(() => {
    const el = videoRef.current;
    if (!el) return;
    el.volume = movieMuted ? 0 : Math.max(0, Math.min(1, movieVolume / 100));
  }, [movieMuted, movieVolume, roomEmbedUrl, roomKind]);

  const applyBaatModePreset = () => {
    userAdjustedMovieVolRef.current = true;
    setMovieMuted(false);
    setVoiceMuteOutput(false);
    setMovieVolume(15);
    setVoiceVolume(130);
  };

  const applyMovieModePreset = () => {
    userAdjustedMovieVolRef.current = true;
    setMovieMuted(false);
    setVoiceMuteOutput(false);
    setMovieVolume(100);
    setVoiceVolume(65);
  };

  useEffect(() => {
    try {
      const url = new URL(window.location.href);
      url.searchParams.set('party', activeRoomId);
      window.history.replaceState({}, '', url.toString());
    } catch {
      // Ignore URL update errors
    }
    onRoomCodeChange?.(activeRoomId);
  }, [activeRoomId, onRoomCodeChange]);

  const inviteUrl = useMemo(
    () =>
      buildInviteUrl({
        party: activeRoomId,
        movie: roomVideoId || undefined,
        title: roomVideoTitle || undefined,
      }),
    [activeRoomId, roomVideoId, roomVideoTitle]
  );

  const isLocalHost = Boolean(hostPeerId && hostPeerId === myPeerId);
  const syncSupport = useMemo(
    () => isWatchPartySyncSupported(roomKind, roomEmbedUrl),
    [roomKind, roomEmbedUrl]
  );

  const whatsappHref = useMemo(() => {
    const text = `Join my Watch Party on CinePulse!\nMovie: ${roomVideoTitle}\nRoom Code: ${activeRoomId}\nTap to watch, video call & chat together: ${inviteUrl}`;
    return `https://wa.me/?text=${encodeURIComponent(text)}`;
  }, [roomVideoTitle, activeRoomId, inviteUrl]);

  const activeCatalogItem = useMemo(
    () => catalogVideos.find((v) => v.id === roomVideoId) ?? null,
    [catalogVideos, roomVideoId]
  );

  const activeCues: SubtitleCue[] | null = useMemo(() => {
    if (selectedLang === 'en' || roomKind !== 'video') return null;
    if (roomVideoId === 'open-sintel' && DEMO_SINTEL_CUES[selectedLang]) {
      return DEMO_SINTEL_CUES[selectedLang];
    }
    return translatedCache[`${roomVideoId}:${selectedLang}`] ?? null;
  }, [selectedLang, roomKind, roomVideoId, translatedCache]);

  const activeSubtitle = useMemo(() => {
    if (!activeCues) return null;
    return (
      activeCues.find(
        (c) => currentTimeSec >= c.startSec - 0.08 && currentTimeSec <= c.endSec + 0.4
      ) ?? null
    );
  }, [activeCues, currentTimeSec]);

  const cleanupPeerConnection = useCallback((remotePeerId: string) => {
    pendingIceByPeerRef.current.delete(remotePeerId);
    const pc = peerConnectionsRef.current.get(remotePeerId);
    if (pc) {
      pc.close();
      peerConnectionsRef.current.delete(remotePeerId);
    }
    setRemoteStreams((prev) => {
      if (!prev[remotePeerId]) return prev;
      const next = { ...prev };
      delete next[remotePeerId];
      return next;
    });
  }, []);

  const cleanupAllRtc = useCallback(() => {
    for (const id of Array.from(peerConnectionsRef.current.keys())) {
      cleanupPeerConnection(id);
    }
    if (localStreamRef.current) {
      for (const track of localStreamRef.current.getTracks()) {
        track.stop();
      }
      localStreamRef.current = null;
    }
    setLocalPreviewStream(null);
    setMicEnabled(false);
    setCamEnabled(false);
  }, [cleanupPeerConnection]);

  const sendPartyAction = useCallback(
    (payload: Record<string, unknown>): boolean => {
      const actionType = typeof payload.type === 'string' ? payload.type : '';
      const withAuth =
        (actionType === 'video:sync' || actionType === 'party:host-control') && hostTokenRef.current
          ? { ...payload, hostToken: hostTokenRef.current }
          : payload;
      if (wsRef.current?.readyState === WebSocket.OPEN) {
        wsRef.current.send(JSON.stringify(withAuth));
        return true;
      }
      if (transportModeRef.current === 'http') {
        void fetch(apiUrl('/api/party/action'), {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            roomId: activeRoomIdRef.current,
            peerId: myPeerId,
            ...withAuth,
          }),
        })
          .then(async (res) => {
            if (res.status === 403) {
              const errData = (await res.json().catch(() => ({}))) as { error?: string };
              if (errData.error) setPartyError(errData.error);
            }
          })
          .catch(() => {});
        return true;
      }
      return false;
    },
    [myPeerId]
  );

  const getOrCreatePeerConnection = useCallback(
    (remotePeerId: string): RTCPeerConnection => {
      const existing = peerConnectionsRef.current.get(remotePeerId);
      if (existing) return existing;

      const pc = new RTCPeerConnection(RTC_CONFIG);

      if (localStreamRef.current) {
        for (const track of localStreamRef.current.getTracks()) {
          pc.addTrack(track, localStreamRef.current);
        }
        void applyWebRtcBitrateCap(pc, lowDataPartyRef.current);
      }

      pc.onicecandidate = (event) => {
        if (event.candidate) {
          sendPartyAction({
            type: 'rtc:signal',
            targetPeerId: remotePeerId,
            signalType: 'ice',
            payload: event.candidate,
          });
        }
      };

      pc.ontrack = (event) => {
        const stream = event.streams[0];
        if (stream) {
          setRemoteStreams((prev) => ({
            ...prev,
            [remotePeerId]: new MediaStream(stream.getTracks()),
          }));
        }
      };

      pc.onconnectionstatechange = () => {
        if (pc.connectionState === 'failed' || pc.connectionState === 'closed') {
          cleanupPeerConnection(remotePeerId);
        }
      };

      peerConnectionsRef.current.set(remotePeerId, pc);
      return pc;
    },
    [cleanupPeerConnection, sendPartyAction]
  );

  const callPeer = useCallback(
    async (remotePeerId: string) => {
      try {
        const pc = getOrCreatePeerConnection(remotePeerId);
        await applyWebRtcBitrateCap(pc, lowDataPartyRef.current);
        const offer = await pc.createOffer({
          offerToReceiveAudio: true,
          offerToReceiveVideo: true,
        });
        await pc.setLocalDescription(offer);
        sendPartyAction({
          type: 'rtc:signal',
          targetPeerId: remotePeerId,
          signalType: 'offer',
          payload: offer,
        });
      } catch {
        // Ignore transient signaling errors
      }
    },
    [getOrCreatePeerConnection, sendPartyAction]
  );

  const syncLocalTracksToPeers = useCallback(
    async (stream: MediaStream | null) => {
      for (const member of membersRef.current) {
        if (member.peerId === myPeerId) continue;
        const pc = getOrCreatePeerConnection(member.peerId);
        const senders = pc.getSenders();

        if (stream) {
          for (const track of stream.getTracks()) {
            const existingSender = senders.find((s) => s.track?.kind === track.kind);
            if (existingSender) {
              await existingSender.replaceTrack(track);
            } else {
              pc.addTrack(track, stream);
            }
          }
          await applyWebRtcBitrateCap(pc, lowDataPartyRef.current);
        }
        await callPeer(member.peerId);
      }
    },
    [myPeerId, getOrCreatePeerConnection, callPeer]
  );

  const flushPendingIce = useCallback(async (pc: RTCPeerConnection, remotePeerId: string) => {
    const queued = pendingIceByPeerRef.current.get(remotePeerId);
    if (!queued || queued.length === 0 || !pc.remoteDescription) return;
    pendingIceByPeerRef.current.delete(remotePeerId);
    for (const candidate of queued) {
      try {
        await pc.addIceCandidate(new RTCIceCandidate(candidate));
      } catch {
        // Ignore stale candidate
      }
    }
  }, []);

  const applyVideoSyncFromServer = useCallback((isPlaying: boolean, currentTime: number) => {
    const el = videoRef.current;
    if (!el) {
      pendingStateRef.current = { isPlaying, currentTime };
      return;
    }

    isRemoteSyncRef.current = true;
    if (Math.abs(el.currentTime - currentTime) > 1.1) {
      el.currentTime = currentTime;
    }
    if (isPlaying && el.paused) {
      void el.play().catch(() => {
        setSyncNotice('Tap Play once on your phone so playback sync can start.');
      });
    } else if (!isPlaying && !el.paused) {
      el.pause();
    }
    window.setTimeout(() => {
      isRemoteSyncRef.current = false;
    }, 350);
  }, []);

  useEffect(() => {
    if (!initialRoomCode) return;
    const cleaned = initialRoomCode.toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 12);
    if (cleaned.length >= 4 && cleaned !== activeRoomId) {
      cleanupAllRtc();
      setMessages([]);
      setJoinCodeInput('');
      setActiveRoomId(cleaned);
      setSyncNotice(`Connected to Watch Party code ${cleaned}.`);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [initialRoomCode]);

  // Connect to /ws/watch-party with automatic HTTP Fallback so Room never stalls at 0/10 (Connecting)
  useEffect(() => {
    let unmounted = false;
    let heartbeatTimer: number | null = null;
    let wsOpenTimeout: number | null = null;
    let wsOpened = false;

    const buildJoinVideoSnapshot = () => {
      const snapVideo = catalogVideos.find((v) => v.id === roomVideoId) ?? defaultMovie;
      const snapServer = pickPreferredPartyServer(snapVideo, lowDataPartyRef.current);
      if (snapVideo?.servers) {
        prewarmStreamForVideo(snapVideo.servers);
      }
      return snapVideo
        ? {
            videoId: snapVideo.id,
            videoTitle: snapVideo.title,
            embedUrl: snapServer?.embedUrl ?? '/api/dub/demo-video.mp4',
            kind: snapServer?.kind ?? 'video',
          }
        : undefined;
    };

    const handleIncomingPartyMessage = async (msg: Record<string, unknown>) => {
      if (unmounted) return;
      const type = typeof msg.type === 'string' ? msg.type : '';
      if (type === 'pong') return;

      if (type === 'party:error') {
        setPartyError(typeof msg.error === 'string' ? msg.error : 'Unable to join room.');
        return;
      }

      if (type === 'party:host-promoted') {
        if (typeof msg.hostPeerId === 'string') setHostPeerId(msg.hostPeerId);
        if (typeof msg.hostControlOnly === 'boolean') setHostControlOnly(msg.hostControlOnly);
        if (typeof msg.hostToken === 'string' && msg.hostToken) {
          hostTokenRef.current = msg.hostToken;
          try {
            sessionStorage.setItem(`cp_wp_host_${activeRoomIdRef.current}`, msg.hostToken);
          } catch {}
        }
        setSyncNotice('You are now the Watch Party host.');
        return;
      }

      if (type === 'party:state') {
        if (typeof msg.videoId === 'string') setRoomVideoId(msg.videoId);
        if (typeof msg.videoTitle === 'string') setRoomVideoTitle(msg.videoTitle);
        if (typeof msg.embedUrl === 'string') setRoomEmbedUrl(msg.embedUrl);
        if (msg.kind === 'video' || msg.kind === 'iframe') setRoomKind(msg.kind);
        if (typeof msg.hostPeerId === 'string') setHostPeerId(msg.hostPeerId);
        if (typeof msg.hostControlOnly === 'boolean') setHostControlOnly(msg.hostControlOnly);
        if (typeof msg.hostToken === 'string' && msg.hostToken) {
          hostTokenRef.current = msg.hostToken;
          try {
            sessionStorage.setItem(`cp_wp_host_${activeRoomIdRef.current}`, msg.hostToken);
          } catch {}
        } else if (typeof msg.isHost === 'boolean' && !msg.isHost) {
          hostTokenRef.current = null;
        }

        const nextMembers = Array.isArray(msg.members) ? (msg.members as PartyMember[]) : [];
        setMembers(nextMembers);
        if (Array.isArray(msg.messages)) {
          setMessages(msg.messages as PartyChatMessage[]);
        }

        if (typeof msg.isPlaying === 'boolean' && typeof msg.currentTime === 'number') {
          applyVideoSyncFromServer(msg.isPlaying, msg.currentTime);
        }

        if (localStreamRef.current) {
          for (const m of nextMembers) {
            if (m.peerId !== myPeerId && myPeerId < m.peerId) {
              void callPeer(m.peerId);
            }
          }
        }
        if (pendingChatQueueRef.current.length > 0) {
          const queued = pendingChatQueueRef.current.splice(0, 20);
          for (const qm of queued) {
            sendPartyAction({ type: 'chat:send', id: qm.id, text: qm.text });
          }
        }
        return;
      }

      if (type === 'party:presence') {
        if (typeof msg.hostPeerId === 'string') setHostPeerId(msg.hostPeerId);
        if (typeof msg.hostControlOnly === 'boolean') setHostControlOnly(msg.hostControlOnly);
        const nextMembers = Array.isArray(msg.members) ? (msg.members as PartyMember[]) : [];
        setMembers(nextMembers);

        const activeSet = new Set(nextMembers.map((m) => m.peerId));
        for (const existingPeerId of Array.from(peerConnectionsRef.current.keys())) {
          if (!activeSet.has(existingPeerId)) {
            cleanupPeerConnection(existingPeerId);
          }
        }
        if (localStreamRef.current) {
          for (const m of nextMembers) {
            if (
              m.peerId !== myPeerId &&
              myPeerId < m.peerId &&
              !peerConnectionsRef.current.has(m.peerId)
            ) {
              void callPeer(m.peerId);
            }
          }
        }
        return;
      }

      if (type === 'video:sync') {
        if (typeof msg.videoId === 'string') setRoomVideoId(msg.videoId);
        if (typeof msg.videoTitle === 'string') setRoomVideoTitle(msg.videoTitle);
        if (typeof msg.embedUrl === 'string') setRoomEmbedUrl(msg.embedUrl);
        if (msg.kind === 'video' || msg.kind === 'iframe') setRoomKind(msg.kind);

        if (typeof msg.byName === 'string') {
          setSyncNotice(`${msg.byName} synced playback`);
        }
        if (typeof msg.isPlaying === 'boolean' && typeof msg.currentTime === 'number') {
          applyVideoSyncFromServer(msg.isPlaying, msg.currentTime);
        }
        return;
      }

      if (type === 'chat:message' && msg.message) {
        const incoming = msg.message as PartyChatMessage;
        setMessages((prev) =>
          prev.some((m) => m.id === incoming.id) ? prev : [...prev, incoming]
        );
        if (isFullDisplayRef.current && !fullDisplayChatOpenRef.current) {
          if (incoming.peerId !== myPeerId) {
            setUnreadFullDisplayCount((c) => c + 1);
          }
          setToastMessages((prev) =>
            prev.some((m) => m.id === incoming.id) ? prev : [...prev.slice(-2), incoming]
          );
          window.setTimeout(() => {
            setToastMessages((prev) => prev.filter((m) => m.id !== incoming.id));
          }, 6000);
        }
        setTypingPeers((prev) => {
          if (!prev[incoming.peerId]) return prev;
          const next = { ...prev };
          delete next[incoming.peerId];
          return next;
        });
        return;
      }

      if (type === 'chat:typing' && typeof msg.peerId === 'string') {
        const peer = msg.peerId;
        const name = typeof msg.name === 'string' ? msg.name : 'Someone';
        const isTyping = Boolean(msg.isTyping);
        setTypingPeers((prev) => {
          const next = { ...prev };
          if (isTyping) next[peer] = name;
          else delete next[peer];
          return next;
        });
        return;
      }

      if (type === 'rtc:signal' && typeof msg.fromPeerId === 'string') {
        const fromPeerId = msg.fromPeerId;
        const signalType = msg.signalType;
        try {
          const pc = getOrCreatePeerConnection(fromPeerId);
          if (signalType === 'offer' && msg.payload) {
            if (pc.signalingState !== 'stable') {
              if (myPeerId > fromPeerId) {
                try {
                  await pc.setLocalDescription({ type: 'rollback' });
                } catch {
                  return;
                }
              } else {
                return;
              }
            }
            await pc.setRemoteDescription(
              new RTCSessionDescription(msg.payload as RTCSessionDescriptionInit)
            );
            await flushPendingIce(pc, fromPeerId);
            await applyWebRtcBitrateCap(pc, lowDataPartyRef.current);
            const answer = await pc.createAnswer();
            await pc.setLocalDescription(answer);
            sendPartyAction({
              type: 'rtc:signal',
              targetPeerId: fromPeerId,
              signalType: 'answer',
              payload: answer,
            });
          } else if (signalType === 'answer' && msg.payload) {
            if (pc.signalingState === 'have-local-offer') {
              await pc.setRemoteDescription(
                new RTCSessionDescription(msg.payload as RTCSessionDescriptionInit)
              );
              await flushPendingIce(pc, fromPeerId);
            }
          } else if (signalType === 'ice' && msg.payload) {
            const cand = msg.payload as RTCIceCandidateInit;
            if (!pc.remoteDescription) {
              const queue = pendingIceByPeerRef.current.get(fromPeerId) ?? [];
              queue.push(cand);
              pendingIceByPeerRef.current.set(fromPeerId, queue);
            } else {
              await pc.addIceCandidate(new RTCIceCandidate(cand));
            }
          }
        } catch {
          // Ignore stale signaling race
        }
      }
    };

    const startHttpFallback = async () => {
      if (unmounted) return;
      if (httpPollTimerRef.current !== null && transportModeRef.current === 'http') return;
      transportModeRef.current = 'http';

      const joinHttp = async () => {
        try {
          const res = await fetch(apiUrl('/api/party/join'), {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              roomId: activeRoomId,
              peerId: myPeerId,
              name: displayNameRef.current.trim() || 'Viewer',
              micEnabled: micEnabledRef.current,
              camEnabled: camEnabledRef.current,
              videoSnapshot: buildJoinVideoSnapshot(),
            }),
          });
          if (!res.ok) {
            const errData = (await res.json().catch(() => ({}))) as { error?: string };
            if (!unmounted && errData.error) setPartyError(errData.error);
            return false;
          }
          const data = (await res.json()) as Record<string, unknown>;
          if (!unmounted) {
            setConnState('connected');
            setPartyError(null);
            httpInitialSyncDoneRef.current = true;
            await handleIncomingPartyMessage({ type: 'party:state', ...data });
          }
          return true;
        } catch {
          return false;
        }
      };

      await joinHttp();

      if (httpPollTimerRef.current !== null) {
        window.clearInterval(httpPollTimerRef.current);
      }
      httpPollTimerRef.current = window.setInterval(() => {
        if (unmounted || transportModeRef.current !== 'http') return;
        void (async () => {
          try {
            const url = apiUrl(
              `/api/party/poll?roomId=${encodeURIComponent(activeRoomId)}&peerId=${encodeURIComponent(myPeerId)}`
            );
            const res = await fetch(url, { cache: 'no-store' });
            if (res.status === 404) {
              await joinHttp();
              return;
            }
            if (!res.ok) return;
            const data = (await res.json()) as {
              hostPeerId?: string;
              hostControlOnly?: boolean;
              videoId?: string;
              videoTitle?: string;
              embedUrl?: string;
              kind?: 'video' | 'iframe';
              isPlaying?: boolean;
              currentTime?: number;
              members?: PartyMember[];
              messages?: PartyChatMessage[];
              events?: Array<Record<string, unknown>>;
            };
            if (unmounted) return;
            setConnState('connected');
            const nextVideoId = typeof data.videoId === 'string' ? data.videoId : '';
            const nextEmbedUrl = typeof data.embedUrl === 'string' ? data.embedUrl : '';
            if (
              nextEmbedUrl &&
              (!httpInitialSyncDoneRef.current ||
                nextVideoId !== roomVideoIdRef.current ||
                nextEmbedUrl !== roomEmbedUrlRef.current)
            ) {
              httpInitialSyncDoneRef.current = true;
              await handleIncomingPartyMessage({
                type: 'video:sync',
                videoId: nextVideoId,
                videoTitle: data.videoTitle,
                embedUrl: nextEmbedUrl,
                kind: data.kind,
                isPlaying: data.isPlaying,
                currentTime: data.currentTime,
              });
            }
            if (Array.isArray(data.members)) {
              await handleIncomingPartyMessage({
                type: 'party:presence',
                hostPeerId: data.hostPeerId,
                hostControlOnly: data.hostControlOnly,
                members: data.members,
              });
            }
            if (Array.isArray(data.messages)) setMessages(data.messages);
            if (Array.isArray(data.events)) {
              for (const ev of data.events) {
                await handleIncomingPartyMessage(ev);
              }
            }
          } catch {
            // Keep retrying silently on mobile hiccups
          }
        })();
      }, 1200);
    };

    const connect = () => {
      if (unmounted) return;
      wsOpened = false;
      transportModeRef.current = 'ws';
      setConnState('connecting');
      setPartyError(null);

      let ws: WebSocket;
      try {
        ws = new WebSocket(wsUrl('/ws/watch-party'));
      } catch {
        void startHttpFallback();
        return;
      }
      wsRef.current = ws;

      if (wsOpenTimeout) window.clearTimeout(wsOpenTimeout);
      wsOpenTimeout = window.setTimeout(() => {
        if (!wsOpened && !unmounted) {
          void startHttpFallback();
        }
      }, 2200);

      ws.onopen = () => {
        wsOpened = true;
        if (wsOpenTimeout) {
          window.clearTimeout(wsOpenTimeout);
          wsOpenTimeout = null;
        }
        if (httpPollTimerRef.current !== null) {
          window.clearInterval(httpPollTimerRef.current);
          httpPollTimerRef.current = null;
        }
        transportModeRef.current = 'ws';
        if (unmounted) return;
        setConnState('connected');
        ws.send(
          JSON.stringify({
            type: 'party:join',
            roomId: activeRoomId,
            peerId: myPeerId,
            name: displayNameRef.current.trim() || 'Viewer',
            micEnabled: micEnabledRef.current,
            camEnabled: camEnabledRef.current,
            videoSnapshot: buildJoinVideoSnapshot(),
          })
        );

        if (heartbeatTimer) window.clearInterval(heartbeatTimer);
        heartbeatTimer = window.setInterval(() => {
          if (ws.readyState === WebSocket.OPEN) {
            ws.send(JSON.stringify({ type: 'ping' }));
          }
        }, 20000);
      };

      ws.onmessage = (event) => {
        let msg: Record<string, unknown>;
        try {
          msg = JSON.parse(String(event.data)) as Record<string, unknown>;
        } catch {
          return;
        }
        void handleIncomingPartyMessage(msg);
      };

      ws.onerror = () => {
        if (!wsOpened && !unmounted) {
          void startHttpFallback();
        }
      };

      ws.onclose = () => {
        if (heartbeatTimer) {
          window.clearInterval(heartbeatTimer);
          heartbeatTimer = null;
        }
        if (wsOpenTimeout) {
          window.clearTimeout(wsOpenTimeout);
          wsOpenTimeout = null;
        }
        if (unmounted) return;
        void startHttpFallback();
      };
    };

    connect();
    return () => {
      unmounted = true;
      if (wsOpenTimeout) window.clearTimeout(wsOpenTimeout);
      if (heartbeatTimer) window.clearInterval(heartbeatTimer);
      if (reconnectTimerRef.current) window.clearTimeout(reconnectTimerRef.current);
      if (httpPollTimerRef.current !== null) {
        window.clearInterval(httpPollTimerRef.current);
        httpPollTimerRef.current = null;
      }
      if (transportModeRef.current === 'http') {
        void fetch(apiUrl('/api/party/action'), {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          keepalive: true,
          body: JSON.stringify({ roomId: activeRoomId, peerId: myPeerId, type: 'party:leave' }),
        }).catch(() => {});
      }
      wsRef.current?.close();
      wsRef.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeRoomId, myPeerId]);

  useEffect(() => {
    return () => {
      cleanupAllRtc();
      window.speechSynthesis?.cancel();
    };
  }, [cleanupAllRtc]);

  useEffect(() => {
    chatBottomRef.current?.scrollIntoView({ behavior: 'smooth' });
    if (fullDisplayChatOpen) {
      fullChatBottomRef.current?.scrollIntoView({ behavior: 'smooth' });
    }
  }, [messages.length, fullDisplayChatOpen]);

  const scheduleHudAutoHide = useCallback(() => {
    if (hudHideTimerRef.current) window.clearTimeout(hudHideTimerRef.current);
    setHudVisible(true);
    hudHideTimerRef.current = window.setTimeout(() => {
      if (isFullDisplayRef.current && (!videoRef.current || !videoRef.current.paused)) {
        setHudVisible(false);
      }
    }, 3800);
  }, []);

  const exitFullDisplay = useCallback(() => {
    usedNativeFullscreenRef.current = false;
    setIsFullDisplay(false);
    setFullDisplayChatOpen(false);
    setUnreadFullDisplayCount(0);
    onFullDisplayChange?.(false);
    setNativeImmersiveMode(false);
    try {
      (screen.orientation as { unlock?: () => void })?.unlock?.();
    } catch {
      // Ignore orientation unlock errors
    }
    if (document.fullscreenElement) {
      void document.exitFullscreen().catch(() => {});
    }
  }, [onFullDisplayChange]);

  useEffect(() => {
    if (typeof window === 'undefined') return;
    const win = window as unknown as { __openframeExitFullDisplay?: () => void };
    if (isFullDisplay) {
      win.__openframeExitFullDisplay = exitFullDisplay;
      document.body.style.overflow = 'hidden';
    } else {
      delete win.__openframeExitFullDisplay;
      document.body.style.overflow = '';
    }
    return () => {
      delete win.__openframeExitFullDisplay;
      document.body.style.overflow = '';
    };
  }, [isFullDisplay, exitFullDisplay]);

  useEffect(() => {
    const onFullscreenChange = () => {
      if (!document.fullscreenElement && usedNativeFullscreenRef.current) {
        usedNativeFullscreenRef.current = false;
        exitFullDisplay();
      }
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && isFullDisplayRef.current && !document.fullscreenElement) {
        exitFullDisplay();
      }
    };
    document.addEventListener('fullscreenchange', onFullscreenChange);
    window.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('fullscreenchange', onFullscreenChange);
      window.removeEventListener('keydown', onKeyDown);
      if (hudHideTimerRef.current) window.clearTimeout(hudHideTimerRef.current);
      setNativeImmersiveMode(false);
      onFullDisplayChange?.(false);
    };
  }, [exitFullDisplay, onFullDisplayChange]);

  const enterFullDisplay = () => {
    // Flip UI state immediately on tap so Full Display never lags or freezes on mobile
    setUnreadFullDisplayCount(0);
    setIsFullDisplay(true);
    onFullDisplayChange?.(true);
    setNativeImmersiveMode(true);
    scheduleHudAutoHide();
    const container = stageWrapperRef.current;
    if (container?.requestFullscreen) {
      void container
        .requestFullscreen()
        .then(() => {
          usedNativeFullscreenRef.current = true;
        })
        .catch(() => {
          usedNativeFullscreenRef.current = false;
        });
    }
    try {
      const ori = screen.orientation as { lock?: (mode: string) => Promise<void> };
      void ori?.lock?.('landscape')?.catch(() => {});
    } catch {
      // Orientation lock is optional on desktop/iOS browsers
    }
  };

  const handleTogglePlayPause = () => {
    const el = videoRef.current;
    if (!el) return;
    if (el.paused) {
      void el.play().catch(() => {});
    } else {
      el.pause();
    }
    if (isFullDisplayRef.current) scheduleHudAutoHide();
  };

  const handleSeekRelative = (deltaSec: number) => {
    const el = videoRef.current;
    if (!el) return;
    const maxDur = Number.isFinite(el.duration) ? el.duration : durationSec || 0;
    const target = Math.max(
      0,
      Math.min(maxDur || el.currentTime + deltaSec, el.currentTime + deltaSec)
    );
    el.currentTime = target;
    setCurrentTimeSec(target);
    if (isFullDisplayRef.current) scheduleHudAutoHide();
  };

  const handleScrubVideo = (nextSec: number) => {
    const el = videoRef.current;
    if (!el) return;
    el.currentTime = nextSec;
    setCurrentTimeSec(nextSec);
    if (isFullDisplayRef.current) scheduleHudAutoHide();
  };

  const handleCyclePlaybackRate = () => {
    const rates = [1, 1.25, 1.5];
    const next = rates[(rates.indexOf(playbackRate) + 1) % rates.length] ?? 1;
    setPlaybackRate(next);
    if (videoRef.current) {
      videoRef.current.playbackRate = next;
    }
  };

  const handleCustomLinkSubmit = (e: FormEvent) => {
    e.preventDefault();
    setCustomLinkError(null);
    const trimmed = customLinkInput.trim();

    // If someone pastes a Watch Party invite URL (?party=8JJUXR), join that room directly!
    try {
      const maybeUrl = new URL(trimmed);
      const partyParam = maybeUrl.searchParams.get('party')?.trim();
      if (partyParam && partyParam.length >= 4) {
        const nextRoom = partyParam.toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 12);
        cleanupAllRtc();
        setMessages([]);
        setJoinCodeInput('');
        setActiveRoomId(nextRoom);
        setCustomLinkInput('');
        setShowMediaOptions(false);
        setSyncNotice(`Connected to Watch Party code ${nextRoom}.`);
        return;
      }
    } catch {
      // Not a URL with ?party=, continue parsing as video/iframe link
    }

    const parsed = parseEmbedInput(trimmed);
    if (!parsed.ok) {
      setCustomLinkError(parsed.error);
      return;
    }

    const customId = `custom-${Date.now().toString(36)}`;
    const nextTitle = customTitleInput.trim() || 'Shared Watch Party Stream';
    window.speechSynthesis?.cancel();
    setSelectedLang('en');
    setRoomVideoId(customId);
    setRoomVideoTitle(nextTitle);
    setRoomEmbedUrl(parsed.embedUrl);
    setRoomKind(parsed.kind);
    setCurrentTimeSec(0);
    setDurationSec(0);
    setIsVideoPlaying(false);
    emitVideoSync(false, 0, {
      videoId: customId,
      videoTitle: nextTitle,
      embedUrl: parsed.embedUrl,
      kind: parsed.kind,
    });
    setCustomLinkInput('');
    setCustomTitleInput('');
    setShowMediaOptions(false);
    setSyncNotice(
      `Loaded ${parsed.kind === 'video' ? 'ad-free Direct Stream' : 'Embed Stream'} for everyone.`
    );

    if (parsed.kind === 'iframe') {
      void (async () => {
        try {
          const params = new URLSearchParams();
          params.set('url', parsed.sourceUrl);
          if (customTitleInput.trim()) params.set('title', customTitleInput.trim());
          const res = await fetch(apiUrl(`/api/stream/resolve?${params.toString()}`));
          if (!res.ok) return;
          const data = (await res.json()) as {
            embedAllowed?: boolean;
            title?: string;
            directServers?: Array<{ embedUrl: string; kind: 'video' | 'iframe' }>;
            backupServers?: Array<{ embedUrl: string; kind: 'video' | 'iframe' }>;
          };
          const resolvedTitle = data.title || nextTitle;
          if (data.title && !customTitleInput.trim()) {
            setRoomVideoTitle(data.title);
          }
          const upgrade =
            data.directServers?.[0] ??
            (data.embedAllowed === false ? data.backupServers?.[0] : undefined);
          if (upgrade) {
            setRoomEmbedUrl(upgrade.embedUrl);
            setRoomKind(upgrade.kind);
            emitVideoSync(false, 0, {
              videoId: customId,
              videoTitle: resolvedTitle,
              embedUrl: upgrade.embedUrl,
              kind: upgrade.kind,
            });
            setSyncNotice(
              upgrade.kind === 'video'
                ? 'Switched Watch Party to ad-free Direct HLS/MP4 Stream.'
                : 'Primary YouTube embed restricted — switched Watch Party to Backup Mirror.'
            );
          }
        } catch {
          // Keep initial stream active
        }
      })();
    }
  };

  const handleUploadPartyVideo = (file: File | undefined) => {
    if (!file) return;
    setUploadError(null);
    if (file.size > 180 * 1024 * 1024) {
      setUploadError('Please choose a video up to 180 MB for Watch Party upload.');
      return;
    }
    setUploadPct(1);

    const xhr = new XMLHttpRequest();
    xhr.open('POST', apiUrl(`/api/party/upload?filename=${encodeURIComponent(file.name)}`));
    xhr.setRequestHeader('Content-Type', file.type || 'video/mp4');

    xhr.upload.onprogress = (ev) => {
      if (ev.lengthComputable && ev.total > 0) {
        setUploadPct(Math.min(99, Math.round((ev.loaded / ev.total) * 100)));
      }
    };

    xhr.onload = () => {
      setUploadPct(null);
      try {
        const res = JSON.parse(xhr.responseText) as {
          ok?: boolean;
          url?: string;
          title?: string;
          error?: string;
        };
        if (xhr.status >= 200 && xhr.status < 300 && res.url) {
          const uploadId = `upload-${Date.now().toString(36)}`;
          const nextTitle = res.title || file.name;
          window.speechSynthesis?.cancel();
          setSelectedLang('en');
          setRoomVideoId(uploadId);
          setRoomVideoTitle(nextTitle);
          setRoomEmbedUrl(res.url);
          setRoomKind('video');
          setCurrentTimeSec(0);
          setDurationSec(0);
          setIsVideoPlaying(false);
          emitVideoSync(false, 0, {
            videoId: uploadId,
            videoTitle: nextTitle,
            embedUrl: res.url,
            kind: 'video',
          });
          setShowMediaOptions(false);
          setSyncNotice(`Uploaded "${nextTitle}" — now playing for everyone in room ${activeRoomId}!`);
        } else {
          setUploadError(res.error || 'Video upload failed.');
        }
      } catch {
        setUploadError('Unexpected response while uploading video.');
      }
    };

    xhr.onerror = () => {
      setUploadPct(null);
      setUploadError('Network error while uploading video.');
    };

    xhr.send(file);
  };

  const emitVideoSync = (
    isPlaying: boolean,
    currentTime: number,
    overrideVideo?: {
      videoId: string;
      videoTitle: string;
      embedUrl: string;
      kind: 'video' | 'iframe';
    }
  ) => {
    if (isRemoteSyncRef.current) return;
    sendPartyAction({
      type: 'video:sync',
      isPlaying,
      currentTime,
      ...(overrideVideo ?? {}),
    });
  };

  const broadcastMediaState = (nextMic: boolean, nextCam: boolean) => {
    sendPartyAction({
      type: 'media:state',
      micEnabled: nextMic,
      camEnabled: nextCam,
    });
  };

  const handleToggleMic = async () => {
    setPartyError(null);
    if (!navigator.mediaDevices?.getUserMedia) {
      setPartyError('Voice calling requires HTTPS camera/mic browser permission.');
      return;
    }

    const existingAudio = localStreamRef.current?.getAudioTracks() ?? [];
    if (existingAudio.length === 0) {
      try {
        const audioStream = await navigator.mediaDevices.getUserMedia({
          audio: {
            echoCancellation: true,
            noiseSuppression: true,
            autoGainControl: true,
            channelCount: 1,
          },
        });
        const stream = localStreamRef.current ?? new MediaStream();
        for (const t of audioStream.getAudioTracks()) {
          stream.addTrack(t);
        }
        localStreamRef.current = stream;
        setLocalPreviewStream(new MediaStream(stream.getTracks()));
        setMicEnabled(true);
        broadcastMediaState(true, camEnabled);
        await syncLocalTracksToPeers(stream);
      } catch {
        setPartyError('Mic permission denied. You can still listen, video-watch, and type chat!');
      }
      return;
    }

    const nextMic = !micEnabled;
    for (const track of existingAudio) {
      track.enabled = nextMic;
    }
    setMicEnabled(nextMic);
    broadcastMediaState(nextMic, camEnabled);
  };

  const handleToggleCam = async () => {
    setPartyError(null);
    if (!navigator.mediaDevices?.getUserMedia) {
      setPartyError('Video calling requires HTTPS camera browser permission.');
      return;
    }

    if (!camEnabled) {
      try {
        const wantAudio =
          !micEnabled && (localStreamRef.current?.getAudioTracks().length ?? 0) === 0;
        const low = lowDataPartyRef.current;
        let camStream: MediaStream;
        try {
          camStream = await navigator.mediaDevices.getUserMedia({
            video: low
              ? {
                  facingMode: 'user',
                  width: { ideal: 320 },
                  height: { ideal: 240 },
                  frameRate: { ideal: 15, max: 18 },
                }
              : {
                  facingMode: 'user',
                  width: { ideal: 480 },
                  height: { ideal: 360 },
                  frameRate: { ideal: 24 },
                },
            audio: wantAudio
              ? {
                  echoCancellation: true,
                  noiseSuppression: true,
                  autoGainControl: true,
                  channelCount: 1,
                }
              : false,
          });
        } catch {
          camStream = await navigator.mediaDevices.getUserMedia({
            video: true,
            audio: false,
          });
        }

        const stream = localStreamRef.current ?? new MediaStream();
        for (const oldVid of stream.getVideoTracks()) {
          oldVid.stop();
          stream.removeTrack(oldVid);
        }
        for (const t of camStream.getTracks()) {
          stream.addTrack(t);
        }

        const hasAudioNow = stream.getAudioTracks().some((t) => t.enabled);
        localStreamRef.current = stream;
        setLocalPreviewStream(new MediaStream(stream.getTracks()));
        setCamEnabled(true);
        if (hasAudioNow && !micEnabled) {
          setMicEnabled(true);
        }
        broadcastMediaState(hasAudioNow || micEnabled, true);
        await syncLocalTracksToPeers(stream);
      } catch {
        setPartyError('Camera permission denied. Try Voice Call or Live Chat instead.');
      }
      return;
    }

    if (localStreamRef.current) {
      for (const vidTrack of localStreamRef.current.getVideoTracks()) {
        vidTrack.stop();
        localStreamRef.current.removeTrack(vidTrack);
      }
      setLocalPreviewStream(
        localStreamRef.current.getTracks().length > 0
          ? new MediaStream(localStreamRef.current.getTracks())
          : null
      );
      for (const pc of peerConnectionsRef.current.values()) {
        const vidSender = pc.getSenders().find((s) => s.track?.kind === 'video');
        if (vidSender) {
          pc.removeTrack(vidSender);
        }
      }
      await syncLocalTracksToPeers(localStreamRef.current);
    }
    setCamEnabled(false);
    broadcastMediaState(micEnabled, false);
  };

  const handleSendChat = (e?: FormEvent, quickEmoji?: string) => {
    e?.preventDefault();
    const text = (quickEmoji ?? chatInput).trim();
    if (!text) return;
    const msgId = `msg-${myPeerId}-${Date.now().toString(36)}`;

    const sent = sendPartyAction({
      type: 'chat:send',
      id: msgId,
      text,
    });
    if (sent) {
      if (!quickEmoji && wsRef.current?.readyState === WebSocket.OPEN) {
        wsRef.current.send(JSON.stringify({ type: 'chat:typing', isTyping: false }));
      }
    } else {
      pendingChatQueueRef.current.push({ id: msgId, text });
      setSyncNotice('Connecting — message queued and will send shortly.');
    }

    if (!quickEmoji) {
      setChatInput('');
    }
  };

  const handleChatInputChange = (val: string) => {
    setChatInput(val);
    if (wsRef.current?.readyState !== WebSocket.OPEN) return;
    wsRef.current.send(JSON.stringify({ type: 'chat:typing', isTyping: val.trim().length > 0 }));
    if (typingTimerRef.current) window.clearTimeout(typingTimerRef.current);
    typingTimerRef.current = window.setTimeout(() => {
      if (wsRef.current?.readyState === WebSocket.OPEN) {
        wsRef.current.send(JSON.stringify({ type: 'chat:typing', isTyping: false }));
      }
    }, 1800);
  };

  const handleRoomMovieSwitch = (videoId: string) => {
    const picked = catalogVideos.find((v) => v.id === videoId);
    if (!picked) return;
    prewarmStreamForVideo(picked.servers);
    const srv = pickPreferredPartyServer(picked, lowDataParty);
    if (!srv) return;

    window.speechSynthesis?.cancel();
    setSelectedLang('en');
    setRoomVideoId(picked.id);
    setRoomVideoTitle(picked.title);
    setRoomEmbedUrl(srv.embedUrl);
    setRoomKind(srv.kind);
    emitVideoSync(false, 0, {
      videoId: picked.id,
      videoTitle: picked.title,
      embedUrl: srv.embedUrl,
      kind: srv.kind,
    });
  };

  const handleSelectPartyLanguage = async (langCode: string) => {
    window.speechSynthesis?.cancel();
    lastCueIdxRef.current = -1;
    if (langCode === 'en') {
      setSelectedLang('en');
      return;
    }

    const prime = new SpeechSynthesisUtterance(' ');
    prime.volume = 0;
    window.speechSynthesis?.speak(prime);

    if (roomVideoId === 'open-sintel' && DEMO_SINTEL_CUES[langCode]) {
      setSelectedLang(langCode);
      return;
    }

    const cacheKey = `${roomVideoId}:${langCode}`;
    if (!translatedCache[cacheKey]) {
      setTranslatingLang(langCode);
      try {
        let baseCues: SubtitleCue[] | null = null;
        if (activeCatalogItem?.srtUrl) {
          const srtRes = await fetch(
            apiUrl(`/api/dub/archive-srt?url=${encodeURIComponent(activeCatalogItem.srtUrl)}`)
          );
          if (srtRes.ok) {
            baseCues = parseSrtOrVtt(await srtRes.text());
          }
        }
        if (!baseCues || baseCues.length === 0) {
          baseCues = STARTER_BASE_ENGLISH_CUES[roomVideoId] ?? null;
        }
        if (!baseCues || baseCues.length === 0) {
          setSyncNotice('No built-in subtitle track for this title; playing original audio.');
          return;
        }
        const translated = await translateSubtitleCues(baseCues, langCode);
        setTranslatedCache((prev) => ({ ...prev, [cacheKey]: translated }));
      } finally {
        setTranslatingLang(null);
      }
    }
    setSelectedLang(langCode);
  };

  const handleVideoTimeUpdate = () => {
    const el = videoRef.current;
    if (!el) return;
    const t = el.currentTime;
    setCurrentTimeSec(t);

    if (el.paused || !activeCues || selectedLang === 'en') return;
    const idx = activeCues.findIndex(
      (cue) => t >= cue.startSec - 0.08 && t <= Math.max(cue.endSec + 0.15, cue.startSec + 1.2)
    );
    if (idx !== -1 && idx !== lastCueIdxRef.current) {
      lastCueIdxRef.current = idx;
      window.speechSynthesis?.cancel();
      const cue = activeCues[idx];
      const u = new SpeechSynthesisUtterance(cue.spokenText);
      u.lang = getBcp47ForLang(selectedLang);
      u.pitch = getVoicePitchForSpeaker(cue.speaker);
      u.rate = computeLipSyncRate(cue.spokenText, cue.startSec, cue.endSec, 1.0);
      const v = pickDeviceVoice(selectedLang, cue.speaker);
      if (v) u.voice = v;
      window.speechSynthesis?.speak(u);
    }
  };

  const handleCopyCodeOnly = async () => {
    const ok = await copyTextSafe(activeRoomId);
    if (ok) {
      setCopiedCode(true);
      window.setTimeout(() => setCopiedCode(false), 2000);
    }
  };

  const handleCopyInvite = async () => {
    const ok = await copyTextSafe(inviteUrl);
    if (ok) {
      setCopiedLink(true);
      window.setTimeout(() => setCopiedLink(false), 2000);
    } else {
      setSyncNotice(`Share this 6-Digit Code: ${activeRoomId}`);
    }
  };

  const handleJoinRoomSubmit = (e: FormEvent) => {
    e.preventDefault();
    setPartyError(null);
    const parsed = parseAppInviteLink(joinCodeInput);
    const cleaned =
      parsed?.partyCode ||
      joinCodeInput.toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 12);
    if (cleaned.length < 4) {
      setPartyError('Enter friend’s 6-digit Party Code (e.g. 482916) or paste a link.');
      return;
    }
    cleanupAllRtc();
    setMessages([]);
    setJoinCodeInput('');
    setActiveRoomId(cleaned);
    setSyncNotice(`Connecting to Party Code ${cleaned}...`);
  };

  const typingList = Object.values(typingPeers);
  const latestTwoMessages = messages.slice(-2);

  return (
    <div className="space-y-4">
      {/* Always-Visible 6-Digit Code Connect Bar + WhatsApp Invite + Low Data Mode */}
      <section className="rounded-2xl border border-zinc-800 bg-zinc-900/85 px-4 py-3 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex flex-wrap items-center gap-2 min-w-0">
            <Users className="h-4 w-4 text-rose-500 shrink-0" aria-hidden="true" />
            <button
              type="button"
              onClick={handleCopyCodeOnly}
              title="Tap to copy your 6-digit Party Code"
              className="inline-flex items-center gap-1.5 rounded-lg border border-rose-500/40 bg-rose-950/40 px-2.5 py-1 text-xs sm:text-sm font-semibold text-white hover:bg-rose-900/50 transition-colors"
            >
              <span>Your Code:</span>
              <span className="font-mono-tabular tracking-widest text-rose-300">
                {activeRoomId}
              </span>
              {copiedCode ? (
                <Check className="h-3.5 w-3.5 text-emerald-400" aria-hidden="true" />
              ) : (
                <Copy className="h-3 w-3 text-rose-300" aria-hidden="true" />
              )}
            </button>

            <span className="text-xs font-medium text-zinc-200">
              <span className="font-mono-tabular">{members.length}/10</span>{' '}
              <span
                className={
                  connState === 'connected' ? 'text-emerald-400 font-semibold' : 'text-amber-400'
                }
              >
                ({connState === 'connected' ? 'Live' : 'Connecting'})
              </span>
            </span>
          </div>

          <div className="flex flex-wrap items-center gap-1.5">
            <button
              type="button"
              onClick={() => setLowDataParty((v) => !v)}
              title="Toggle low mobile data usage for movie & call"
              className={`inline-flex min-h-[36px] items-center gap-1 rounded-xl px-2.5 py-1 text-[11px] font-semibold whitespace-nowrap shrink-0 ${
                lowDataParty ? 'cp-btn-emerald' : 'cp-btn-glass'
              }`}
            >
              <span>{lowDataParty ? 'Low Data ON' : 'HD Mode'}</span>
            </button>

            <a
              href={whatsappHref}
              target="_blank"
              rel="noopener noreferrer"
              className="cp-btn-emerald inline-flex min-h-[36px] items-center gap-1.5 rounded-xl px-3 py-1.5 text-xs font-semibold whitespace-nowrap shrink-0"
            >
              <Share2 className="h-3.5 w-3.5" aria-hidden="true" />
              <span>WhatsApp</span>
            </a>

            <button
              type="button"
              onClick={handleCopyInvite}
              className="cp-btn-glass inline-flex min-h-[36px] items-center gap-1 rounded-xl px-2.5 py-1 text-xs font-semibold whitespace-nowrap shrink-0"
            >
              {copiedLink ? (
                <Check className="h-3.5 w-3.5 text-emerald-400" aria-hidden="true" />
              ) : (
                <Copy className="h-3.5 w-3.5" aria-hidden="true" />
              )}
              <span>{copiedLink ? 'Copied' : 'Link'}</span>
            </button>

            <button
              type="button"
              onClick={() => setShowRoomSetup((s) => !s)}
              className="cp-btn-subtle inline-flex min-h-[36px] items-center gap-1 rounded-xl px-2.5 py-1 text-xs font-medium whitespace-nowrap shrink-0"
            >
              <SlidersHorizontal className="h-3.5 w-3.5" aria-hidden="true" />
              <span>Name</span>
              {showRoomSetup ? (
                <ChevronUp className="h-3.5 w-3.5" aria-hidden="true" />
              ) : (
                <ChevronDown className="h-3.5 w-3.5" aria-hidden="true" />
              )}
            </button>
          </div>
        </div>

        {/* Always-Visible Friend 6-Digit Code or Invite Link Join Strip */}
        <form
          onSubmit={handleJoinRoomSubmit}
          className="flex flex-wrap items-center gap-2 border-t border-zinc-800/80 pt-2.5"
        >
          <input
            type="text"
            inputMode="text"
            value={joinCodeInput}
            onChange={(e) => {
              const raw = e.target.value;
              if (/[?&]party=/i.test(raw) || /https?:\/\//i.test(raw)) {
                const parsed = parseAppInviteLink(raw);
                if (parsed?.partyCode && parsed.partyCode.length >= 4) {
                  cleanupAllRtc();
                  setMessages([]);
                  setPartyError(null);
                  setJoinCodeInput('');
                  setActiveRoomId(parsed.partyCode);
                  setSyncNotice(`Connecting to Party Code ${parsed.partyCode}...`);
                  return;
                }
                setJoinCodeInput(raw.slice(0, 240));
                return;
              }
              setJoinCodeInput(raw.toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 12));
            }}
            placeholder="Paste invite link or 6-digit code (e.g. 277615)"
            aria-label="Enter friend's 6-digit watch party code or paste invite link"
            className="font-mono-tabular flex-1 min-w-[180px] min-h-[40px] rounded-xl border border-zinc-700 bg-zinc-950 px-3 text-xs font-semibold tracking-wider text-white placeholder:tracking-normal placeholder:font-normal placeholder:text-zinc-500 focus:border-emerald-500 focus:outline-none"
          />
          <button
            type="submit"
            className="inline-flex min-h-[40px] items-center justify-center gap-1.5 rounded-xl bg-emerald-600 px-4 text-xs font-semibold text-white hover:bg-emerald-500 whitespace-nowrap"
          >
            <LogIn className="h-3.5 w-3.5" aria-hidden="true" />
            <span>Connect</span>
          </button>
          <button
            type="button"
            onClick={() => {
              const fresh = makeRoomCode();
              cleanupAllRtc();
              setMessages([]);
              setJoinCodeInput('');
              setActiveRoomId(fresh);
              setSyncNotice(`Created new 6-digit Party Code ${fresh}`);
            }}
            className="inline-flex min-h-[40px] items-center gap-1 rounded-xl border border-zinc-700 bg-zinc-950 px-3 text-xs font-medium text-zinc-200 hover:bg-zinc-800 whitespace-nowrap"
          >
            <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
            <span>New Code</span>
          </button>
        </form>

        {/* Collapsible Display Name Editor */}
        {showRoomSetup && (
          <div className="flex flex-wrap items-center gap-2 border-t border-zinc-800/80 pt-2.5">
            <input
              type="text"
              value={displayName}
              onChange={(e) => setDisplayName(e.target.value)}
              placeholder="Your Name (e.g. Rahul / Priya)"
              aria-label="Your display name"
              className="flex-1 min-w-[180px] min-h-[38px] rounded-xl border border-zinc-800 bg-zinc-950 px-3 text-xs text-zinc-100 focus:border-rose-500 focus:outline-none"
            />
            <button
              type="button"
              onClick={() => {
                const clean = displayName.trim() || 'Viewer';
                if (wsRef.current?.readyState === WebSocket.OPEN) {
                  wsRef.current.send(
                    JSON.stringify({
                      type: 'party:join',
                      roomId: activeRoomId,
                      peerId: myPeerId,
                      name: clean,
                      micEnabled,
                      camEnabled,
                    })
                  );
                } else {
                  void fetch(apiUrl('/api/party/join'), {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({
                      roomId: activeRoomId,
                      peerId: myPeerId,
                      name: clean,
                      micEnabled,
                      camEnabled,
                    }),
                  })
                    .then((r) => (r.ok ? r.json() : null))
                    .then((d: { members?: PartyMember[] } | null) => {
                      if (d && Array.isArray(d.members)) setMembers(d.members);
                    })
                    .catch(() => {});
                }
                setShowRoomSetup(false);
              }}
              className="min-h-[38px] rounded-xl bg-rose-600 px-3.5 text-xs font-semibold text-white hover:bg-rose-500"
            >
              Save Name
            </button>
          </div>
        )}

        {partyError && (
          <p className="text-xs text-rose-400" role="alert">
            {partyError}
          </p>
        )}

        <div className="flex flex-wrap items-center justify-between gap-2 border-t border-zinc-800/80 pt-2 text-[11px]">
          <span className="text-zinc-400">
            {isLocalHost
              ? hostControlOnly
                ? 'Host mode: only you control playback'
                : 'Open mode: everyone can control playback'
              : hostControlOnly
                ? 'Playback controlled by the room host'
                : 'Open room: anyone can sync playback'}
          </span>
          {isLocalHost && (
            <button
              type="button"
              onClick={() => {
                const next = !hostControlOnly;
                setHostControlOnly(next);
                sendPartyAction({ type: 'party:host-control', hostControlOnly: next });
              }}
              className="rounded-lg border border-zinc-700 bg-zinc-950 px-2.5 py-1 text-[11px] font-semibold text-zinc-200 hover:bg-zinc-800"
            >
              {hostControlOnly ? 'Allow Guests to Control' : 'Lock to Host Only'}
            </button>
          )}
        </div>
        {syncNotice && <p className="text-xs text-zinc-400">{syncNotice}</p>}
      </section>

      {/* Main Mobile-First Layout: Video + Call Dock + Video Call Bubbles + Live Typing Chat All On Screen */}
      <div className="grid grid-cols-1 gap-4 lg:grid-cols-12 items-start">
        <section className="lg:col-span-8 space-y-3">
          {/* Unified Video + Call + Side Chat Cinema Wrapper (Goes Full Display with overlays intact!) */}
          <div
            ref={stageWrapperRef}
            className={
              isFullDisplay
                ? 'fixed inset-0 z-[125] h-[100dvh] w-screen bg-black flex flex-row overflow-hidden'
                : 'rounded-2xl border border-zinc-800 bg-zinc-900/90 overflow-hidden'
            }
          >
            {/* Primary Video Column */}
            <div
              className={
                isFullDisplay
                  ? 'relative flex-1 min-w-0 h-full bg-black flex flex-col justify-center overflow-hidden'
                  : 'w-full'
              }
            >
              <div
                onClick={() => {
                  if (isFullDisplay) {
                    if (hudVisible) {
                      setHudVisible(false);
                    } else {
                      scheduleHudAutoHide();
                    }
                  }
                }}
                className={
                  isFullDisplay
                    ? 'relative w-full h-full bg-black flex items-center justify-center'
                    : 'relative aspect-video w-full bg-black'
                }
              >
                {roomKind === 'video' ? (
                  <>
                    <RoomHlsBinder
                      videoRef={videoRef}
                      streamUrl={resolveMediaUrl(roomEmbedUrl)}
                      enabled={roomKind === 'video'}
                      dataSaver={lowDataParty}
                    />
                    <video
                      ref={videoRef}
                      key={roomEmbedUrl}
                      src={isHlsStreamUrl(resolveMediaUrl(roomEmbedUrl)) ? undefined : resolveMediaUrl(roomEmbedUrl)}
                      preload={lowDataParty ? 'metadata' : 'auto'}
                      controls={!isFullDisplay}
                      controlsList="nodownload"
                      playsInline
                      muted={movieMuted}
                      onClick={(e) => {
                        if (isFullDisplay) {
                          e.stopPropagation();
                          if (hudVisible) setHudVisible(false);
                          else scheduleHudAutoHide();
                        }
                      }}
                      onLoadedMetadata={(e) => {
                        setDurationSec(
                          Number.isFinite(e.currentTarget.duration) ? e.currentTarget.duration : 0
                        );
                        e.currentTarget.playbackRate = playbackRate;
                        if (pendingStateRef.current) {
                          const { isPlaying, currentTime } = pendingStateRef.current;
                          pendingStateRef.current = null;
                          applyVideoSyncFromServer(isPlaying, currentTime);
                        }
                      }}
                      onDurationChange={(e) => {
                        if (Number.isFinite(e.currentTarget.duration)) {
                          setDurationSec(e.currentTarget.duration);
                        }
                      }}
                      onPlay={(e) => {
                        setIsVideoPlaying(true);
                        emitVideoSync(true, e.currentTarget.currentTime);
                        if (isFullDisplayRef.current) scheduleHudAutoHide();
                      }}
                      onPause={(e) => {
                        setIsVideoPlaying(false);
                        setHudVisible(true);
                        window.speechSynthesis?.cancel();
                        emitVideoSync(false, e.currentTarget.currentTime);
                      }}
                      onSeeked={(e) => {
                        window.speechSynthesis?.cancel();
                        lastCueIdxRef.current = -1;
                        emitVideoSync(!e.currentTarget.paused, e.currentTarget.currentTime);
                      }}
                      onTimeUpdate={handleVideoTimeUpdate}
                      className={`h-full w-full ${fillCover ? 'object-cover' : 'object-contain'}`}
                    />

                    {activeSubtitle && selectedLang !== 'en' && (
                      <div
                        className={`pointer-events-none absolute inset-x-4 flex justify-center ${
                          isFullDisplay ? 'bottom-16' : 'bottom-12'
                        }`}
                      >
                        <div className="rounded-xl bg-black/85 px-3 py-1.5 text-center backdrop-blur-sm border border-zinc-700/60 max-w-lg">
                          <p className="text-xs sm:text-sm font-medium text-white">
                            {activeSubtitle.spokenText}
                          </p>
                        </div>
                      </div>
                    )}
                  </>
                ) : (
                  <div className="relative h-full w-full">
                    {!syncSupport.supported && (
                      <div className="pointer-events-none absolute inset-x-2 top-2 z-20 rounded-lg border border-amber-500/40 bg-black/85 px-2.5 py-1.5 text-[11px] text-amber-200 backdrop-blur-sm">
                        Cross-origin embed cannot auto-sync play/pause/seek. Voice, video call, and chat remain synced.
                      </div>
                    )}
                    <CleanCinemaFrame
                      embedUrl={roomEmbedUrl}
                      title={roomVideoTitle}
                      posterUrl={activeCatalogItem?.posterUrl}
                      dataSaver={lowDataParty}
                      compact
                      isFullDisplay={isFullDisplay}
                      controlsVisible={hudVisible}
                      fillCover={fillCover}
                      disableNativeOverlay
                      volumePercent={movieVolume}
                      muted={movieMuted}
                      onRevealControls={scheduleHudAutoHide}
                      onToggleFullDisplay={isFullDisplay ? exitFullDisplay : enterFullDisplay}
                    />
                  </div>
                )}

                {/* Normal Mode Corner Chat Overlay */}
                {!isFullDisplay && showChatOverlay && latestTwoMessages.length > 0 && (
                  <div className="pointer-events-none absolute left-3 top-3 flex flex-col gap-1 max-w-[75%]">
                    {latestTwoMessages.map((msg) => (
                      <div
                        key={`ov-${msg.id}`}
                        className="rounded-lg bg-black/70 px-2.5 py-1 text-[11px] text-white backdrop-blur-sm border border-white/10 truncate"
                      >
                        <span className="font-semibold mr-1.5" style={{ color: msg.senderColor }}>
                          {msg.peerId === myPeerId ? 'You' : msg.senderName}:
                        </span>
                        <span>{msg.text}</span>
                      </div>
                    ))}
                  </div>
                )}

                {/* Normal Mode Floating Full Display Trigger Button */}
                {!isFullDisplay && (
                  <button
                    type="button"
                    onClick={enterFullDisplay}
                    aria-label="Enter Full Display with Chat and Faces"
                    className="absolute right-2.5 top-2.5 z-20 inline-flex min-h-[38px] items-center gap-1.5 rounded-xl border border-white/25 bg-black/80 px-2.5 py-1 text-[11px] font-semibold text-white backdrop-blur-md hover:bg-rose-600 transition-colors"
                  >
                    <Maximize2 className="h-3.5 w-3.5" aria-hidden="true" />
                    <span>Full Display</span>
                  </button>
                )}

                {/* FULL DISPLAY CINEMA OVERLAYS (Edge-to-Edge Landscape + Hand-Zoomable Faces + Side SMS Icon + Video Options) */}
                {isFullDisplay && (
                  <>
                    {/* Always-visible Right-Side Floating SMS / Chat Icon in Full Display (works with HUD hidden, paused, or iframe streams!) */}
                    {!fullDisplayChatOpen && (
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          setUnreadFullDisplayCount(0);
                          setFullDisplayChatOpen(true);
                          window.setTimeout(() => fullChatInputRef.current?.focus(), 80);
                        }}
                        aria-label="Open Watch Party SMS Chat"
                        title="Open SMS Chat"
                        className="absolute right-3 top-1/2 -translate-y-1/2 z-[140] flex flex-col items-center justify-center gap-0.5 min-h-[54px] min-w-[50px] rounded-2xl border border-white/25 bg-black/75 px-2.5 py-2 text-white shadow-2xl backdrop-blur-md hover:border-rose-400 hover:bg-rose-600/90 active:scale-95 transition-all"
                      >
                        <MessageCircle className="h-5 w-5 text-rose-400" aria-hidden="true" />
                        <span className="text-[10px] font-semibold tracking-wide">SMS</span>
                        {unreadFullDisplayCount > 0 && (
                          <span className="font-mono-tabular absolute -top-1.5 -right-1.5 min-w-[20px] rounded-full bg-rose-500 px-1.5 py-0.5 text-[10px] font-bold text-white shadow">
                            {unreadFullDisplayCount > 99 ? '99+' : unreadFullDisplayCount}
                          </span>
                        )}
                      </button>
                    )}

                    {/* Transparent top tap strip + Quick Exit & Controls pills when HUD auto-hides so iframe embeds never trap user */}
                    {!hudVisible && (
                      <>
                        <div
                          onClick={(e) => {
                            e.stopPropagation();
                            scheduleHudAutoHide();
                          }}
                          aria-hidden="true"
                          className="absolute inset-x-0 top-0 h-11 z-[132]"
                        />
                        <div
                          onClick={(e) => e.stopPropagation()}
                          className="absolute left-3 top-3 z-[135] flex items-center gap-1.5"
                        >
                          <button
                            type="button"
                            onClick={exitFullDisplay}
                            aria-label="Exit Full Display"
                            className="inline-flex min-h-[36px] items-center gap-1 rounded-full border border-white/25 bg-black/75 px-3 py-1 text-[11px] font-semibold text-white backdrop-blur-md hover:bg-rose-600"
                          >
                            <Minimize2 className="h-3.5 w-3.5" aria-hidden="true" />
                            <span>Exit</span>
                          </button>
                          <button
                            type="button"
                            onClick={scheduleHudAutoHide}
                            aria-label="Show Watch Party controls"
                            className="inline-flex min-h-[36px] items-center gap-1 rounded-full border border-white/20 bg-black/70 px-2.5 py-1 text-[11px] font-semibold text-zinc-100 backdrop-blur-md hover:bg-zinc-800"
                          >
                            <SlidersHorizontal className="h-3.5 w-3.5" aria-hidden="true" />
                            <span>Controls</span>
                          </button>
                        </div>
                      </>
                    )}

                    {/* Auto-hiding Top Bar inside Full Display (Visible on tap or when paused) */}
                    {hudVisible && (
                      <div
                        onClick={(e) => e.stopPropagation()}
                        className="absolute inset-x-0 top-0 z-[135] flex flex-wrap items-center justify-between gap-2 bg-gradient-to-b from-black/90 via-black/60 to-transparent px-3 pt-2.5 pb-6"
                      >
                        <div className="flex flex-wrap items-center gap-1.5 min-w-0">
                          <button
                            type="button"
                            onClick={exitFullDisplay}
                            className="inline-flex min-h-[38px] items-center gap-1.5 rounded-xl border border-white/20 bg-black/70 px-2.5 py-1 text-xs font-semibold text-white backdrop-blur-md hover:bg-zinc-800 whitespace-nowrap"
                          >
                            <Minimize2 className="h-3.5 w-3.5" aria-hidden="true" />
                            <span>Exit</span>
                          </button>

                          <button
                            type="button"
                            onClick={() => {
                              setFullDisplayChatOpen((open) => !open);
                              window.setTimeout(() => fullChatInputRef.current?.focus(), 80);
                            }}
                            className={`relative inline-flex min-h-[38px] items-center gap-1.5 rounded-xl border px-2.5 py-1 text-xs font-semibold backdrop-blur-md transition-colors whitespace-nowrap ${
                              fullDisplayChatOpen
                                ? 'border-rose-500 bg-rose-600 text-white'
                                : 'border-white/20 bg-black/70 text-white hover:bg-zinc-800'
                            }`}
                          >
                            {fullDisplayChatOpen ? (
                              <PanelRightClose className="h-3.5 w-3.5" aria-hidden="true" />
                            ) : (
                              <PanelRightOpen className="h-3.5 w-3.5" aria-hidden="true" />
                            )}
                            <span>Chat</span>
                            {!fullDisplayChatOpen && unreadFullDisplayCount > 0 && (
                              <span className="font-mono-tabular rounded-full bg-rose-500 px-1.5 py-0.5 text-[10px] font-bold text-white">
                                {unreadFullDisplayCount}
                              </span>
                            )}
                          </button>

                          <button
                            type="button"
                            onClick={handleToggleMic}
                            className={`inline-flex min-h-[38px] items-center gap-1 rounded-xl border px-2.5 py-1 text-xs font-semibold whitespace-nowrap ${
                              micEnabled
                                ? 'border-emerald-500 bg-emerald-600 text-white'
                                : 'border-white/20 bg-black/70 text-zinc-100'
                            }`}
                          >
                            {micEnabled ? (
                              <Mic className="h-3.5 w-3.5" aria-hidden="true" />
                            ) : (
                              <MicOff className="h-3.5 w-3.5" aria-hidden="true" />
                            )}
                            <span className="hidden sm:inline">Voice</span>
                          </button>

                          <button
                            type="button"
                            onClick={handleToggleCam}
                            className={`inline-flex min-h-[38px] items-center gap-1 rounded-xl border px-2.5 py-1 text-xs font-semibold whitespace-nowrap ${
                              camEnabled
                                ? 'border-rose-500 bg-rose-600 text-white'
                                : 'border-white/20 bg-black/70 text-zinc-100'
                            }`}
                          >
                            {camEnabled ? (
                              <Video className="h-3.5 w-3.5" aria-hidden="true" />
                            ) : (
                              <VideoOff className="h-3.5 w-3.5" aria-hidden="true" />
                            )}
                            <span className="hidden sm:inline">Video Call</span>
                          </button>

                          <button
                            type="button"
                            onClick={() => setFillCover((f) => !f)}
                            className={`inline-flex min-h-[38px] items-center gap-1 rounded-xl border px-2.5 py-1 text-xs font-semibold whitespace-nowrap ${
                              fillCover
                                ? 'border-rose-500 bg-rose-600 text-white'
                                : 'border-white/20 bg-black/70 text-zinc-100 hover:bg-zinc-800'
                            }`}
                          >
                            <Expand className="h-3.5 w-3.5" aria-hidden="true" />
                            <span>{fillCover ? 'Fill ON' : 'Fill Screen'}</span>
                          </button>

                          <button
                            type="button"
                            onClick={() => setFullDisplayAudioOpen((a) => !a)}
                            className={`inline-flex min-h-[38px] items-center gap-1 rounded-xl border px-2.5 py-1 text-xs font-semibold whitespace-nowrap ${
                              fullDisplayAudioOpen
                                ? 'border-amber-400 bg-amber-500 text-zinc-950'
                                : 'border-white/20 bg-black/70 text-zinc-100 hover:bg-zinc-800'
                            }`}
                          >
                            <Volume2 className="h-3.5 w-3.5" aria-hidden="true" />
                            <span>Awaz</span>
                          </button>
                        </div>

                        <span className="hidden md:inline-block truncate max-w-xs rounded-xl bg-black/50 px-2.5 py-1 text-[11px] font-medium text-zinc-200">
                          {roomVideoTitle}
                        </span>
                      </div>
                    )}

                    {/* Floating Dual Audio Mixer Overlay inside Full Display */}
                    {fullDisplayAudioOpen && (
                      <div
                        onClick={(e) => e.stopPropagation()}
                        className="absolute left-3 top-14 z-[142] w-[min(88vw,310px)] rounded-2xl border border-white/20 bg-zinc-950/95 p-3 shadow-2xl space-y-2.5"
                      >
                        <div className="flex items-center justify-between gap-2">
                          <span className="text-xs font-bold text-white">Dual Audio Mixer</span>
                          <div className="flex items-center gap-1">
                            <button
                              type="button"
                              onClick={applyBaatModePreset}
                              className="rounded-lg border border-emerald-500/50 bg-emerald-950/70 px-2 py-1 text-[10px] font-bold text-emerald-200 hover:bg-emerald-700"
                            >
                              Baat Mode
                            </button>
                            <button
                              type="button"
                              onClick={applyMovieModePreset}
                              className="rounded-lg border border-rose-500/50 bg-rose-950/70 px-2 py-1 text-[10px] font-bold text-rose-200 hover:bg-rose-700"
                            >
                              Movie Mode
                            </button>
                          </div>
                        </div>

                        <div className="space-y-1">
                          <div className="flex items-center justify-between text-[11px] text-zinc-200">
                            <span className="font-semibold">🎬 Movie Awaz</span>
                            <span className="font-mono-tabular text-rose-300">
                              {movieMuted ? 'Muted' : `${movieVolume}%`}
                            </span>
                          </div>
                          <div className="flex items-center gap-2">
                            <button
                              type="button"
                              onClick={() => setMovieMuted((m) => !m)}
                              aria-label={movieMuted ? 'Unmute movie' : 'Mute movie'}
                              className="inline-flex h-7 w-7 items-center justify-center rounded-lg border border-zinc-700 bg-zinc-900 text-zinc-200"
                            >
                              {movieMuted || movieVolume === 0 ? (
                                <VolumeX className="h-3.5 w-3.5 text-zinc-400" aria-hidden="true" />
                              ) : (
                                <Volume2 className="h-3.5 w-3.5 text-rose-400" aria-hidden="true" />
                              )}
                            </button>
                            <input
                              type="range"
                              min={0}
                              max={100}
                              step={5}
                              value={movieMuted ? 0 : movieVolume}
                              onChange={(e) => {
                                userAdjustedMovieVolRef.current = true;
                                setMovieMuted(false);
                                setMovieVolume(Number(e.target.value));
                              }}
                              aria-label="Movie volume"
                              className="flex-1 accent-rose-500 cursor-pointer"
                            />
                          </div>
                        </div>

                        <div className="space-y-1">
                          <div className="flex items-center justify-between text-[11px] text-zinc-200">
                            <span className="font-semibold">🗣️ Group Call Awaz</span>
                            <span className="font-mono-tabular text-emerald-300">
                              {voiceMuteOutput ? 'Muted' : `${voiceVolume}%`}
                            </span>
                          </div>
                          <div className="flex items-center gap-2">
                            <button
                              type="button"
                              onClick={() => setVoiceMuteOutput((m) => !m)}
                              aria-label={voiceMuteOutput ? 'Unmute group call' : 'Mute group call'}
                              className="inline-flex h-7 w-7 items-center justify-center rounded-lg border border-zinc-700 bg-zinc-900 text-zinc-200"
                            >
                              {voiceMuteOutput || voiceVolume === 0 ? (
                                <VolumeX className="h-3.5 w-3.5 text-zinc-400" aria-hidden="true" />
                              ) : (
                                <Volume2 className="h-3.5 w-3.5 text-emerald-400" aria-hidden="true" />
                              )}
                            </button>
                            <input
                              type="range"
                              min={0}
                              max={150}
                              step={5}
                              value={voiceMuteOutput ? 0 : voiceVolume}
                              onChange={(e) => {
                                setVoiceMuteOutput(false);
                                setVoiceVolume(Number(e.target.value));
                              }}
                              aria-label="Group call volume"
                              className="flex-1 accent-emerald-500 cursor-pointer"
                            />
                          </div>
                        </div>
                      </div>
                    )}

                    {/* Hand-Draggable & Pinch-Zoomable Video Call Faces (ZERO preset S/M/L buttons — drag & pinch/corner-zoom directly by hand!) */}
                    <div
                      onClick={(e) => e.stopPropagation()}
                      onPointerDown={(e) => {
                        if ((e.target as HTMLElement).dataset.zoomHandle === 'true') return;
                        const rect = e.currentTarget.getBoundingClientRect();
                        const currentX = facePos?.x ?? rect.left;
                        const currentY = facePos?.y ?? rect.top;
                        faceDragRef.current = {
                          startX: e.clientX,
                          startY: e.clientY,
                          origX: currentX,
                          origY: currentY,
                          moved: false,
                        };
                        e.currentTarget.setPointerCapture(e.pointerId);
                      }}
                      onPointerMove={(e) => {
                        if (faceZoomRef.current) {
                          const dx = e.clientX - faceZoomRef.current.startX;
                          const dy = e.clientY - faceZoomRef.current.startY;
                          const delta = (dx + dy) / 140;
                          setFaceScale(
                            Math.max(0.55, Math.min(2.4, faceZoomRef.current.origScale + delta))
                          );
                          return;
                        }
                        if (!faceDragRef.current) return;
                        const dx = e.clientX - faceDragRef.current.startX;
                        const dy = e.clientY - faceDragRef.current.startY;
                        if (Math.abs(dx) > 3 || Math.abs(dy) > 3) {
                          faceDragRef.current.moved = true;
                        }
                        const maxW = window.innerWidth - 72;
                        const maxH = window.innerHeight - 64;
                        setFacePos({
                          x: Math.max(8, Math.min(maxW, faceDragRef.current.origX + dx)),
                          y: Math.max(8, Math.min(maxH, faceDragRef.current.origY + dy)),
                        });
                      }}
                      onPointerUp={() => {
                        faceDragRef.current = null;
                        faceZoomRef.current = null;
                      }}
                      onTouchStart={(e) => {
                        if (e.touches.length === 2) {
                          const dist = Math.hypot(
                            e.touches[0].clientX - e.touches[1].clientX,
                            e.touches[0].clientY - e.touches[1].clientY
                          );
                          pinchRef.current = { startDist: dist || 1, origScale: faceScale };
                          faceDragRef.current = null;
                        }
                      }}
                      onTouchMove={(e) => {
                        if (e.touches.length === 2 && pinchRef.current) {
                          const dist = Math.hypot(
                            e.touches[0].clientX - e.touches[1].clientX,
                            e.touches[0].clientY - e.touches[1].clientY
                          );
                          const ratio = dist / pinchRef.current.startDist;
                          setFaceScale(
                            Math.max(0.55, Math.min(2.4, pinchRef.current.origScale * ratio))
                          );
                        }
                      }}
                      onTouchEnd={(e) => {
                        if (e.touches.length < 2) {
                          pinchRef.current = null;
                        }
                      }}
                      style={
                        facePos
                          ? { left: `${facePos.x}px`, top: `${facePos.y}px` }
                          : { right: '12px', top: '54px' }
                      }
                      title="Drag to move · Pinch or drag corner to zoom face size"
                      className="fixed z-[138] touch-none select-none cursor-grab active:cursor-grabbing flex flex-wrap gap-1.5 max-w-[90vw]"
                    >
                      {members.map((member, idx) => {
                        const isMe = member.peerId === myPeerId;
                        const stream = isMe
                          ? localPreviewStream
                          : remoteStreams[member.peerId] ?? null;
                        const hasVideoTrack = Boolean(
                          stream && stream.getVideoTracks().some((t) => t.readyState === 'live')
                        );
                        const tileW = Math.round(92 * faceScale);
                        const tileH = Math.round(74 * faceScale);

                        return (
                          <div key={`fd-wrap-${member.peerId}`} className="relative">
                            <CallParticipantTile
                              member={member}
                              isMe={isMe}
                              stream={stream}
                              hasVideoTrack={hasVideoTrack}
                              muted={isMe || voiceMuteOutput || voiceVolume === 0}
                              voiceVolume={voiceVolume}
                              customWidth={tileW}
                              customHeight={tileH}
                            />
                            {/* Bottom-right corner resize grip on the last visible face tile */}
                            {idx === members.length - 1 && (
                              <div
                                data-zoom-handle="true"
                                onPointerDown={(e) => {
                                  e.stopPropagation();
                                  faceZoomRef.current = {
                                    startX: e.clientX,
                                    startY: e.clientY,
                                    origScale: faceScale,
                                  };
                                  (e.currentTarget.parentElement?.parentElement as HTMLElement | null)?.setPointerCapture?.(
                                    e.pointerId
                                  );
                                }}
                                aria-label="Drag to resize video call face"
                                className="absolute -right-1 -bottom-1 z-10 flex h-6 w-6 items-center justify-center rounded-full border border-white/30 bg-black/80 text-[10px] font-bold text-white shadow cursor-nwse-resize"
                              >
                                ↘
                              </div>
                            )}
                          </div>
                        );
                      })}
                    </div>

                    {/* On-Screen Incoming SMS / Chat Popups inside Full Display (tap to reply!) */}
                    {!fullDisplayChatOpen && toastMessages.length > 0 && (
                      <div
                        onClick={(e) => e.stopPropagation()}
                        className="absolute bottom-14 left-3 z-[136] flex flex-col gap-1.5 max-w-[75%] sm:max-w-sm"
                      >
                        {toastMessages.map((msg) => (
                          <button
                            key={`toast-${msg.id}`}
                            type="button"
                            onClick={() => {
                              setUnreadFullDisplayCount(0);
                              setFullDisplayChatOpen(true);
                              window.setTimeout(() => fullChatInputRef.current?.focus(), 80);
                            }}
                            className="text-left rounded-xl border border-white/15 bg-black/80 px-3 py-2 text-xs text-white backdrop-blur-md shadow-lg hover:border-rose-500/60 transition-colors"
                          >
                            <span
                              className="font-semibold mr-1.5"
                              style={{ color: msg.senderColor }}
                            >
                              {msg.peerId === myPeerId ? 'You' : msg.senderName}:
                            </span>
                            <span className="break-words">{msg.text}</span>
                            <span className="ml-2 text-[10px] text-rose-400 font-medium">
                              Reply
                            </span>
                          </button>
                        ))}
                      </div>
                    )}

                    {/* Auto-Hiding Bottom Video Options Bar inside Full Display */}
                    {hudVisible && roomKind === 'video' && (
                      <div
                        onClick={(e) => e.stopPropagation()}
                        className="absolute inset-x-0 bottom-0 z-[135] bg-gradient-to-t from-black/95 via-black/75 to-transparent px-3 pb-2.5 pt-6 space-y-1.5"
                      >
                        <div className="flex items-center gap-2">
                          <button
                            type="button"
                            onClick={handleTogglePlayPause}
                            aria-label={isVideoPlaying ? 'Pause' : 'Play'}
                            className="inline-flex min-h-[38px] min-w-[38px] items-center justify-center rounded-xl bg-rose-600 text-white hover:bg-rose-500 shrink-0"
                          >
                            {isVideoPlaying ? (
                              <Pause className="h-4 w-4" aria-hidden="true" />
                            ) : (
                              <Play className="h-4 w-4 fill-current" aria-hidden="true" />
                            )}
                          </button>

                          <button
                            type="button"
                            onClick={() => handleSeekRelative(-10)}
                            aria-label="Back 10 seconds"
                            className="inline-flex min-h-[36px] min-w-[36px] items-center justify-center rounded-lg bg-zinc-900/80 text-zinc-200 hover:bg-zinc-800 shrink-0"
                          >
                            <RotateCcw className="h-3.5 w-3.5" aria-hidden="true" />
                          </button>

                          <button
                            type="button"
                            onClick={() => handleSeekRelative(10)}
                            aria-label="Forward 10 seconds"
                            className="inline-flex min-h-[36px] min-w-[36px] items-center justify-center rounded-lg bg-zinc-900/80 text-zinc-200 hover:bg-zinc-800 shrink-0"
                          >
                            <RotateCw className="h-3.5 w-3.5" aria-hidden="true" />
                          </button>

                          <input
                            type="range"
                            min={0}
                            max={durationSec || 100}
                            step={0.5}
                            value={Math.min(currentTimeSec, durationSec || 100)}
                            onChange={(e) => handleScrubVideo(Number(e.target.value))}
                            aria-label="Movie timeline"
                            className="flex-1 accent-rose-500 cursor-pointer"
                          />

                          <span className="font-mono-tabular text-[11px] text-zinc-300 whitespace-nowrap shrink-0">
                            {formatClockTime(currentTimeSec)} / {formatClockTime(durationSec)}
                          </span>

                          <button
                            type="button"
                            onClick={handleCyclePlaybackRate}
                            title="Playback speed"
                            className="min-h-[36px] rounded-lg bg-zinc-900/80 px-2 text-[11px] font-mono-tabular font-semibold text-zinc-200 hover:bg-zinc-800 shrink-0"
                          >
                            {playbackRate}x
                          </button>

                          <select
                            aria-label="Movie audio language"
                            value={selectedLang}
                            onChange={(e) => handleSelectPartyLanguage(e.target.value)}
                            className="min-h-[36px] rounded-lg border border-zinc-700 bg-zinc-900/90 px-2 text-[11px] font-medium text-white focus:outline-none"
                          >
                            {WATCH_LANGUAGES.map((l) => (
                              <option key={`fd-lang-${l.code}`} value={l.code}>
                                {l.label}
                              </option>
                            ))}
                          </select>

                          <button
                            type="button"
                            onClick={() => setMovieMuted((m) => !m)}
                            aria-label={movieMuted ? 'Unmute movie' : 'Mute movie'}
                            className="inline-flex min-h-[36px] min-w-[36px] items-center justify-center rounded-lg bg-zinc-900/80 text-zinc-200 hover:bg-zinc-800 shrink-0"
                          >
                            {movieMuted ? (
                              <VolumeX className="h-4 w-4 text-zinc-400" aria-hidden="true" />
                            ) : (
                              <Volume2 className="h-4 w-4 text-white" aria-hidden="true" />
                            )}
                          </button>
                        </div>
                      </div>
                    )}
                  </>
                )}
              </div>

              {/* 1-Row Quick Call & Movie Controls Dock (Visible right below video in normal mode) */}
              {!isFullDisplay && (
                <>
                  <div className="flex flex-wrap items-center justify-between gap-2 border-t border-zinc-800 bg-zinc-950/90 px-3 py-2.5">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <button
                        type="button"
                        onClick={handleToggleMic}
                        className={`inline-flex min-h-[40px] items-center gap-1.5 rounded-xl border px-3 py-1.5 text-xs font-semibold transition-colors whitespace-nowrap ${
                          micEnabled
                            ? 'border-emerald-400 bg-emerald-600 text-white shadow-sm'
                            : 'border-emerald-500/40 bg-emerald-950/50 text-emerald-200 hover:bg-emerald-600 hover:text-white'
                        }`}
                      >
                        {micEnabled ? (
                          <Mic className="h-3.5 w-3.5" aria-hidden="true" />
                        ) : (
                          <MicOff className="h-3.5 w-3.5" aria-hidden="true" />
                        )}
                        <span>{micEnabled ? 'Voice ON' : 'Voice Call'}</span>
                      </button>

                      <button
                        type="button"
                        onClick={handleToggleCam}
                        className={`inline-flex min-h-[40px] items-center gap-1.5 rounded-xl border px-3 py-1.5 text-xs font-semibold transition-colors whitespace-nowrap ${
                          camEnabled
                            ? 'border-sky-400 bg-sky-600 text-white shadow-sm'
                            : 'border-sky-500/40 bg-sky-950/50 text-sky-200 hover:bg-sky-600 hover:text-white'
                        }`}
                      >
                        {camEnabled ? (
                          <Video className="h-3.5 w-3.5" aria-hidden="true" />
                        ) : (
                          <VideoOff className="h-3.5 w-3.5" aria-hidden="true" />
                        )}
                        <span>{camEnabled ? 'Cam ON' : 'Video Call'}</span>
                      </button>

                      <button
                        type="button"
                        onClick={() => setVoiceMuteOutput((m) => !m)}
                        aria-label="Toggle incoming call sound"
                        className="inline-flex min-h-[40px] min-w-[40px] items-center justify-center rounded-xl border border-zinc-700 bg-zinc-900 text-zinc-300 hover:bg-zinc-800"
                      >
                        {voiceMuteOutput ? (
                          <VolumeX className="h-4 w-4 text-zinc-500" aria-hidden="true" />
                        ) : (
                          <Volume2 className="h-4 w-4 text-emerald-400" aria-hidden="true" />
                        )}
                      </button>
                    </div>

                    <div className="flex flex-wrap items-center gap-1.5">
                      <button
                        type="button"
                        onClick={enterFullDisplay}
                        className="inline-flex min-h-[38px] items-center gap-1.5 rounded-lg border border-rose-500/40 bg-rose-950/40 px-2.5 text-[11px] font-semibold text-rose-200 hover:bg-rose-900/50 whitespace-nowrap"
                      >
                        <Maximize2 className="h-3.5 w-3.5" aria-hidden="true" />
                        <span>Full Display</span>
                      </button>

                      <button
                        type="button"
                        onClick={() => setShowChatOverlay((v) => !v)}
                        className={`min-h-[38px] rounded-lg border px-2.5 text-[11px] font-medium whitespace-nowrap ${
                          showChatOverlay
                            ? 'border-zinc-600 bg-zinc-800 text-white'
                            : 'border-zinc-800 bg-zinc-950 text-zinc-400'
                        }`}
                      >
                        Overlay
                      </button>

                      <button
                        type="button"
                        onClick={() => setShowMediaOptions((v) => !v)}
                        className="inline-flex min-h-[38px] items-center gap-1.5 rounded-lg border border-zinc-700 bg-zinc-900 px-2.5 text-[11px] font-medium text-zinc-200 hover:bg-zinc-800 whitespace-nowrap"
                      >
                        <Upload className="h-3.5 w-3.5 text-rose-400" aria-hidden="true" />
                        <span>Upload / Link</span>
                      </button>
                    </div>
                  </div>

                  {/* Dual Audio Mixer Bar: Separate Movie Awaz (0-100%) + Group Call Voice Awaz (0-150%) */}
                  <div className="border-t border-zinc-800/90 bg-zinc-950/95 px-3 py-2.5 space-y-2">
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                      {/* 1. Movie Sound Slider */}
                      <div className="flex items-center gap-2 rounded-xl border border-zinc-800 bg-zinc-900/75 px-2.5 py-1.5">
                        <button
                          type="button"
                          onClick={() => setMovieMuted((m) => !m)}
                          aria-label={movieMuted ? 'Unmute movie' : 'Mute movie'}
                          className="inline-flex h-8 w-8 items-center justify-center rounded-lg bg-zinc-950 text-zinc-200 shrink-0"
                        >
                          {movieMuted || movieVolume === 0 ? (
                            <VolumeX className="h-3.5 w-3.5 text-zinc-500" aria-hidden="true" />
                          ) : (
                            <Volume2 className="h-3.5 w-3.5 text-rose-400" aria-hidden="true" />
                          )}
                        </button>
                        <div className="flex-1 min-w-0">
                          <div className="flex items-center justify-between text-[10px] font-semibold text-zinc-200 mb-0.5">
                            <span>🎬 Movie Awaz</span>
                            <span className="font-mono-tabular text-rose-300">
                              {movieMuted ? '0%' : `${movieVolume}%`}
                            </span>
                          </div>
                          <input
                            type="range"
                            min={0}
                            max={100}
                            step={5}
                            value={movieMuted ? 0 : movieVolume}
                            onChange={(e) => {
                              userAdjustedMovieVolRef.current = true;
                              setMovieMuted(false);
                              setMovieVolume(Number(e.target.value));
                            }}
                            aria-label="Movie volume"
                            className="w-full h-1.5 accent-rose-500 cursor-pointer"
                          />
                        </div>
                      </div>

                      {/* 2. Group Voice Call Sound Slider (Up to 150% Boost) */}
                      <div className="flex items-center gap-2 rounded-xl border border-zinc-800 bg-zinc-900/75 px-2.5 py-1.5">
                        <button
                          type="button"
                          onClick={() => setVoiceMuteOutput((m) => !m)}
                          aria-label={voiceMuteOutput ? 'Unmute group call voice' : 'Mute group call voice'}
                          className="inline-flex h-8 w-8 items-center justify-center rounded-lg bg-zinc-950 text-zinc-200 shrink-0"
                        >
                          {voiceMuteOutput || voiceVolume === 0 ? (
                            <VolumeX className="h-3.5 w-3.5 text-zinc-500" aria-hidden="true" />
                          ) : (
                            <Volume2 className="h-3.5 w-3.5 text-emerald-400" aria-hidden="true" />
                          )}
                        </button>
                        <div className="flex-1 min-w-0">
                          <div className="flex items-center justify-between text-[10px] font-semibold text-zinc-200 mb-0.5">
                            <span>🗣️ Group Call Awaz</span>
                            <span className="font-mono-tabular text-emerald-300">
                              {voiceMuteOutput ? '0%' : `${voiceVolume}%`}
                            </span>
                          </div>
                          <input
                            type="range"
                            min={0}
                            max={150}
                            step={5}
                            value={voiceMuteOutput ? 0 : voiceVolume}
                            onChange={(e) => {
                              setVoiceMuteOutput(false);
                              setVoiceVolume(Number(e.target.value));
                            }}
                            aria-label="Group call volume"
                            className="w-full h-1.5 accent-emerald-500 cursor-pointer"
                          />
                        </div>
                      </div>
                    </div>

                    {/* 1-Tap Quick Audio Presets */}
                    <div className="flex flex-wrap items-center gap-1.5">
                      <button
                        type="button"
                        onClick={applyBaatModePreset}
                        className="inline-flex min-h-[30px] items-center gap-1 rounded-lg border border-emerald-500/40 bg-emerald-950/40 px-2.5 text-[11px] font-semibold text-emerald-200 hover:bg-emerald-800/50"
                      >
                        <span>💬 Baat Mode (Movie 15% · Call 130%)</span>
                      </button>
                      <button
                        type="button"
                        onClick={applyMovieModePreset}
                        className="inline-flex min-h-[30px] items-center gap-1 rounded-lg border border-rose-500/40 bg-rose-950/40 px-2.5 text-[11px] font-semibold text-rose-200 hover:bg-rose-800/50"
                      >
                        <span>🎬 Movie Mode (Movie 100% · Call 65%)</span>
                      </button>
                    </div>
                  </div>

                  {/* Collapsible Movie Switcher, Upload Video from Phone/PC, Direct Link / Iframe Paste & Dubbing Language */}
                  {showMediaOptions && (
                    <div className="border-t border-zinc-800 bg-zinc-950/70 p-3.5 space-y-3.5">
                      <div className="flex flex-col sm:flex-row sm:items-center gap-2">
                        <span className="inline-flex items-center gap-1.5 text-xs font-medium text-zinc-300 shrink-0">
                          <Film className="h-3.5 w-3.5 text-rose-400" aria-hidden="true" />
                          <span>Catalog &amp; Hindi Dub:</span>
                        </span>
                        <select
                          aria-label="Choose movie for Watch Party"
                          value={roomVideoId}
                          onChange={(e) => handleRoomMovieSwitch(e.target.value)}
                          className="min-h-[38px] flex-1 rounded-xl border border-zinc-800 bg-zinc-900 px-3 text-xs text-zinc-100 focus:border-rose-500 focus:outline-none"
                        >
                          {catalogVideos.map((v) => (
                            <option key={v.id} value={v.id}>
                              {v.title} ({v.year})
                              {v.servers.some((s) => s.kind === 'video') ? ' · Sync Ready' : ''}
                            </option>
                          ))}
                        </select>
                      </div>

                      {/* Upload Video File directly from Phone/PC so everyone in the room watches it together */}
                      <div className="rounded-xl border border-zinc-800 bg-zinc-900/70 p-3 flex flex-wrap items-center justify-between gap-2.5">
                        <div className="min-w-0">
                          <p className="text-xs font-semibold text-zinc-200">
                            Upload Video from Phone / PC
                          </p>
                          <p className="text-[11px] text-zinc-400">
                            Uploads up to 180 MB so everyone in room {activeRoomId} watches together.
                          </p>
                        </div>
                        <label className="inline-flex min-h-[38px] cursor-pointer items-center gap-2 rounded-xl bg-emerald-600 px-3.5 py-1.5 text-xs font-semibold text-white hover:bg-emerald-500 whitespace-nowrap shrink-0">
                          {uploadPct !== null ? (
                            <>
                              <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
                              <span>Uploading {uploadPct}%</span>
                            </>
                          ) : (
                            <>
                              <Upload className="h-3.5 w-3.5" aria-hidden="true" />
                              <span>Choose Video</span>
                            </>
                          )}
                          <input
                            type="file"
                            accept="video/mp4,video/webm,video/quicktime,video/*"
                            disabled={uploadPct !== null}
                            onChange={(e) => {
                              const file = e.target.files?.[0];
                              e.target.value = '';
                              handleUploadPartyVideo(file);
                            }}
                            className="sr-only"
                          />
                        </label>
                      </div>

                      {uploadError && (
                        <p className="text-[11px] text-rose-400" role="alert">
                          {uploadError}
                        </p>
                      )}

                      {/* Paste Direct Video URL (.mp4/.webm) or <iframe> Link */}
                      <form
                        onSubmit={handleCustomLinkSubmit}
                        className="rounded-xl border border-zinc-800 bg-zinc-900/70 p-3 space-y-2"
                      >
                        <div className="flex items-center justify-between gap-2">
                          <span className="text-xs font-semibold text-zinc-200 inline-flex items-center gap-1.5">
                            <Link2 className="h-3.5 w-3.5 text-rose-400" aria-hidden="true" />
                            <span>Paste Direct MP4 Link, Stream URL or &lt;iframe&gt;</span>
                          </span>
                          <span className="text-[10px] text-emerald-400">
                            Direct MP4 = 0 ads &amp; 0 logos
                          </span>
                        </div>

                        <div className="grid grid-cols-1 sm:grid-cols-12 gap-2">
                          <input
                            type="text"
                            value={customTitleInput}
                            onChange={(e) => setCustomTitleInput(e.target.value)}
                            placeholder="Title (optional)"
                            aria-label="Custom stream title"
                            className="sm:col-span-3 min-h-[38px] rounded-xl border border-zinc-800 bg-zinc-950 px-3 text-xs text-zinc-100 placeholder:text-zinc-500 focus:border-rose-500 focus:outline-none"
                          />
                          <input
                            type="text"
                            value={customLinkInput}
                            onChange={(e) => setCustomLinkInput(e.target.value)}
                            placeholder="https://.../movie.mp4 or <iframe src='...'></iframe>"
                            aria-label="Direct video URL or iframe code"
                            className="sm:col-span-6 min-h-[38px] rounded-xl border border-zinc-800 bg-zinc-950 px-3 text-xs text-zinc-100 placeholder:text-zinc-500 focus:border-rose-500 focus:outline-none"
                          />
                          <button
                            type="submit"
                            className="sm:col-span-3 min-h-[38px] rounded-xl bg-rose-600 px-3 text-xs font-semibold text-white hover:bg-rose-500 transition-colors whitespace-nowrap"
                          >
                            Play Together
                          </button>
                        </div>

                        {customLinkError && (
                          <p className="text-[11px] text-rose-400" role="alert">
                            {customLinkError}
                          </p>
                        )}
                      </form>

                      {roomKind === 'video' && (
                        <div className="space-y-1.5">
                          <div className="flex items-center justify-between text-[11px] text-zinc-400">
                            <span className="inline-flex items-center gap-1">
                              <Languages className="h-3.5 w-3.5 text-rose-400" aria-hidden="true" />
                              <span>Your Audio Language:</span>
                            </span>
                            {translatingLang && <span>Translating...</span>}
                          </div>
                          <div className="flex flex-wrap gap-1.5">
                            {WATCH_LANGUAGES.map((lang) => (
                              <button
                                key={lang.code}
                                type="button"
                                disabled={Boolean(translatingLang)}
                                onClick={() => handleSelectPartyLanguage(lang.code)}
                                className={`min-h-[34px] rounded-lg border px-2.5 py-1 text-[11px] font-medium whitespace-nowrap ${
                                  selectedLang === lang.code
                                    ? 'border-rose-500 bg-rose-600 text-white'
                                    : 'border-zinc-800 bg-zinc-900 text-zinc-300'
                                }`}
                              >
                                {lang.label}
                              </button>
                            ))}
                          </div>
                        </div>
                      )}
                    </div>
                  )}
                </>
              )}
            </div>

            {/* Right-Side Live Chat Panel INSIDE Full Display (Movie keeps playing on left!) */}
            {isFullDisplay && fullDisplayChatOpen && (
              <aside className="w-[min(74vw,300px)] sm:w-80 h-full shrink-0 border-l border-zinc-800 bg-zinc-950/95 backdrop-blur-md flex flex-col z-[140]">
                <div className="flex items-center justify-between gap-2 border-b border-zinc-800 px-3 py-2.5">
                  <div className="flex items-center gap-1.5 min-w-0">
                    <MessageCircle className="h-4 w-4 text-rose-400 shrink-0" aria-hidden="true" />
                    <span className="text-xs font-semibold text-white truncate">
                      Chat ({members.length}/10)
                    </span>
                  </div>
                  <button
                    type="button"
                    onClick={() => setFullDisplayChatOpen(false)}
                    aria-label="Hide side chat"
                    className="inline-flex min-h-[34px] min-w-[34px] items-center justify-center rounded-lg border border-zinc-800 bg-zinc-900 text-zinc-300 hover:bg-zinc-800"
                  >
                    <PanelRightClose className="h-4 w-4" aria-hidden="true" />
                  </button>
                </div>

                <div className="flex-1 overflow-y-auto p-2.5 space-y-2">
                  {messages.length === 0 ? (
                    <p className="text-center text-[11px] text-zinc-500 pt-4">
                      Send a message while watching together!
                    </p>
                  ) : (
                    messages.map((m) => {
                      const isMine = m.peerId === myPeerId;
                      return (
                        <div
                          key={`fd-msg-${m.id}`}
                          className={`flex flex-col ${isMine ? 'items-end' : 'items-start'}`}
                        >
                          <span
                            className="text-[10px] font-medium mb-0.5"
                            style={{ color: m.senderColor }}
                          >
                            {isMine ? 'You' : m.senderName}
                          </span>
                          <div
                            className={`max-w-[90%] rounded-2xl px-2.5 py-1.5 text-xs leading-snug break-words ${
                              isMine
                                ? 'bg-rose-600 text-white rounded-br-sm'
                                : 'bg-zinc-800 text-zinc-100 rounded-bl-sm'
                            }`}
                          >
                            {m.text}
                          </div>
                        </div>
                      );
                    })
                  )}
                  <div ref={fullChatBottomRef} />
                </div>

                {typingList.length > 0 && (
                  <p className="px-3 pb-1 text-[10px] text-zinc-400 truncate">
                    {typingList.join(', ')} typing...
                  </p>
                )}

                <div className="border-t border-zinc-800 p-2 space-y-1.5 bg-zinc-950">
                  <div className="flex items-center gap-1">
                    {['❤️', '😂', '🔥', '👏', '😮'].map((emoji) => (
                      <button
                        key={`fd-em-${emoji}`}
                        type="button"
                        onClick={() => handleSendChat(undefined, emoji)}
                        className="min-h-[30px] flex-1 rounded-lg border border-zinc-800 bg-zinc-900 text-xs hover:bg-zinc-800"
                      >
                        {emoji}
                      </button>
                    ))}
                  </div>

                  <form onSubmit={(e) => handleSendChat(e)} className="flex items-center gap-1.5">
                    <input
                      ref={fullChatInputRef}
                      type="text"
                      value={chatInput}
                      onChange={(e) => handleChatInputChange(e.target.value)}
                      placeholder="Message..."
                      aria-label="Type message in full display"
                      className="flex-1 min-w-0 min-h-[38px] rounded-xl border border-zinc-800 bg-zinc-900 px-2.5 text-xs text-zinc-100 placeholder:text-zinc-500 focus:border-rose-500 focus:outline-none"
                    />
                    <button
                      type="submit"
                      disabled={!chatInput.trim() || connState !== 'connected'}
                      aria-label="Send message"
                      className="inline-flex min-h-[38px] min-w-[38px] items-center justify-center rounded-xl bg-rose-600 text-white hover:bg-rose-500 disabled:opacity-40 shrink-0"
                    >
                      <Send className="h-3.5 w-3.5" aria-hidden="true" />
                    </button>
                  </form>
                </div>
              </aside>
            )}
          </div>

          {/* Live Video & Voice Call Strip (Shown below player in normal mode; moves inside Full Display overlay when fullscreen!) */}
          {!isFullDisplay && (
            <div className="flex gap-2.5 overflow-x-auto pb-1">
              {members.map((member) => {
                const isMe = member.peerId === myPeerId;
                const stream = isMe ? localPreviewStream : remoteStreams[member.peerId] ?? null;
                const hasVideoTrack = Boolean(
                  stream && stream.getVideoTracks().some((t) => t.readyState === 'live')
                );

                return (
                  <CallParticipantTile
                    key={member.peerId}
                    member={member}
                    isMe={isMe}
                    stream={stream}
                    hasVideoTrack={hasVideoTrack}
                    muted={isMe || voiceMuteOutput || voiceVolume === 0}
                    voiceVolume={voiceVolume}
                    size="md"
                  />
                );
              })}
            </div>
          )}
        </section>

        {/* Live Typing Chat — Directly visible right below Call Strip on phones & side-by-side on desktop */}
        <aside className="lg:col-span-4 rounded-2xl border border-zinc-800 bg-zinc-900/85 flex flex-col h-[270px] sm:h-[320px] lg:h-[560px] overflow-hidden">
          <div className="flex items-center justify-between gap-2 border-b border-zinc-800 px-4 py-2.5">
            <div className="flex items-center gap-2">
              <MessageCircle className="h-4 w-4 text-rose-400" aria-hidden="true" />
              <h2 className="text-xs sm:text-sm font-semibold text-white">Live Group Chat</h2>
            </div>
            <span className="font-mono-tabular text-[11px] text-zinc-400">
              {members.length}/10 online
            </span>
          </div>

          <div className="flex-1 overflow-y-auto p-3 space-y-2.5">
            {messages.length === 0 ? (
              <div className="text-center text-xs text-zinc-500 pt-4 space-y-1">
                <p>Tap WhatsApp above to invite friends or GF/BF.</p>
                <p>Use Full Display for side chat, message popups &amp; call faces!</p>
              </div>
            ) : (
              messages.map((m) => {
                const isMine = m.peerId === myPeerId;
                return (
                  <div
                    key={m.id}
                    className={`flex flex-col ${isMine ? 'items-end' : 'items-start'}`}
                  >
                    <span
                      className="text-[10px] font-medium mb-0.5"
                      style={{ color: m.senderColor }}
                    >
                      {isMine ? 'You' : m.senderName}
                    </span>
                    <div
                      className={`max-w-[85%] rounded-2xl px-3 py-1.5 text-xs leading-relaxed ${
                        isMine
                          ? 'bg-rose-600 text-white rounded-br-sm'
                          : 'bg-zinc-800 text-zinc-100 rounded-bl-sm'
                      }`}
                    >
                      {m.text}
                    </div>
                  </div>
                );
              })
            )}
            <div ref={chatBottomRef} />
          </div>

          {typingList.length > 0 && (
            <p className="px-3 pb-1 text-[11px] text-zinc-400">
              {typingList.join(', ')} typing...
            </p>
          )}

          <div className="border-t border-zinc-800 p-2.5 space-y-2 bg-zinc-950/70">
            <div className="flex items-center gap-1">
              {['❤️', '😂', '🔥', '👏', '😮'].map((emoji) => (
                <button
                  key={emoji}
                  type="button"
                  onClick={() => handleSendChat(undefined, emoji)}
                  className="min-h-[32px] flex-1 rounded-lg border border-zinc-800 bg-zinc-900 text-sm hover:bg-zinc-800 transition-colors"
                >
                  {emoji}
                </button>
              ))}
            </div>

            <form onSubmit={(e) => handleSendChat(e)} className="flex items-center gap-2">
              <input
                type="text"
                value={chatInput}
                onChange={(e) => handleChatInputChange(e.target.value)}
                placeholder="Type a message..."
                aria-label="Type a chat message"
                className="flex-1 min-h-[42px] rounded-xl border border-zinc-800 bg-zinc-900 px-3 text-xs text-zinc-100 placeholder:text-zinc-500 focus:border-rose-500 focus:outline-none"
              />
              <button
                type="submit"
                disabled={!chatInput.trim() || connState !== 'connected'}
                aria-label="Send message"
                className="inline-flex min-h-[42px] min-w-[42px] items-center justify-center rounded-xl bg-rose-600 text-white hover:bg-rose-500 disabled:opacity-40 transition-colors shrink-0"
              >
                <Send className="h-4 w-4" aria-hidden="true" />
              </button>
            </form>
          </div>
        </aside>
      </div>
    </div>
  );
}

function CallParticipantTile({
  member,
  isMe,
  stream,
  hasVideoTrack,
  muted,
  voiceVolume = 100,
  size = 'md',
  customWidth,
  customHeight,
}: {
  member: PartyMember;
  isMe: boolean;
  stream: MediaStream | null;
  hasVideoTrack: boolean;
  muted: boolean;
  voiceVolume?: number;
  size?: 'sm' | 'md' | 'lg';
  customWidth?: number;
  customHeight?: number;
}) {
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const audioCtxRef = useRef<AudioContext | null>(null);
  const gainNodeRef = useRef<GainNode | null>(null);

  useEffect(() => {
    if (videoRef.current) {
      videoRef.current.srcObject = stream;
      if (stream) {
        void videoRef.current.play().catch(() => {});
      }
    }
    const audioEl = audioRef.current;
    if (audioEl) {
      audioEl.srcObject = stream;
      if (stream && !muted) {
        void audioEl.play().catch(() => {});
      }
    }
  }, [stream, muted]);

  useEffect(() => {
    const audioEl = audioRef.current;
    const clampedVol = Math.max(0, Math.min(1.5, voiceVolume / 100));
    const hasAudioTrack = Boolean(stream && stream.getAudioTracks().length > 0);

    if (muted || !hasAudioTrack || clampedVol <= 1) {
      if (gainNodeRef.current) {
        try {
          gainNodeRef.current.disconnect();
        } catch {
          // Ignore disconnect errors
        }
        gainNodeRef.current = null;
      }
      if (audioCtxRef.current) {
        void audioCtxRef.current.close().catch(() => {});
        audioCtxRef.current = null;
      }
      if (audioEl) {
        audioEl.muted = muted || clampedVol === 0;
        audioEl.volume = Math.max(0, Math.min(1, clampedVol));
      }
      return;
    }

    // > 100% call voice boost via Web Audio GainNode
    const AudioCtx =
      typeof window !== 'undefined'
        ? (window.AudioContext ||
            (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext)
        : undefined;
    if (!AudioCtx || !stream) {
      if (audioEl) {
        audioEl.muted = false;
        audioEl.volume = 1;
      }
      return;
    }

    try {
      if (!audioCtxRef.current) {
        const ctx = new AudioCtx();
        const src = ctx.createMediaStreamSource(stream);
        const gain = ctx.createGain();
        src.connect(gain);
        gain.connect(ctx.destination);
        audioCtxRef.current = ctx;
        gainNodeRef.current = gain;
      }
      if (audioCtxRef.current.state === 'suspended') {
        void audioCtxRef.current.resume().catch(() => {});
      }
      if (gainNodeRef.current) {
        gainNodeRef.current.gain.value = clampedVol;
      }
      if (audioEl) {
        audioEl.muted = true;
      }
    } catch {
      if (audioEl) {
        audioEl.muted = false;
        audioEl.volume = 1;
      }
    }
  }, [stream, muted, voiceVolume]);

  useEffect(() => {
    return () => {
      if (audioCtxRef.current) {
        void audioCtxRef.current.close().catch(() => {});
        audioCtxRef.current = null;
        gainNodeRef.current = null;
      }
    };
  }, []);

  const sizeClass =
    customWidth && customHeight
      ? ''
      : size === 'sm'
      ? 'w-16 h-12 sm:w-20 sm:h-16'
      : size === 'lg'
      ? 'w-36 h-28 sm:w-44 sm:h-36'
      : 'w-24 h-20 sm:w-28 sm:h-24';

  return (
    <div
      style={
        customWidth && customHeight
          ? { width: `${customWidth}px`, height: `${customHeight}px` }
          : undefined
      }
      className={`relative ${sizeClass} shrink-0 rounded-xl border border-white/20 bg-zinc-900/95 overflow-hidden flex items-center justify-center shadow-lg`}
    >
      {stream && !muted && <audio ref={audioRef} autoPlay playsInline className="hidden" />}

      {stream && hasVideoTrack && member.camEnabled && (
        <video
          ref={videoRef}
          autoPlay
          playsInline
          muted
          className={`h-full w-full object-cover ${isMe ? '-scale-x-100' : ''}`}
        />
      )}

      {!(hasVideoTrack && member.camEnabled) && (
        <div
          className="h-9 w-9 rounded-full flex items-center justify-center text-xs font-bold text-white"
          style={{ backgroundColor: member.color }}
        >
          {(member.name[0] || 'U').toUpperCase()}
        </div>
      )}

      <div className="pointer-events-none absolute inset-x-0 bottom-0 flex items-center justify-between gap-1 bg-gradient-to-t from-black/90 to-transparent px-1.5 py-1 text-[10px] text-white">
        <span className="truncate">{isMe ? 'You' : member.name}</span>
        {member.micEnabled ? (
          <Mic className="h-3 w-3 text-emerald-400 shrink-0" aria-hidden="true" />
        ) : (
          <MicOff className="h-3 w-3 text-zinc-400 shrink-0" aria-hidden="true" />
        )}
      </div>
    </div>
  );
}

function RoomHlsBinder({
  videoRef,
  streamUrl,
  enabled,
  dataSaver = false,
}: {
  videoRef: React.RefObject<HTMLVideoElement | null>;
  streamUrl: string;
  enabled: boolean;
  dataSaver?: boolean;
}) {
  useHlsVideo(videoRef, streamUrl, enabled, undefined, { dataSaver });
  return null;
}
