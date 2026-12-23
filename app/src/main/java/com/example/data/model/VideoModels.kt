package com.example.data.model

import androidx.annotation.DrawableRes

enum class VideoCategory(val label: String) {
    MOVIES("Movies"),
    CRICKET("Cricket"),
    NEWS("News"),
    TV_SHOWS("TV Shows"),
    SONGS("Songs"),
    STUDY("Study"),
    WORLD_TV("World TV"),
    FREE_MOVIES("Free Movies"),
    ARCHIVE("Archive")
}

enum class DataSaverMode(val label: String, val subtitle: String) {
    AUTO("Auto", "Adapts quality to your connection"),
    SAVE("Data Saver", "480p max, reduces mobile data"),
    HIGH("Studio HD", "1080p preferred for sharp cinema")
}

enum class ActiveTab(val label: String) {
    BROWSE("Browse"),
    REELS("Reels"),
    SOCIAL("Social"),
    PARTY("Party"),
    LIBRARY("Library")
}

enum class LibrarySubTab(val label: String) {
    WATCHLIST("Watchlist"),
    DOWNLOADS("Downloads"),
    DUB("Live Dub"),
    ADMIN("Settings")
}

data class StreamSource(
    val id: String,
    val label: String,
    val url: String,
    val quality: String = "HD",
    val language: String = "English",
    val type: StreamSourceType = StreamSourceType.MP4,
    val priority: Int = 100
)

enum class StreamSourceType {
    MP4,
    HLS,
    ARCHIVE,
    EMBED,
    PREVIEW
}

data class VideoItem(
    val id: String,
    val title: String,
    val subtitle: String = "",
    val description: String,
    val year: String,
    val duration: String,
    val rating: String,
    val category: VideoCategory,
    val subCategory: String = "",
    val language: String = "Hindi / English",
    val quality: String = "1080p HD",
    val isLive: Boolean = false,
    val isTrending: Boolean = false,
    val isFeatured: Boolean = false,
    val tags: List<String> = emptyList(),
    @DrawableRes val posterResId: Int,
    val posterUrl: String = "",
    val sources: List<StreamSource> = emptyList(),
    val provider: String = "CinePulse Studio",
    val liveScoreBadge: String = "",
    val imdbId: String = "",
    val tmdbId: String = ""
)

enum class ProbeStatus(val label: String) {
    UNKNOWN("Unchecked"),
    OK("OK"),
    SLOW("Slow"),
    NOT_FOUND("Not Found"),
    BLOCKED("Blocked"),
    DEAD("Dead")
}

data class SourceProbeResult(
    val sourceId: String,
    val label: String,
    val host: String,
    val url: String,
    val status: ProbeStatus,
    val httpCode: Int = 0,
    val latencyMs: Long = 0L,
    val reason: String = ""
)

data class MovieHealthReport(
    val videoId: String,
    val title: String,
    val overallStatus: ProbeStatus,
    val workingCount: Int,
    val brokenCount: Int,
    val bestSourceId: String? = null,
    val bestSourceLabel: String = "",
    val autoFixed: Boolean = false,
    val summary: String = "",
    val sourceResults: List<SourceProbeResult> = emptyList()
)

data class CinemaShelf(
    val id: String,
    val title: String,
    val badge: String = "",
    val items: List<VideoItem>
)

data class WatchHistoryEntry(
    val videoId: String,
    val title: String,
    val progressFraction: Float,
    val positionSeconds: Int,
    val durationSeconds: Int,
    val updatedAtMillis: Long
)

data class OfflineSavedFile(
    val id: String,
    val videoId: String,
    val title: String,
    val quality: String,
    val sizeBytes: Long,
    val progress: Float,
    val isCompleted: Boolean,
    val savedAtMillis: Long,
    @DrawableRes val posterResId: Int,
    val categoryLabel: String
)

data class DirectoryPortal(
    val id: String,
    val name: String,
    val category: String,
    val description: String,
    val url: String,
    val badge: String
)

data class ReelItem(
    val id: String,
    val videoId: String,
    val title: String,
    val caption: String,
    val creator: String,
    val category: VideoCategory,
    val likesCount: Int,
    val commentsCount: Int,
    val sharesCount: Int,
    val isLiked: Boolean = false,
    val isSaved: Boolean = false,
    val audioTag: String,
    @DrawableRes val posterResId: Int,
    val streamUrl: String = ""
)
