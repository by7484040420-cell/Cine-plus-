import { useEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import {
  ArrowLeft,
  Check,
  Copy,
  Edit3,
  Link2,
  MessageCircle,
  Phone,
  Send,
  Share2,
  Tv,
  UserPlus,
  Users,
  Video,
} from 'lucide-react';
import type { CallMode, DirectMessage, SocialUser } from '../types/social.ts';
import type { LocalSocialIdentity } from '../hooks/useSocialNetwork.ts';
import { buildInviteUrl, copyTextSafe, parseAppInviteLink } from '../utils/appRuntime.ts';

interface SocialConnectHubProps {
  me: LocalSocialIdentity;
  connState: 'connecting' | 'connected' | 'disconnected';
  users: SocialUser[];
  knownPeers?: Record<string, { displayName: string; handle?: string; avatarColor?: string }>;
  followingIds: string[];
  threads: Record<string, DirectMessage[]>;
  typingByUserId: Record<string, boolean>;
  unreadByUserId: Record<string, number>;
  activeChatPartnerId: string | null;
  activePartyCode?: string;
  onSelectChatPartner: (userId: string | null) => void;
  onUpdateProfile: (displayName: string, handle?: string) => void;
  onToggleFollow: (targetUserId: string) => void;
  onSendSms: (toUserId: string, text: string) => void;
  onSendTyping: (toUserId: string, isTyping: boolean) => void;
  onStartCall: (
    peer: Pick<SocialUser, 'userId' | 'displayName' | 'handle' | 'avatarColor'>,
    mode: CallMode
  ) => void;
  onConnectByCode?: (
    code: string
  ) => Promise<{ ok: boolean; error?: string; user?: SocialUser }>;
  onOpenAppInvite?: (parsed: {
    partyCode?: string;
    connectUserId?: string;
    connectName?: string;
  }) => void;
}

export function SocialConnectHub({
  me,
  connState,
  users,
  knownPeers = {},
  followingIds,
  threads,
  typingByUserId,
  unreadByUserId,
  activeChatPartnerId,
  activePartyCode,
  onSelectChatPartner,
  onUpdateProfile,
  onToggleFollow,
  onSendSms,
  onSendTyping,
  onStartCall,
  onConnectByCode,
  onOpenAppInvite,
}: SocialConnectHubProps) {
  const [filterTab, setFilterTab] = useState<'all' | 'following' | 'chats'>('all');
  const [query, setQuery] = useState('');
  const [editingProfile, setEditingProfile] = useState(false);
  const [nameInput, setNameInput] = useState(me.displayName);
  const [handleInput, setHandleInput] = useState(me.handle);
  const [inviteCopied, setInviteCopied] = useState(false);
  const [codeCopied, setCodeCopied] = useState(false);
  const [friendCodeInput, setFriendCodeInput] = useState('');
  const [friendCodeLoading, setFriendCodeLoading] = useState(false);
  const [friendCodeFeedback, setFriendCodeFeedback] = useState<{
    ok: boolean;
    text: string;
  } | null>(null);
  const [smsText, setSmsText] = useState('');
  const [linkPasteOpen, setLinkPasteOpen] = useState(false);
  const [linkPasteInput, setLinkPasteInput] = useState('');
  const [linkPasteFeedback, setLinkPasteFeedback] = useState<string | null>(null);

  const chatBottomRef = useRef<HTMLDivElement | null>(null);
  const typingTimerRef = useRef<number | null>(null);

  // Merge active server users + persisted knownPeers + existing threads or activeChatPartnerId
  const directoryUsers = useMemo(() => {
    const map = new Map<string, SocialUser>();
    for (const u of users) {
      if (u.userId !== me.userId) map.set(u.userId, u);
    }
    const ensureOfflineUser = (partnerId: string, fallbackColor = '#a78bfa') => {
      if (partnerId === me.userId || map.has(partnerId)) return;
      const known = knownPeers[partnerId];
      map.set(partnerId, {
        userId: partnerId,
        displayName:
          known?.displayName ||
          (partnerId.startsWith('creator-')
            ? partnerId.replace(/^creator-/, '').toUpperCase()
            : `Friend ${partnerId.slice(-4).toUpperCase()}`),
        handle: known?.handle || `@${partnerId.slice(0, 14)}`,
        avatarColor: known?.avatarColor || fallbackColor,
        online: false,
        lastSeenAt: 0,
        followersCount: 0,
        followingCount: 0,
      });
    };
    for (const partnerId of Object.keys(knownPeers)) {
      ensureOfflineUser(partnerId, '#38bdf8');
    }
    for (const partnerId of Object.keys(threads)) {
      ensureOfflineUser(partnerId, '#a78bfa');
    }
    if (activeChatPartnerId) {
      ensureOfflineUser(activeChatPartnerId, '#38bdf8');
    }
    return Array.from(map.values()).filter((u) => {
      if (filterTab === 'following' && !followingIds.includes(u.userId)) return false;
      if (filterTab === 'chats' && !(threads[u.userId]?.length > 0)) return false;
      if (query.trim()) {
        const q = query.trim().toLowerCase();
        return (
          u.displayName.toLowerCase().includes(q) ||
          u.handle.toLowerCase().includes(q) ||
          u.userId.toLowerCase().includes(q) ||
          (u.connectCode && u.connectCode.includes(q))
        );
      }
      return true;
    });
  }, [users, knownPeers, threads, activeChatPartnerId, me.userId, filterTab, followingIds, query]);

  const activePartner = useMemo(
    () =>
      directoryUsers.find((u) => u.userId === activeChatPartnerId) ??
      users.find((u) => u.userId === activeChatPartnerId) ??
      null,
    [directoryUsers, users, activeChatPartnerId]
  );

  const activeThread = useMemo(
    () => (activeChatPartnerId ? threads[activeChatPartnerId] ?? [] : []),
    [threads, activeChatPartnerId]
  );

  useEffect(() => {
    chatBottomRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [activeThread.length, activeChatPartnerId]);

  const myInviteUrl = useMemo(
    () => buildInviteUrl({ connect: me.userId, name: me.displayName }),
    [me.userId, me.displayName]
  );

  const handleSaveProfile = (e: FormEvent) => {
    e.preventDefault();
    onUpdateProfile(nameInput, handleInput);
    setEditingProfile(false);
  };

  const handleCopyCode = async () => {
    const ok = await copyTextSafe(me.connectCode);
    if (ok) {
      setCodeCopied(true);
      window.setTimeout(() => setCodeCopied(false), 2200);
    }
  };

  const handleConnectByCodeSubmit = async (e: FormEvent) => {
    e.preventDefault();
    if (!onConnectByCode || friendCodeLoading) return;
    setFriendCodeFeedback(null);
    setFriendCodeLoading(true);
    try {
      const res = await onConnectByCode(friendCodeInput);
      if (res.ok && res.user) {
        setFriendCodeInput('');
        setFriendCodeFeedback({
          ok: true,
          text: `Connected with ${res.user.displayName} — tap Voice or Video Call anytime!`,
        });
      } else {
        setFriendCodeFeedback({
          ok: false,
          text: res.error || 'No friend found with that 6-digit code.',
        });
      }
    } finally {
      setFriendCodeLoading(false);
    }
  };

  const handleCopyInvite = async () => {
    await copyTextSafe(myInviteUrl);
    setInviteCopied(true);
    window.setTimeout(() => setInviteCopied(false), 2500);
  };

  const handlePasteLinkSubmit = (e: FormEvent) => {
    e.preventDefault();
    const parsed = parseAppInviteLink(linkPasteInput);
    if (!parsed) {
      setLinkPasteFeedback('Paste a valid ?connect=... friend link, ?party=... link, or 6-digit Code.');
      return;
    }
    setLinkPasteFeedback(null);
    setLinkPasteInput('');
    setLinkPasteOpen(false);
    if (onOpenAppInvite) {
      onOpenAppInvite(parsed);
    } else if (parsed.connectUserId) {
      onSelectChatPartner(parsed.connectUserId);
    }
  };

  const handleSend = (e: FormEvent) => {
    e.preventDefault();
    if (!activePartner || !smsText.trim()) return;
    onSendSms(activePartner.userId, smsText);
    setSmsText('');
    onSendTyping(activePartner.userId, false);
  };

  const handleSendWatchPartyInvite = () => {
    if (!activePartner) return;
    const roomCode = (activePartyCode || me.connectCode).slice(0, 6);
    const partyUrl = buildInviteUrl({ party: roomCode });
    onSendSms(
      activePartner.userId,
      `Join my CinePulse Watch Party Code ${roomCode} — tap to watch & call together: ${partyUrl}`
    );
  };

  return (
    <section aria-label="Chat, Follow and WhatsApp Calling" className="space-y-4">
      {/* Top Profile & 6-Digit Connect Code Strip */}
      <div className="flex flex-col gap-3 rounded-2xl border border-zinc-800 bg-zinc-900/75 p-4 md:flex-row md:items-center md:justify-between">
        <div className="flex items-center gap-3 min-w-0">
          <div
            className="flex h-11 w-11 items-center justify-center rounded-full text-sm font-bold text-white shrink-0"
            style={{ backgroundColor: me.avatarColor }}
          >
            {me.displayName.slice(0, 1).toUpperCase()}
          </div>
          <div className="min-w-0">
            <div className="flex items-center gap-2">
              <p className="truncate text-sm font-bold text-white">{me.displayName}</p>
              <button
                type="button"
                onClick={() => {
                  setNameInput(me.displayName);
                  setHandleInput(me.handle);
                  setEditingProfile((v) => !v);
                }}
                aria-label="Edit my name"
                className="text-zinc-400 hover:text-white"
              >
                <Edit3 className="h-3.5 w-3.5" aria-hidden="true" />
              </button>
            </div>
            <p className="truncate text-xs text-zinc-400">
              {me.handle} · {followingIds.length} Following ·{' '}
              <span className={connState === 'connected' ? 'text-emerald-400' : 'text-amber-400'}>
                {connState === 'connected' ? 'Online' : 'Reconnecting'}
              </span>
            </p>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => void handleCopyCode()}
            title="Tap to copy your 6-digit Connect Code"
            className="inline-flex min-h-[42px] items-center gap-2 rounded-xl border border-emerald-500/40 bg-emerald-950/50 px-3.5 text-xs font-semibold text-emerald-200 hover:bg-emerald-900/60 transition-colors whitespace-nowrap"
          >
            <span>My Code:</span>
            <span className="font-mono-tabular text-sm font-bold tracking-widest text-white">
              {me.connectCode}
            </span>
            {codeCopied ? (
              <Check className="h-3.5 w-3.5 text-emerald-400" aria-hidden="true" />
            ) : (
              <Copy className="h-3.5 w-3.5 text-emerald-300" aria-hidden="true" />
            )}
          </button>

          <button
            type="button"
            onClick={() => void handleCopyInvite()}
            className="inline-flex min-h-[42px] items-center gap-2 rounded-xl bg-rose-600 px-3.5 text-xs font-semibold text-white hover:bg-rose-500 transition-colors whitespace-nowrap"
          >
            {inviteCopied ? (
              <>
                <Check className="h-4 w-4" aria-hidden="true" />
                <span>Link Copied</span>
              </>
            ) : (
              <>
                <Share2 className="h-4 w-4" aria-hidden="true" />
                <span>Invite Link</span>
              </>
            )}
          </button>
          <button
            type="button"
            onClick={() => {
              if (navigator.share) {
                void navigator
                  .share({
                    title: `Call ${me.displayName} on CinePulse (Code: ${me.connectCode})`,
                    text: `Enter my 6-digit CinePulse Code ${me.connectCode} in Chat & Call to talk & watch together!`,
                    url: myInviteUrl,
                  })
                  .catch(() => {
                    void handleCopyCode();
                  });
              } else {
                void handleCopyCode();
              }
            }}
            className="inline-flex min-h-[42px] items-center gap-1.5 rounded-xl border border-zinc-700 bg-zinc-800 px-3 text-xs font-medium text-zinc-200 hover:bg-zinc-700 whitespace-nowrap"
          >
            <Copy className="h-3.5 w-3.5" aria-hidden="true" />
            <span>Share</span>
          </button>
          <button
            type="button"
            onClick={() => {
              setLinkPasteFeedback(null);
              setLinkPasteOpen((v) => !v);
            }}
            className={`inline-flex min-h-[42px] items-center gap-1.5 rounded-xl border px-3 text-xs font-medium transition-colors whitespace-nowrap ${
              linkPasteOpen
                ? 'border-rose-500 bg-rose-600 text-white'
                : 'border-zinc-700 bg-zinc-800 text-zinc-200 hover:bg-zinc-700'
            }`}
          >
            <Link2 className="h-3.5 w-3.5" aria-hidden="true" />
            <span>Paste Link</span>
          </button>
        </div>
      </div>

      {/* Always-Visible 6-Digit Friend Code Connect Strip (No broken links needed!) */}
      {onConnectByCode && (
        <form
          onSubmit={handleConnectByCodeSubmit}
          className="rounded-2xl border border-zinc-800 bg-zinc-950/90 p-3.5 flex flex-col gap-2.5 sm:flex-row sm:items-center"
        >
          <div className="flex-1 min-w-0">
            <p className="text-xs font-semibold text-white">
              Enter Friend&apos;s 6-Digit Number Code (No Link Needed)
            </p>
            <p className="text-[11px] text-zinc-400">
              Ask your friend for their 6-digit code above, enter it here, and call like WhatsApp on low data.
            </p>
          </div>
          <div className="flex items-center gap-2 shrink-0">
            <input
              type="text"
              inputMode="numeric"
              pattern="[0-9]*"
              maxLength={6}
              value={friendCodeInput}
              onChange={(e) => setFriendCodeInput(e.target.value.replace(/\D/g, '').slice(0, 6))}
              placeholder="6-digit code"
              aria-label="Enter friend's 6-digit number code"
              className="font-mono-tabular w-36 min-h-[42px] rounded-xl border border-zinc-700 bg-zinc-900 px-3 text-center text-sm font-bold tracking-[0.22em] text-white placeholder:tracking-normal placeholder:font-normal placeholder:text-xs placeholder:text-zinc-500 focus:border-emerald-500 focus:outline-none"
            />
            <button
              type="submit"
              disabled={friendCodeLoading || friendCodeInput.length !== 6}
              className="min-h-[42px] rounded-xl bg-emerald-600 px-4 text-xs font-semibold text-white hover:bg-emerald-500 disabled:opacity-50 whitespace-nowrap transition-colors"
            >
              {friendCodeLoading ? 'Connecting...' : 'Connect & Call'}
            </button>
          </div>
          {friendCodeFeedback && (
            <p
              className={`text-xs sm:w-full ${
                friendCodeFeedback.ok ? 'text-emerald-400' : 'text-amber-400'
              }`}
              role="status"
            >
              {friendCodeFeedback.text}
            </p>
          )}
        </form>
      )}

      {linkPasteOpen && (
        <form
          onSubmit={handlePasteLinkSubmit}
          className="flex flex-col gap-2 rounded-2xl border border-zinc-800 bg-zinc-950 p-3.5 sm:flex-row sm:items-center"
        >
          <input
            type="text"
            value={linkPasteInput}
            onChange={(e) => setLinkPasteInput(e.target.value)}
            placeholder="Paste friend ?connect=... link, Watch Party ?party=... link, or Room Code"
            className="flex-1 min-h-[42px] rounded-xl border border-zinc-800 bg-zinc-900 px-3 text-xs text-white placeholder:text-zinc-500 focus:border-rose-500 focus:outline-none"
          />
          <button
            type="submit"
            className="min-h-[42px] rounded-xl bg-rose-600 px-4 text-xs font-semibold text-white hover:bg-rose-500 whitespace-nowrap"
          >
            Open Now
          </button>
          {linkPasteFeedback && (
            <p className="text-xs text-amber-400 sm:ml-2">{linkPasteFeedback}</p>
          )}
        </form>
      )}

      {editingProfile && (
        <form
          onSubmit={handleSaveProfile}
          className="flex flex-col gap-2.5 rounded-2xl border border-zinc-800 bg-zinc-950 p-4 sm:flex-row sm:items-center"
        >
          <input
            type="text"
            value={nameInput}
            onChange={(e) => setNameInput(e.target.value)}
            placeholder="Your display name"
            className="flex-1 min-h-[42px] rounded-xl border border-zinc-800 bg-zinc-900 px-3 text-xs text-white focus:border-rose-500 focus:outline-none"
          />
          <input
            type="text"
            value={handleInput}
            onChange={(e) => setHandleInput(e.target.value)}
            placeholder="@username"
            className="flex-1 min-h-[42px] rounded-xl border border-zinc-800 bg-zinc-900 px-3 text-xs text-white focus:border-rose-500 focus:outline-none"
          />
          <button
            type="submit"
            className="min-h-[42px] rounded-xl bg-rose-600 px-4 text-xs font-semibold text-white hover:bg-rose-500"
          >
            Save Profile
          </button>
        </form>
      )}

      {/* WhatsApp-Style Two-Pane Directory + Live SMS & Call Thread */}
      <div className="grid grid-cols-1 gap-4 lg:grid-cols-12">
        {/* People & Chats Sidebar */}
        <div
          className={`lg:col-span-5 rounded-2xl border border-zinc-800 bg-zinc-900/60 overflow-hidden flex flex-col h-[68dvh] min-h-[440px] ${
            activePartner ? 'hidden lg:flex' : 'flex'
          }`}
        >
          <div className="border-b border-zinc-800 p-3 space-y-2.5">
            <input
              type="search"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Search people, 6-digit code, or @handle..."
              className="w-full min-h-[40px] rounded-xl border border-zinc-800 bg-zinc-950 px-3 text-xs text-white placeholder:text-zinc-500 focus:border-rose-500 focus:outline-none"
            />
            <div className="flex items-center gap-1.5">
              {(
                [
                  ['all', 'People'],
                  ['following', `Following (${followingIds.length})`],
                  ['chats', 'SMS Chats'],
                ] as const
              ).map(([key, label]) => (
                <button
                  key={key}
                  type="button"
                  onClick={() => setFilterTab(key)}
                  className={`flex-1 min-h-[34px] rounded-lg border text-xs font-medium transition-colors ${
                    filterTab === key
                      ? 'border-rose-500 bg-rose-600 text-white'
                      : 'border-zinc-800 bg-zinc-950 text-zinc-400 hover:text-zinc-200'
                  }`}
                >
                  {label}
                </button>
              ))}
            </div>
          </div>

          <div className="flex-1 overflow-y-auto divide-y divide-zinc-800/70">
            {directoryUsers.length === 0 ? (
              <div className="flex h-full flex-col items-center justify-center p-6 text-center space-y-2.5">
                <Users className="h-8 w-8 text-zinc-500" aria-hidden="true" />
                <p className="text-sm font-medium text-zinc-200">No contacts connected yet</p>
                <p className="text-xs text-zinc-400 max-w-xs leading-relaxed">
                  Share your Call &amp; SMS Link above or open another tab / phone on OpenFrame to
                  message, follow, and Voice/Video call live.
                </p>
              </div>
            ) : (
              directoryUsers.map((person) => {
                const isFollowing = followingIds.includes(person.userId);
                const unread = unreadByUserId[person.userId] ?? 0;
                const lastMsg = threads[person.userId]?.at(-1);
                const isSelected = activePartner?.userId === person.userId;

                return (
                  <div
                    key={person.userId}
                    className={`flex items-center justify-between gap-2.5 px-3.5 py-3 transition-colors ${
                      isSelected ? 'bg-zinc-800/80' : 'hover:bg-zinc-900'
                    }`}
                  >
                    <button
                      type="button"
                      onClick={() => onSelectChatPartner(person.userId)}
                      className="flex flex-1 min-w-0 items-center gap-3 text-left"
                    >
                      <div className="relative shrink-0">
                        <div
                          className="flex h-11 w-11 items-center justify-center rounded-full text-sm font-bold text-white"
                          style={{ backgroundColor: person.avatarColor }}
                        >
                          {person.displayName.slice(0, 1).toUpperCase()}
                        </div>
                        {person.online && (
                          <span
                            title="Online now"
                            className="absolute bottom-0 right-0 h-3 w-3 rounded-full border-2 border-zinc-950 bg-emerald-500"
                          />
                        )}
                      </div>

                      <div className="min-w-0 flex-1">
                        <div className="flex items-center justify-between gap-2">
                          <p className="truncate text-xs font-semibold text-white">
                            {person.displayName}
                          </p>
                          {unread > 0 && (
                            <span className="font-mono-tabular rounded-full bg-rose-600 px-1.5 py-0.5 text-[10px] font-bold text-white">
                              {unread}
                            </span>
                          )}
                        </div>
                        <p className="truncate text-[11px] text-zinc-400">
                          {typingByUserId[person.userId]
                            ? 'typing...'
                            : lastMsg
                            ? lastMsg.text
                            : `${person.handle} · ${person.followersCount} followers`}
                        </p>
                      </div>
                    </button>

                    <div className="flex items-center gap-1 shrink-0">
                      <button
                        type="button"
                        onClick={() => onToggleFollow(person.userId)}
                        title={isFollowing ? 'Unfollow' : 'Follow'}
                        className={`inline-flex min-h-[36px] items-center gap-1 rounded-lg border px-2 text-[11px] font-semibold transition-colors ${
                          isFollowing
                            ? 'border-zinc-700 bg-zinc-800 text-zinc-200'
                            : 'border-rose-500/50 bg-rose-950/40 text-rose-300 hover:bg-rose-600 hover:text-white'
                        }`}
                      >
                        {isFollowing ? (
                          <Check className="h-3.5 w-3.5" aria-hidden="true" />
                        ) : (
                          <UserPlus className="h-3.5 w-3.5" aria-hidden="true" />
                        )}
                        <span className="hidden sm:inline">
                          {isFollowing ? 'Following' : 'Follow'}
                        </span>
                      </button>

                      <button
                        type="button"
                        onClick={() => onStartCall(person, 'audio')}
                        aria-label={`Voice call ${person.displayName}`}
                        className="inline-flex min-h-[38px] min-w-[38px] items-center justify-center rounded-lg border border-zinc-800 bg-zinc-950 text-emerald-400 hover:bg-emerald-600 hover:text-white transition-colors"
                      >
                        <Phone className="h-4 w-4" aria-hidden="true" />
                      </button>

                      <button
                        type="button"
                        onClick={() => onStartCall(person, 'video')}
                        aria-label={`Video call ${person.displayName}`}
                        className="inline-flex min-h-[38px] min-w-[38px] items-center justify-center rounded-lg border border-zinc-800 bg-zinc-950 text-sky-400 hover:bg-sky-600 hover:text-white transition-colors"
                      >
                        <Video className="h-4 w-4" aria-hidden="true" />
                      </button>
                    </div>
                  </div>
                );
              })
            )}
          </div>
        </div>

        {/* Direct SMS & Call Conversation Pane */}
        <div
          className={`lg:col-span-7 rounded-2xl border border-zinc-800 bg-zinc-900/60 overflow-hidden flex flex-col h-[68dvh] min-h-[440px] ${
            activePartner ? 'flex' : 'hidden lg:flex'
          }`}
        >
          {!activePartner ? (
            <div className="flex h-full flex-col items-center justify-center p-8 text-center space-y-2">
              <MessageCircle className="h-10 w-10 text-zinc-600" aria-hidden="true" />
              <p className="text-sm font-semibold text-zinc-200">
                Select a person to SMS or Call
              </p>
              <p className="text-xs text-zinc-400 max-w-sm">
                Instant text SMS, WhatsApp-style Voice &amp; Video calls, and Follow sync in real time.
              </p>
            </div>
          ) : (
            <>
              {/* WhatsApp-Style Chat Header */}
              <div className="flex items-center justify-between gap-3 border-b border-zinc-800 bg-zinc-950/90 px-4 py-3">
                <div className="flex items-center gap-2.5 min-w-0">
                  <button
                    type="button"
                    onClick={() => onSelectChatPartner(null)}
                    aria-label="Back to contacts"
                    className="lg:hidden inline-flex min-h-[38px] min-w-[38px] items-center justify-center rounded-xl text-zinc-300 hover:bg-zinc-800"
                  >
                    <ArrowLeft className="h-4 w-4" aria-hidden="true" />
                  </button>
                  <div
                    className="flex h-10 w-10 items-center justify-center rounded-full text-sm font-bold text-white shrink-0"
                    style={{ backgroundColor: activePartner.avatarColor }}
                  >
                    {activePartner.displayName.slice(0, 1).toUpperCase()}
                  </div>
                  <div className="min-w-0">
                    <p className="truncate text-sm font-semibold text-white">
                      {activePartner.displayName}
                    </p>
                    <p className="truncate text-[11px] text-zinc-400">
                      {typingByUserId[activePartner.userId]
                        ? 'typing...'
                        : activePartner.online
                        ? 'Online now'
                        : activePartner.handle}
                    </p>
                  </div>
                </div>

                <div className="flex items-center gap-2 shrink-0">
                  <button
                    type="button"
                    onClick={() => onToggleFollow(activePartner.userId)}
                    className={`inline-flex min-h-[38px] items-center gap-1 rounded-xl border px-3 text-xs font-semibold transition-colors ${
                      followingIds.includes(activePartner.userId)
                        ? 'border-zinc-700 bg-zinc-800 text-zinc-200'
                        : 'border-rose-500 bg-rose-600 text-white hover:bg-rose-500'
                    }`}
                  >
                    {followingIds.includes(activePartner.userId) ? 'Following' : 'Follow'}
                  </button>

                  <button
                    type="button"
                    onClick={() => onStartCall(activePartner, 'audio')}
                    aria-label="Start Voice Call"
                    className="inline-flex min-h-[40px] min-w-[40px] items-center justify-center rounded-xl bg-emerald-600 text-white hover:bg-emerald-500 transition-colors"
                  >
                    <Phone className="h-4 w-4" aria-hidden="true" />
                  </button>

                  <button
                    type="button"
                    onClick={() => onStartCall(activePartner, 'video')}
                    aria-label="Start Video Call"
                    className="inline-flex min-h-[40px] min-w-[40px] items-center justify-center rounded-xl bg-sky-600 text-white hover:bg-sky-500 transition-colors"
                  >
                    <Video className="h-4 w-4" aria-hidden="true" />
                  </button>
                </div>
              </div>

              {/* SMS Timeline */}
              <div className="flex-1 overflow-y-auto p-4 space-y-2.5 bg-[#090d11]">
                {activeThread.length === 0 ? (
                  <p className="text-center text-xs text-zinc-500 pt-10">
                    Say hello to {activePartner.displayName} via SMS or tap Voice / Video Call above.
                  </p>
                ) : (
                  activeThread.map((m) => {
                    const isMine = m.fromUserId === me.userId;
                    const extractedUrlMatch = m.text.match(/https?:\/\/\S+|\?(?:party|connect)=\S+/i);
                    const parsedInvite = extractedUrlMatch
                      ? parseAppInviteLink(extractedUrlMatch[0])
                      : null;

                    return (
                      <div key={m.id} className={`flex ${isMine ? 'justify-end' : 'justify-start'}`}>
                        <div
                          className={`max-w-[82%] rounded-2xl px-3.5 py-2 text-xs leading-relaxed space-y-1.5 ${
                            isMine
                              ? 'bg-rose-600 text-white rounded-br-sm'
                              : 'bg-zinc-800 text-zinc-100 rounded-bl-sm'
                          }`}
                        >
                          {m.reelShare && (
                            <div className="rounded-xl bg-black/35 p-2 border border-white/10 flex items-center gap-2">
                              {m.reelShare.posterUrl && (
                                <img
                                  src={m.reelShare.posterUrl}
                                  alt={m.reelShare.title}
                                  referrerPolicy="no-referrer"
                                  className="h-10 w-10 rounded-lg object-cover shrink-0"
                                />
                              )}
                              <p className="text-[11px] font-semibold line-clamp-2">
                                Reel: {m.reelShare.title}
                              </p>
                            </div>
                          )}
                          <p className="break-words whitespace-pre-wrap">{m.text}</p>
                          {parsedInvite && onOpenAppInvite && (
                            <button
                              type="button"
                              onClick={() => onOpenAppInvite(parsedInvite)}
                              className={`mt-1 inline-flex min-h-[34px] items-center gap-1.5 rounded-xl px-3 text-[11px] font-semibold transition-colors ${
                                isMine
                                  ? 'bg-black/25 text-white hover:bg-black/40'
                                  : 'bg-rose-600 text-white hover:bg-rose-500'
                              }`}
                            >
                              <Tv className="h-3.5 w-3.5" aria-hidden="true" />
                              <span>
                                {parsedInvite.partyCode
                                  ? `Join Watch Party (${parsedInvite.partyCode})`
                                  : `Open Chat (${parsedInvite.connectName || 'Friend'})`}
                              </span>
                            </button>
                          )}
                          <p
                            className={`font-mono-tabular text-[10px] text-right ${
                              isMine ? 'text-rose-100/80' : 'text-zinc-400'
                            }`}
                          >
                            {new Date(m.createdAt).toLocaleTimeString([], {
                              hour: '2-digit',
                              minute: '2-digit',
                            })}
                          </p>
                        </div>
                      </div>
                    );
                  })
                )}
                <div ref={chatBottomRef} />
              </div>

              {/* SMS Composer */}
              <form
                onSubmit={handleSend}
                className="flex items-center gap-2 border-t border-zinc-800 bg-zinc-950 p-3"
              >
                <button
                  type="button"
                  onClick={handleSendWatchPartyInvite}
                  title="Send Watch Party room invite link"
                  aria-label="Send Watch Party room invite"
                  className="inline-flex min-h-[44px] items-center gap-1.5 rounded-xl border border-zinc-800 bg-zinc-900 px-3 text-xs font-medium text-amber-400 hover:bg-zinc-800 shrink-0"
                >
                  <Tv className="h-4 w-4" aria-hidden="true" />
                  <span className="hidden sm:inline">Party Invite</span>
                </button>
                <input
                  type="text"
                  value={smsText}
                  onChange={(e) => {
                    setSmsText(e.target.value);
                    onSendTyping(activePartner.userId, e.target.value.length > 0);
                    if (typingTimerRef.current) window.clearTimeout(typingTimerRef.current);
                    typingTimerRef.current = window.setTimeout(() => {
                      onSendTyping(activePartner.userId, false);
                    }, 1800);
                  }}
                  placeholder={`Message ${activePartner.displayName}...`}
                  className="flex-1 min-h-[44px] rounded-xl border border-zinc-800 bg-zinc-900 px-3.5 text-xs text-white placeholder:text-zinc-500 focus:border-rose-500 focus:outline-none"
                />
                <button
                  type="submit"
                  aria-label="Send SMS"
                  className="inline-flex min-h-[44px] items-center gap-1.5 rounded-xl bg-rose-600 px-4 text-xs font-semibold text-white hover:bg-rose-500 whitespace-nowrap shrink-0"
                >
                  <Send className="h-4 w-4" aria-hidden="true" />
                  <span>Send</span>
                </button>
              </form>
            </>
          )}
        </div>
      </div>
    </section>
  );
}
