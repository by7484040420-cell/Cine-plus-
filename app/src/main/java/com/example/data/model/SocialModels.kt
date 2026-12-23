package com.example.data.model

data class SocialFriend(
    val id: String,
    val name: String,
    val handle: String,
    val statusText: String,
    val isOnline: Boolean,
    val initials: String,
    val accentHex: Long,
    val currentlyWatching: String? = null
)

data class ChatMessage(
    val id: String,
    val friendId: String,
    val senderName: String,
    val text: String,
    val timestampLabel: String,
    val isMine: Boolean,
    val isSystem: Boolean = false
)

data class CallSession(
    val friend: SocialFriend,
    val isVideo: Boolean,
    val isMuted: Boolean = false,
    val isSpeakerOn: Boolean = true,
    val isCameraOn: Boolean = true,
    val elapsedSeconds: Int = 0
)

data class PartyReaction(
    val id: String,
    val emoji: String,
    val sender: String,
    val offsetFraction: Float
)

data class WatchPartyState(
    val roomCode: String = "CP-4821",
    val isHost: Boolean = true,
    val isConnected: Boolean = true,
    val video: VideoItem? = null,
    val isPlaying: Boolean = true,
    val positionSeconds: Int = 42,
    val durationSeconds: Int = 240,
    val participants: List<SocialFriend> = emptyList(),
    val messages: List<ChatMessage> = emptyList(),
    val reactions: List<PartyReaction> = emptyList()
)

data class SourceHealthMetric(
    val sourceHost: String,
    val displayName: String,
    val successCount: Int,
    val failureCount: Int,
    val avgLatencyMs: Long,
    val lastFailureReason: String = "",
    val reliabilityScore: Float
)
