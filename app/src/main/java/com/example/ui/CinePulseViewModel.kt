package com.example.ui

import android.app.Application
import android.content.Context
import android.net.ConnectivityManager
import android.net.Network
import android.net.NetworkCapabilities
import androidx.lifecycle.AndroidViewModel
import androidx.lifecycle.viewModelScope
import com.example.data.catalog.BundledCatalog
import com.example.data.catalog.BundledReelsAndSocial
import com.example.data.model.ActiveTab
import com.example.data.model.CallSession
import com.example.data.model.ChatMessage
import com.example.data.model.CinemaShelf
import com.example.data.model.DataSaverMode
import com.example.data.model.LibrarySubTab
import com.example.data.model.OfflineSavedFile
import com.example.data.model.PartyReaction
import com.example.data.model.ReelItem
import com.example.data.model.SocialFriend
import com.example.data.model.SourceHealthMetric
import com.example.data.model.VideoCategory
import com.example.data.model.VideoItem
import com.example.data.model.WatchHistoryEntry
import com.example.data.model.WatchPartyState
import com.example.data.persistence.CinePulseStorage
import com.example.utils.EmbedParser
import com.example.utils.FuzzySearch
import com.example.utils.SmartBrainEngine
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale
import kotlin.random.Random

data class MiniPlayerState(
    val video: VideoItem,
    val isPlaying: Boolean = true,
    val progressFraction: Float = 0.25f
)

data class CinePulseUiState(
    val showSplash: Boolean = true,
    val activeTab: ActiveTab = ActiveTab.BROWSE,
    val librarySubTab: LibrarySubTab = LibrarySubTab.WATCHLIST,
    val isOnline: Boolean = true,
    val searchQuery: String = "",
    val selectedCategory: VideoCategory? = null,
    val selectedSubFilter: String = "all",
    val catalog: List<VideoItem> = BundledCatalog.items,
    val watchlistIds: Set<String> = setOf("feat_horizon_echo", "movie_cosmos_drift"),
    val watchHistory: List<WatchHistoryEntry> = emptyList(),
    val downloads: List<OfflineSavedFile> = emptyList(),
    val reels: List<ReelItem> = BundledReelsAndSocial.initialReels,
    val friends: List<SocialFriend> = BundledReelsAndSocial.initialFriends,
    val messages: List<ChatMessage> = BundledReelsAndSocial.initialMessages,
    val activeChatFriendId: String? = null,
    val activeCall: CallSession? = null,
    val watchParty: WatchPartyState = WatchPartyState(),
    val activePlayerVideo: VideoItem? = null,
    val miniPlayer: MiniPlayerState? = null,
    val showAddVideoModal: Boolean = false,
    val downloadModalVideo: VideoItem? = null,
    val dataSaverMode: DataSaverMode = DataSaverMode.AUTO,
    val autoplayEnabled: Boolean = true,
    val customBackendOrigin: String = "",
    val sourceMetrics: List<SourceHealthMetric> = SmartBrainEngine.snapshotMetrics(),
    val isScanningCatalog: Boolean = false,
    val scanProgressText: String = "",
    val healthReports: List<com.example.data.model.MovieHealthReport> = emptyList(),
    val toastMessage: String? = null
) {
    val featuredHero: VideoItem
        get() = catalog.firstOrNull { it.isFeatured } ?: catalog.first()

    val shelves: List<CinemaShelf>
        get() = BundledCatalog.buildShelves(catalog)

    val filteredCatalog: List<VideoItem>
        get() {
            val base = catalog.filter { item ->
                val catMatch = selectedCategory == null || item.category == selectedCategory
                val subMatch = selectedSubFilter == "all" ||
                    item.subCategory.equals(selectedSubFilter, ignoreCase = true) ||
                    (selectedSubFilter == "live" && item.isLive)
                catMatch && subMatch
            }
            val deduped = FuzzySearch.deduplicateByTitleYear(base)
            return if (searchQuery.isBlank()) {
                deduped
            } else {
                deduped
                    .map { it to FuzzySearch.computeScore(searchQuery, it) }
                    .filter { it.second > 0 }
                    .sortedByDescending { it.second }
                    .map { it.first }
            }
        }

    val watchlistItems: List<VideoItem>
        get() = catalog.filter { it.id in watchlistIds }
}

class CinePulseViewModel(application: Application) : AndroidViewModel(application) {

    private val storage = CinePulseStorage(application.applicationContext)
    private val connectivityManager =
        application.getSystemService(Context.CONNECTIVITY_SERVICE) as ConnectivityManager

    private val _uiState = MutableStateFlow(
        CinePulseUiState(
            watchParty = WatchPartyState(
                roomCode = "CP-4821",
                isHost = true,
                video = BundledCatalog.items.firstOrNull(),
                participants = BundledReelsAndSocial.initialFriends.take(3),
                messages = BundledReelsAndSocial.initialPartyMessages
            ),
            downloads = listOf(
                OfflineSavedFile(
                    id = "dl_initial_1",
                    videoId = "movie_cosmos_drift",
                    title = "Nebula Drift",
                    quality = "720p HD",
                    sizeBytes = 642L * 1024L * 1024L,
                    progress = 1f,
                    isCompleted = true,
                    savedAtMillis = System.currentTimeMillis() - 3_600_000L,
                    posterResId = BundledCatalog.items.first { it.id == "movie_cosmos_drift" }.posterResId,
                    categoryLabel = "Movies"
                )
            )
        )
    )
    val uiState: StateFlow<CinePulseUiState> = _uiState.asStateFlow()

    private val networkCallback = object : ConnectivityManager.NetworkCallback() {
        override fun onAvailable(network: Network) {
            _uiState.update { it.copy(isOnline = true) }
        }

        override fun onLost(network: Network) {
            _uiState.update { it.copy(isOnline = checkIsOnline()) }
        }
    }

    init {
        _uiState.update { it.copy(isOnline = checkIsOnline()) }
        runCatching { connectivityManager.registerDefaultNetworkCallback(networkCallback) }

        viewModelScope.launch {
            val saved = storage.load()
            _uiState.update { state ->
                state.copy(
                    watchlistIds = saved.watchlistIds.ifEmpty { state.watchlistIds },
                    dataSaverMode = saved.dataSaverMode,
                    autoplayEnabled = saved.autoplayEnabled,
                    customBackendOrigin = saved.customBackendOrigin,
                    watchHistory = saved.history,
                    catalog = FuzzySearch.deduplicateByTitleYear(saved.customVideos + BundledCatalog.items)
                )
            }
        }

        viewModelScope.launch {
            delay(1150)
            _uiState.update { it.copy(showSplash = false) }
        }
    }

    override fun onCleared() {
        runCatching { connectivityManager.unregisterNetworkCallback(networkCallback) }
        super.onCleared()
    }

    private fun checkIsOnline(): Boolean {
        val network = connectivityManager.activeNetwork ?: return false
        val caps = connectivityManager.getNetworkCapabilities(network) ?: return false
        return caps.hasCapability(NetworkCapabilities.NET_CAPABILITY_INTERNET)
    }

    fun dismissSplash() = _uiState.update { it.copy(showSplash = false) }

    fun selectTab(tab: ActiveTab) = _uiState.update { it.copy(activeTab = tab) }

    fun selectLibrarySubTab(sub: LibrarySubTab) = _uiState.update { it.copy(librarySubTab = sub) }

    fun updateSearchQuery(query: String) = _uiState.update { it.copy(searchQuery = query) }

    fun selectCategory(category: VideoCategory?) = _uiState.update {
        it.copy(selectedCategory = category, selectedSubFilter = "all")
    }

    fun selectSubFilter(sub: String) = _uiState.update { it.copy(selectedSubFilter = sub) }

    fun openPlayer(video: VideoItem) {
        _uiState.update {
            it.copy(
                activePlayerVideo = video,
                miniPlayer = null
            )
        }
        recordHistory(video, 0.08f, 12, 180)
    }

    fun closePlayer() = _uiState.update { it.copy(activePlayerVideo = null) }

    fun minimizePlayer(progressFraction: Float, isPlaying: Boolean) {
        val video = _uiState.value.activePlayerVideo ?: return
        _uiState.update {
            it.copy(
                activePlayerVideo = null,
                miniPlayer = MiniPlayerState(video = video, isPlaying = isPlaying, progressFraction = progressFraction)
            )
        }
    }

    fun expandMiniPlayer() {
        val mini = _uiState.value.miniPlayer ?: return
        _uiState.update { it.copy(activePlayerVideo = mini.video, miniPlayer = null) }
    }

    fun toggleMiniPlayerPlayback() {
        _uiState.update { state ->
            state.miniPlayer?.let { mini ->
                state.copy(miniPlayer = mini.copy(isPlaying = !mini.isPlaying))
            } ?: state
        }
    }

    fun dismissMiniPlayer() = _uiState.update { it.copy(miniPlayer = null) }

    fun toggleWatchlist(videoId: String) {
        val updated = _uiState.value.watchlistIds.toMutableSet()
        val added = if (updated.contains(videoId)) {
            updated.remove(videoId)
            false
        } else {
            updated.add(videoId)
            true
        }
        _uiState.update {
            it.copy(
                watchlistIds = updated,
                toastMessage = if (added) "Saved to Watchlist" else "Removed from Watchlist"
            )
        }
        viewModelScope.launch { storage.saveWatchlist(updated) }
    }

    fun recordHistory(video: VideoItem, progressFraction: Float, positionSec: Int, durationSec: Int) {
        val entry = WatchHistoryEntry(
            videoId = video.id,
            title = video.title,
            progressFraction = progressFraction.coerceIn(0f, 1f),
            positionSeconds = positionSec,
            durationSeconds = durationSec,
            updatedAtMillis = System.currentTimeMillis()
        )
        val merged = (listOf(entry) + _uiState.value.watchHistory.filterNot { it.videoId == video.id }).take(25)
        _uiState.update { it.copy(watchHistory = merged) }
        viewModelScope.launch { storage.saveHistory(merged) }
    }

    fun clearHistory() {
        _uiState.update { it.copy(watchHistory = emptyList(), toastMessage = "Watch history cleared") }
        viewModelScope.launch { storage.saveHistory(emptyList()) }
    }

    fun recordSourceOutcome(url: String, success: Boolean, latencyMs: Long = 220, reason: String = "") {
        if (success) {
            SmartBrainEngine.recordSuccess(url, latencyMs)
        } else {
            SmartBrainEngine.recordFailure(url, reason)
        }
        _uiState.update { it.copy(sourceMetrics = SmartBrainEngine.snapshotMetrics()) }
    }

    fun resetSmartBrain() {
        SmartBrainEngine.resetMetrics()
        _uiState.update {
            it.copy(
                sourceMetrics = SmartBrainEngine.snapshotMetrics(),
                healthReports = emptyList(),
                scanProgressText = "",
                toastMessage = "Playback diagnostics reset"
            )
        }
    }

    fun scanAllCatalogMovies() {
        if (_uiState.value.isScanningCatalog) return
        val itemsToScan = _uiState.value.catalog
        if (itemsToScan.isEmpty()) return
        _uiState.update {
            it.copy(
                isScanningCatalog = true,
                healthReports = emptyList(),
                scanProgressText = "Scanning 0/${itemsToScan.size} movies…"
            )
        }
        viewModelScope.launch {
            val collected = mutableListOf<com.example.data.model.MovieHealthReport>()
            val updatedCatalog = itemsToScan.toMutableList()
            for ((idx, item) in itemsToScan.withIndex()) {
                _uiState.update {
                    it.copy(scanProgressText = "Checking ${idx + 1}/${itemsToScan.size}: ${item.title}")
                }
                val report = SmartBrainEngine.scanMovie(item, maxProbes = 4)
                collected += report
                // If Smart Brain found a better working server, promote it to the front of this movie's sources
                val bestId = report.bestSourceId
                if (bestId != null) {
                    val expanded = EmbedParser.sanitizeAndExpandSources(
                        sources = item.sources,
                        imdbId = item.imdbId,
                        tmdbId = item.tmdbId,
                        isSeries = item.subCategory.equals("series", ignoreCase = true)
                    )
                    val promoted = expanded.sortedByDescending { if (it.id == bestId) 1 else 0 }
                    updatedCatalog[idx] = item.copy(sources = promoted)
                }
                _uiState.update {
                    it.copy(
                        healthReports = collected.toList(),
                        sourceMetrics = SmartBrainEngine.snapshotMetrics()
                    )
                }
            }
            val okCount = collected.count {
                it.overallStatus == com.example.data.model.ProbeStatus.OK ||
                    it.overallStatus == com.example.data.model.ProbeStatus.SLOW
            }
            val fixedCount = collected.count { it.autoFixed }
            _uiState.update {
                it.copy(
                    isScanningCatalog = false,
                    catalog = updatedCatalog.toList(),
                    healthReports = collected.toList(),
                    scanProgressText = "$okCount/${collected.size} OK • $fixedCount auto-fixed",
                    sourceMetrics = SmartBrainEngine.snapshotMetrics(),
                    toastMessage = "Scan complete: $okCount/${collected.size} movies OK ($fixedCount auto-fixed)"
                )
            }
        }
    }

    fun openAddVideoModal() = _uiState.update { it.copy(showAddVideoModal = true) }
    fun closeAddVideoModal() = _uiState.update { it.copy(showAddVideoModal = false) }

    fun addCustomVideo(
        title: String,
        description: String,
        category: VideoCategory,
        year: String,
        language: String,
        streamUrl: String
    ) {
        val cleanTitle = EmbedParser.sanitizeDisplayTitle(title)
        val parsed = EmbedParser.parseUserInput(streamUrl, label = "Added Stream")
        val allSources = listOf(parsed.source) + parsed.backupSources
        val item = VideoItem(
            id = "custom_${System.currentTimeMillis()}",
            title = cleanTitle,
            subtitle = parsed.detectedLabel,
            description = description.ifBlank { "Custom video added to your CinePulse library." },
            year = year.ifBlank { "2026" },
            duration = if (category == VideoCategory.CRICKET || category == VideoCategory.NEWS) "LIVE" else "HD",
            rating = "8.8",
            category = category,
            language = language.ifBlank { "English" },
            posterResId = CinePulseStorage.defaultPosterFor(category),
            sources = allSources,
            provider = "User Feed"
        )
        val newCatalog = listOf(item) + _uiState.value.catalog
        val customOnly = newCatalog.filter { it.id.startsWith("custom_") }
        _uiState.update {
            it.copy(
                catalog = newCatalog,
                showAddVideoModal = false,
                toastMessage = "Added \"$cleanTitle\" (${allSources.size} mirror${if (allSources.size == 1) "" else "s"})"
            )
        }
        viewModelScope.launch { storage.saveCustomVideos(customOnly) }
    }

    fun openDownloadModal(video: VideoItem) = _uiState.update { it.copy(downloadModalVideo = video) }
    fun closeDownloadModal() = _uiState.update { it.copy(downloadModalVideo = null) }

    fun startDownload(video: VideoItem, quality: String, sizeBytes: Long) {
        val existing = _uiState.value.downloads.any { it.videoId == video.id && it.quality == quality }
        if (existing) {
            _uiState.update {
                it.copy(downloadModalVideo = null, toastMessage = "Already saved in Downloads")
            }
            return
        }
        val dlId = "dl_${System.currentTimeMillis()}"
        val entry = OfflineSavedFile(
            id = dlId,
            videoId = video.id,
            title = video.title,
            quality = quality,
            sizeBytes = sizeBytes,
            progress = 0.08f,
            isCompleted = false,
            savedAtMillis = System.currentTimeMillis(),
            posterResId = video.posterResId,
            categoryLabel = video.category.label
        )
        _uiState.update {
            it.copy(
                downloads = listOf(entry) + it.downloads,
                downloadModalVideo = null,
                toastMessage = "Downloading ${video.title} ($quality)"
            )
        }
        viewModelScope.launch {
            var p = 0.12f
            while (p < 1f) {
                delay(260)
                p = (p + 0.18f).coerceAtMost(1f)
                _uiState.update { state ->
                    state.copy(
                        downloads = state.downloads.map { dl ->
                            if (dl.id == dlId) dl.copy(progress = p, isCompleted = p >= 1f) else dl
                        }
                    )
                }
            }
        }
    }

    fun removeDownload(downloadId: String) {
        _uiState.update {
            it.copy(
                downloads = it.downloads.filterNot { dl -> dl.id == downloadId },
                toastMessage = "Removed offline copy"
            )
        }
    }

    // Reels interactions
    fun toggleReelLike(reelId: String) {
        _uiState.update { state ->
            state.copy(
                reels = state.reels.map { r ->
                    if (r.id == reelId) {
                        val liked = !r.isLiked
                        r.copy(isLiked = liked, likesCount = r.likesCount + if (liked) 1 else -1)
                    } else r
                }
            )
        }
    }

    fun toggleReelSave(reelId: String) {
        _uiState.update { state ->
            state.copy(
                reels = state.reels.map { r ->
                    if (r.id == reelId) r.copy(isSaved = !r.isSaved) else r
                }
            )
        }
    }

    fun openVideoById(videoId: String) {
        _uiState.value.catalog.firstOrNull { it.id == videoId }?.let { openPlayer(it) }
    }

    // Social chat & calls
    fun openChat(friendId: String?) = _uiState.update { it.copy(activeChatFriendId = friendId) }

    fun sendDirectMessage(friendId: String, text: String) {
        val trimmed = text.trim()
        if (trimmed.isEmpty()) return
        val now = SimpleDateFormat("h:mm a", Locale.getDefault()).format(Date())
        val msg = ChatMessage(
            id = "dm_${System.currentTimeMillis()}",
            friendId = friendId,
            senderName = "You",
            text = trimmed,
            timestampLabel = now,
            isMine = true
        )
        _uiState.update { it.copy(messages = it.messages + msg) }

        val friend = _uiState.value.friends.firstOrNull { it.id == friendId } ?: return
        viewModelScope.launch {
            delay(950)
            val reply = ChatMessage(
                id = "dm_rep_${System.currentTimeMillis()}",
                friendId = friendId,
                senderName = friend.name,
                text = "Sounds good! Starting the stream on CinePulse.",
                timestampLabel = SimpleDateFormat("h:mm a", Locale.getDefault()).format(Date()),
                isMine = false
            )
            _uiState.update { it.copy(messages = it.messages + reply) }
        }
    }

    fun addFriend(name: String, handle: String) {
        val cleanName = name.trim()
        if (cleanName.isEmpty()) return
        val initials = cleanName.split(" ")
            .filter { it.isNotBlank() }
            .take(2)
            .joinToString("") { it.first().uppercase() }
            .ifEmpty { "CP" }
        val colors = listOf(0xFFE11D48, 0xFF10B981, 0xFFF59E0B, 0xFF38BDF8, 0xFFA855F7)
        val friend = SocialFriend(
            id = "fr_${System.currentTimeMillis()}",
            name = cleanName,
            handle = if (handle.startsWith("@")) handle.trim() else "@${handle.trim().ifEmpty { cleanName.lowercase().replace(" ", ".") }}",
            statusText = "Online • Added to circle",
            isOnline = true,
            initials = initials,
            accentHex = colors.random()
        )
        _uiState.update {
            it.copy(friends = listOf(friend) + it.friends, toastMessage = "$cleanName added")
        }
    }

    fun startCall(friend: SocialFriend, isVideo: Boolean) {
        _uiState.update {
            it.copy(activeCall = CallSession(friend = friend, isVideo = isVideo, isCameraOn = isVideo))
        }
    }

    fun toggleCallMute() = _uiState.update { s ->
        s.activeCall?.let { s.copy(activeCall = it.copy(isMuted = !it.isMuted)) } ?: s
    }

    fun toggleCallSpeaker() = _uiState.update { s ->
        s.activeCall?.let { s.copy(activeCall = it.copy(isSpeakerOn = !it.isSpeakerOn)) } ?: s
    }

    fun toggleCallCamera() = _uiState.update { s ->
        s.activeCall?.let { s.copy(activeCall = it.copy(isCameraOn = !it.isCameraOn)) } ?: s
    }

    fun tickCallTimer() = _uiState.update { s ->
        s.activeCall?.let { s.copy(activeCall = it.copy(elapsedSeconds = it.elapsedSeconds + 1)) } ?: s
    }

    fun endCall() = _uiState.update { it.copy(activeCall = null) }

    // Watch Party
    fun startWatchPartyWith(video: VideoItem) {
        val code = "CP-${Random.nextInt(1000, 9999)}"
        _uiState.update { state ->
            state.copy(
                activeTab = ActiveTab.PARTY,
                activePlayerVideo = null,
                watchParty = state.watchParty.copy(
                    roomCode = code,
                    video = video,
                    isPlaying = true,
                    positionSeconds = 0,
                    messages = listOf(
                        ChatMessage(
                            id = "sys_${System.currentTimeMillis()}",
                            friendId = "party",
                            senderName = "CinePulse",
                            text = "Party room $code created for ${video.title}.",
                            timestampLabel = "Now",
                            isMine = false,
                            isSystem = true
                        )
                    ) + state.watchParty.messages.take(12)
                )
            )
        }
    }

    fun joinWatchPartyRoom(code: String) {
        val clean = code.trim().uppercase(Locale.ROOT).ifEmpty { return }
        _uiState.update { state ->
            state.copy(
                watchParty = state.watchParty.copy(
                    roomCode = clean,
                    isHost = false,
                    isConnected = true,
                    messages = state.watchParty.messages + ChatMessage(
                        id = "join_${System.currentTimeMillis()}",
                        friendId = "party",
                        senderName = "CinePulse",
                        text = "Synced into room $clean.",
                        timestampLabel = "Now",
                        isMine = false,
                        isSystem = true
                    )
                ),
                toastMessage = "Joined room $clean"
            )
        }
    }

    fun togglePartyPlayback() = _uiState.update { s ->
        s.copy(watchParty = s.watchParty.copy(isPlaying = !s.watchParty.isPlaying))
    }

    fun sendPartyMessage(text: String) {
        val trimmed = text.trim()
        if (trimmed.isEmpty()) return
        val msg = ChatMessage(
            id = "pm_${System.currentTimeMillis()}",
            friendId = "party",
            senderName = "You",
            text = trimmed,
            timestampLabel = SimpleDateFormat("h:mm a", Locale.getDefault()).format(Date()),
            isMine = true
        )
        _uiState.update { s ->
            s.copy(watchParty = s.watchParty.copy(messages = s.watchParty.messages + msg))
        }
    }

    fun sendPartyReaction(emoji: String) {
        val reaction = PartyReaction(
            id = "rx_${System.currentTimeMillis()}_${Random.nextInt(999)}",
            emoji = emoji,
            sender = "You",
            offsetFraction = Random.nextFloat() * 0.7f + 0.15f
        )
        _uiState.update { s ->
            s.copy(watchParty = s.watchParty.copy(reactions = (s.watchParty.reactions + reaction).takeLast(12)))
        }
        viewModelScope.launch {
            delay(2200)
            _uiState.update { s ->
                s.copy(watchParty = s.watchParty.copy(reactions = s.watchParty.reactions.filterNot { it.id == reaction.id }))
            }
        }
    }

    fun setPartyVideo(video: VideoItem) = _uiState.update { s ->
        s.copy(watchParty = s.watchParty.copy(video = video, isPlaying = true, positionSeconds = 0))
    }

    // Settings
    fun setDataSaverMode(mode: DataSaverMode) {
        _uiState.update { it.copy(dataSaverMode = mode, toastMessage = "Data mode: ${mode.label}") }
        viewModelScope.launch { storage.saveDataSaver(mode) }
    }

    fun setAutoplayEnabled(enabled: Boolean) {
        _uiState.update { it.copy(autoplayEnabled = enabled) }
        viewModelScope.launch { storage.saveAutoplay(enabled) }
    }

    fun setCustomBackendOrigin(origin: String) {
        val clean = origin.trim()
        _uiState.update { it.copy(customBackendOrigin = clean, toastMessage = "Cloud origin updated") }
        viewModelScope.launch { storage.saveBackendOrigin(clean) }
    }

    fun clearToast() = _uiState.update { it.copy(toastMessage = null) }
}
