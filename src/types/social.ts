export interface SocialUser {
  userId: string;
  connectCode?: string;
  displayName: string;
  handle: string;
  avatarColor: string;
  online: boolean;
  lastSeenAt: number;
  followersCount: number;
  followingCount: number;
}

export interface ReelComment {
  id: string;
  reelId: string;
  userId: string;
  authorName: string;
  authorHandle: string;
  avatarColor: string;
  text: string;
  createdAt: number;
}

export interface ReelItem {
  id: string;
  title: string;
  caption: string;
  category: 'hindi' | 'bhojpuri' | 'cricket' | 'comedy' | 'cinema';
  durationLabel: string;
  videoUrl: string;
  kind: 'video' | 'iframe';
  posterUrl?: string;
  creatorUserId: string;
  creatorName: string;
  creatorHandle: string;
  avatarColor: string;
  createdAt: number;
  likesCount: number;
  likedByMe: boolean;
  commentsCount: number;
  comments: ReelComment[];
  creatorFollowersCount: number;
  isFollowingCreator: boolean;
}

export interface DirectMessage {
  id: string;
  threadKey?: string;
  fromUserId: string;
  toUserId: string;
  text: string;
  createdAt: number;
  reelShare?: {
    id: string;
    title: string;
    posterUrl?: string;
  };
}

export type CallMode = 'audio' | 'video';

export interface CallSessionState {
  status: 'idle' | 'ringing_out' | 'ringing_in' | 'active';
  callId: string;
  mode: CallMode;
  peer: Pick<SocialUser, 'userId' | 'displayName' | 'handle' | 'avatarColor'> | null;
  startedAt: number | null;
  notice?: string | null;
}
