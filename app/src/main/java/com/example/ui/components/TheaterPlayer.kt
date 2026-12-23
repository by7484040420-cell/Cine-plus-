package com.example.ui.components

import android.content.Intent
import android.media.MediaPlayer
import android.net.Uri
import android.widget.VideoView
import androidx.activity.compose.BackHandler
import androidx.compose.animation.AnimatedVisibility
import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.aspectRatio
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.statusBarsPadding
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.LazyRow
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.rounded.ArrowBack
import androidx.compose.material.icons.rounded.AutoFixHigh
import androidx.compose.material.icons.rounded.Bookmark
import androidx.compose.material.icons.rounded.BookmarkBorder
import androidx.compose.material.icons.rounded.CheckCircle
import androidx.compose.material.icons.rounded.Close
import androidx.compose.material.icons.rounded.Download
import androidx.compose.material.icons.rounded.ErrorOutline
import androidx.compose.material.icons.rounded.ExpandLess
import androidx.compose.material.icons.rounded.ExpandMore
import androidx.compose.material.icons.rounded.Forward10
import androidx.compose.material.icons.rounded.Groups
import androidx.compose.material.icons.rounded.Pause
import androidx.compose.material.icons.rounded.PictureInPictureAlt
import androidx.compose.material.icons.rounded.PlayArrow
import androidx.compose.material.icons.rounded.Refresh
import androidx.compose.material.icons.rounded.Replay10
import androidx.compose.material.icons.rounded.Share
import androidx.compose.material.icons.rounded.Speed
import androidx.compose.material.icons.rounded.Star
import androidx.compose.material.icons.rounded.Tune
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.LinearProgressIndicator
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Slider
import androidx.compose.material3.SliderDefaults
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.minimumInteractiveComponentSize
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableFloatStateOf
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateMapOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.viewinterop.AndroidView
import com.example.data.model.ProbeStatus
import com.example.data.model.SourceProbeResult
import com.example.data.model.StreamSource
import com.example.data.model.StreamSourceType
import com.example.data.model.VideoItem
import com.example.ui.theme.AmberAccent
import com.example.ui.theme.AmberLight
import com.example.ui.theme.EmeraldAccent
import com.example.ui.theme.EmeraldLight
import com.example.ui.theme.ObsidianBg
import com.example.ui.theme.ObsidianBorder
import com.example.ui.theme.ObsidianBorderStrong
import com.example.ui.theme.ObsidianCard
import com.example.ui.theme.ObsidianCardElevated
import com.example.ui.theme.RubyBright
import com.example.ui.theme.RubyPrimary
import com.example.ui.theme.TextMuted
import com.example.ui.theme.TextPrimary
import com.example.ui.theme.TextSecondary
import com.example.utils.EmbedParser
import com.example.utils.SmartBrainEngine
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch

@Composable
fun TheaterPlayerScreen(
    video: VideoItem,
    isOnline: Boolean,
    isSaved: Boolean,
    relatedVideos: List<VideoItem>,
    onBack: () -> Unit,
    onMinimize: (progressFraction: Float, isPlaying: Boolean) -> Unit,
    onToggleSave: () -> Unit,
    onDownloadClick: () -> Unit,
    onStartParty: () -> Unit,
    onSelectRelated: (VideoItem) -> Unit,
    onRecordOutcome: (url: String, success: Boolean, latencyMs: Long, reason: String) -> Unit,
    onRecordHistory: (progress: Float, positionSec: Int, durationSec: Int) -> Unit
) {
    val context = LocalContext.current
    val scope = rememberCoroutineScope()

    val rankedSources = remember(video.id, video.sources, video.imdbId, video.tmdbId) {
        val expanded = EmbedParser.sanitizeAndExpandSources(
            sources = video.sources,
            imdbId = video.imdbId,
            tmdbId = video.tmdbId,
            isSeries = video.subCategory.equals("series", ignoreCase = true)
        )
        SmartBrainEngine.rankSources(expanded)
    }

    var activeSourceIndex by remember(video.id) { mutableIntStateOf(0) }
    val activeSource = rankedSources.getOrNull(activeSourceIndex)
    var reloadNonce by remember(video.id) { mutableIntStateOf(0) }

    var isPlaying by remember(video.id) { mutableStateOf(true) }
    var isBuffering by remember(video.id, activeSourceIndex, reloadNonce) { mutableStateOf(true) }
    var autoFailoverCount by remember(video.id) { mutableIntStateOf(0) }
    var playbackStatusNote by remember(video.id) { mutableStateOf("") }
    var currentProbeStatus by remember(video.id, activeSourceIndex) { mutableStateOf(ProbeStatus.UNKNOWN) }
    var currentLatencyMs by remember(video.id, activeSourceIndex) { mutableStateOf(0L) }
    var diagnosticsExpanded by remember(video.id) { mutableStateOf(false) }
    var autoFixRunning by remember(video.id) { mutableStateOf(false) }
    val probeResults = remember(video.id) { mutableStateMapOf<String, SourceProbeResult>() }

    var positionMs by remember(video.id) { mutableIntStateOf(0) }
    var durationMs by remember(video.id) { mutableIntStateOf(180_000) }
    var speed by remember { mutableFloatStateOf(1f) }
    var videoViewRef by remember { mutableStateOf<VideoView?>(null) }

    val isEmbedSource = activeSource != null &&
        (activeSource.type == StreamSourceType.EMBED || activeSource.type == StreamSourceType.ARCHIVE)
    val usePreviewFallback = !isOnline || activeSource == null || activeSource.type == StreamSourceType.PREVIEW

    BackHandler { onBack() }

    val progressFraction = if (durationMs > 0) (positionMs.toFloat() / durationMs.toFloat()).coerceIn(0f, 1f) else 0f

    fun switchToNextWorkingMirror(reason: String, failedSource: StreamSource?) {
        if (failedSource != null) {
            onRecordOutcome(failedSource.url, false, 0, reason)
            probeResults[failedSource.id] = SourceProbeResult(
                sourceId = failedSource.id,
                label = failedSource.label,
                host = SmartBrainEngine.extractHost(failedSource.url),
                url = failedSource.url,
                status = if (reason.contains("404") || reason.contains("not found", ignoreCase = true)) {
                    ProbeStatus.NOT_FOUND
                } else {
                    ProbeStatus.DEAD
                },
                reason = reason
            )
        }
        val maxAutoTries = (rankedSources.size - 1).coerceAtMost(8)
        if (autoFailoverCount < maxAutoTries && activeSourceIndex + 1 < rankedSources.size) {
            val nextIdx = activeSourceIndex + 1
            val nextSrc = rankedSources[nextIdx]
            autoFailoverCount++
            activeSourceIndex = nextIdx
            playbackStatusNote = "Skipped ${failedSource?.label ?: "mirror"} ($reason) → Switched to ${nextSrc.label}"
            currentProbeStatus = ProbeStatus.UNKNOWN
            isBuffering = true
        } else {
            currentProbeStatus = ProbeStatus.NOT_FOUND
            playbackStatusNote = "Mirror failed ($reason). Tap Auto-Fix or choose another backup server below."
            isBuffering = false
        }
    }

    fun runAutoFixScan() {
        if (autoFixRunning || rankedSources.isEmpty()) return
        autoFixRunning = true
        playbackStatusNote = "Smart Brain checking all backup servers…"
        scope.launch {
            var foundIdx: Int? = null
            var bestLatency = Long.MAX_VALUE
            val candidates = rankedSources.withIndex()
                .filter { it.value.type != StreamSourceType.PREVIEW }
                .take(10)
            for ((idx, src) in candidates) {
                val res = SmartBrainEngine.probeSource(src, timeoutMs = 4000)
                probeResults[src.id] = res
                if (res.status == ProbeStatus.OK || res.status == ProbeStatus.SLOW) {
                    val score = (if (res.status == ProbeStatus.OK) 0L else 1000L) + res.latencyMs
                    if (score < bestLatency) {
                        bestLatency = score
                        foundIdx = idx
                    }
                    if (res.status == ProbeStatus.OK && res.latencyMs < 1600L) break
                }
            }
            autoFixRunning = false
            if (foundIdx != null) {
                val winner = rankedSources[foundIdx]
                val winRes = probeResults[winner.id]
                activeSourceIndex = foundIdx
                reloadNonce++
                currentProbeStatus = winRes?.status ?: ProbeStatus.OK
                currentLatencyMs = winRes?.latencyMs ?: 0L
                playbackStatusNote = "Auto-Fixed → ${winner.label} (${currentLatencyMs}ms)"
                isBuffering = true
            } else {
                playbackStatusNote = "No direct HTTP-200 mirror responded. Try tapping servers directly in WebView."
            }
        }
    }

    // Progress tick when in preview or native VideoView mode
    LaunchedEffect(video.id, isPlaying, usePreviewFallback, isEmbedSource, speed) {
        if (isEmbedSource) {
            return@LaunchedEffect
        }
        while (true) {
            delay(500)
            if (isPlaying) {
                if (usePreviewFallback) {
                    positionMs = (positionMs + (500 * speed).toInt()).coerceAtMost(durationMs)
                    isBuffering = false
                } else {
                    val vv = videoViewRef
                    if (vv != null && vv.duration > 0) {
                        durationMs = vv.duration
                        positionMs = vv.currentPosition
                    }
                }
            }
            if (positionMs > 0 && positionMs % 5000 < 550) {
                onRecordHistory(progressFraction, positionMs / 1000, (durationMs / 1000).coerceAtLeast(1))
            }
        }
    }

    Column(
        modifier = Modifier
            .fillMaxSize()
            .background(ObsidianBg)
            .statusBarsPadding()
            .testTag("theater_player_screen")
    ) {
        // Video Stage
        Box(
            modifier = Modifier
                .fillMaxWidth()
                .aspectRatio(16f / 9f)
                .background(Color.Black)
        ) {
            when {
                !usePreviewFallback && isEmbedSource && activeSource != null -> {
                    EmbedWebViewPlayer(
                        url = activeSource.url,
                        reloadNonce = reloadNonce,
                        onLoaded = { latency ->
                            isBuffering = false
                            currentLatencyMs = latency
                            currentProbeStatus = if (latency > 3200L) ProbeStatus.SLOW else ProbeStatus.OK
                            onRecordOutcome(activeSource.url, true, latency, "")
                            probeResults[activeSource.id] = SourceProbeResult(
                                sourceId = activeSource.id,
                                label = activeSource.label,
                                host = SmartBrainEngine.extractHost(activeSource.url),
                                url = activeSource.url,
                                status = currentProbeStatus,
                                httpCode = 200,
                                latencyMs = latency,
                                reason = "Loaded in WebView"
                            )
                        },
                        onFailed = { reason, _ ->
                            switchToNextWorkingMirror(reason, activeSource)
                        },
                        modifier = Modifier.fillMaxSize()
                    )
                }

                !usePreviewFallback && activeSource != null -> {
                    val startTime = remember(activeSource.url, reloadNonce) { System.currentTimeMillis() }
                    AndroidView(
                        modifier = Modifier.fillMaxSize(),
                        factory = { ctx ->
                            VideoView(ctx).apply {
                                videoViewRef = this
                                setVideoURI(Uri.parse(activeSource.url))
                                setOnPreparedListener { mp: MediaPlayer ->
                                    mp.isLooping = video.isLive
                                    runCatching {
                                        mp.playbackParams = mp.playbackParams.setSpeed(speed)
                                    }
                                    val latency = (System.currentTimeMillis() - startTime).coerceAtLeast(20L)
                                    isBuffering = false
                                    currentLatencyMs = latency
                                    currentProbeStatus = if (latency > 3200L) ProbeStatus.SLOW else ProbeStatus.OK
                                    durationMs = mp.duration.coerceAtLeast(1_000)
                                    onRecordOutcome(activeSource.url, true, latency, "")
                                    if (isPlaying) start()
                                }
                                setOnErrorListener { _, _, extra ->
                                    switchToNextWorkingMirror("Video error $extra", activeSource)
                                    true
                                }
                            }
                        },
                        update = { vv ->
                            videoViewRef = vv
                            if (isPlaying && !vv.isPlaying) {
                                runCatching { vv.start() }
                            } else if (!isPlaying && vv.isPlaying) {
                                runCatching { vv.pause() }
                            }
                        }
                    )
                }

                else -> {
                    Image(
                        painter = painterResource(id = video.posterResId),
                        contentDescription = video.title,
                        contentScale = ContentScale.Crop,
                        modifier = Modifier.fillMaxSize()
                    )
                    Box(
                        modifier = Modifier
                            .fillMaxSize()
                            .background(
                                Brush.verticalGradient(
                                    listOf(Color(0x66000000), Color(0x33000000), Color(0xCC060609))
                                )
                            )
                    )
                }
            }

            if (isBuffering && !usePreviewFallback) {
                Surface(
                    color = Color(0xAA000000),
                    shape = RoundedCornerShape(12.dp),
                    modifier = Modifier.align(Alignment.Center)
                ) {
                    Row(
                        modifier = Modifier.padding(horizontal = 14.dp, vertical = 10.dp),
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.spacedBy(10.dp)
                    ) {
                        CircularProgressIndicator(
                            color = RubyBright,
                            strokeWidth = 2.5.dp,
                            modifier = Modifier.size(20.dp)
                        )
                        Text(
                            text = "Loading ${activeSource?.label ?: "stream"}…",
                            style = MaterialTheme.typography.labelMedium,
                            color = Color.White
                        )
                    }
                }
            }

            // Top overlay bar inside player (kept compact so embed controls remain accessible)
            Row(
                modifier = Modifier
                    .fillMaxWidth()
                    .align(Alignment.TopCenter)
                    .background(Brush.verticalGradient(listOf(Color(0xAA000000), Color.Transparent)))
                    .padding(horizontal = 6.dp, vertical = 2.dp),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.SpaceBetween
            ) {
                IconButton(
                    onClick = onBack,
                    modifier = Modifier.testTag("player_back_button")
                ) {
                    Icon(
                        imageVector = Icons.AutoMirrored.Rounded.ArrowBack,
                        contentDescription = "Back",
                        tint = Color.White
                    )
                }
                if (video.isLive) {
                    LivePulseBadge(video.liveScoreBadge.ifBlank { "LIVE" })
                } else if (activeSource != null) {
                    Surface(
                        color = Color(0xBB12121A),
                        shape = RoundedCornerShape(999.dp)
                    ) {
                        Text(
                            text = when {
                                usePreviewFallback -> "PREVIEW"
                                isEmbedSource -> "WEBVIEW • ${activeSource.quality}"
                                else -> activeSource.quality
                            },
                            style = MaterialTheme.typography.labelSmall,
                            color = EmeraldLight,
                            modifier = Modifier.padding(horizontal = 10.dp, vertical = 4.dp)
                        )
                    }
                }
                IconButton(
                    onClick = { onMinimize(progressFraction, isPlaying) },
                    modifier = Modifier.testTag("player_minimize_button")
                ) {
                    Icon(
                        imageVector = Icons.Rounded.PictureInPictureAlt,
                        contentDescription = "Minimize to mini player",
                        tint = Color.White
                    )
                }
            }

            // Transport controls ONLY for native VideoView/Preview (don't block iframe player clicks!)
            if (!isEmbedSource || usePreviewFallback) {
                Row(
                    modifier = Modifier.align(Alignment.Center),
                    horizontalArrangement = Arrangement.spacedBy(20.dp),
                    verticalAlignment = Alignment.CenterVertically
                ) {
                    IconButton(
                        onClick = {
                            val target = (positionMs - 10_000).coerceAtLeast(0)
                            positionMs = target
                            if (!usePreviewFallback) runCatching { videoViewRef?.seekTo(target) }
                        },
                        modifier = Modifier
                            .clip(CircleShape)
                            .background(Color(0x88000000))
                            .testTag("player_rewind_button")
                    ) {
                        Icon(
                            imageVector = Icons.Rounded.Replay10,
                            contentDescription = "Rewind 10 seconds",
                            tint = Color.White,
                            modifier = Modifier.size(26.dp)
                        )
                    }
                    IconButton(
                        onClick = { isPlaying = !isPlaying },
                        modifier = Modifier
                            .size(58.dp)
                            .clip(CircleShape)
                            .background(RubyPrimary.copy(alpha = 0.92f))
                            .testTag("player_play_pause_button")
                    ) {
                        Icon(
                            imageVector = if (isPlaying) Icons.Rounded.Pause else Icons.Rounded.PlayArrow,
                            contentDescription = if (isPlaying) "Pause" else "Play",
                            tint = Color.White,
                            modifier = Modifier.size(34.dp)
                        )
                    }
                    IconButton(
                        onClick = {
                            val target = (positionMs + 10_000).coerceAtMost(durationMs)
                            positionMs = target
                            if (!usePreviewFallback) runCatching { videoViewRef?.seekTo(target) }
                        },
                        modifier = Modifier
                            .clip(CircleShape)
                            .background(Color(0x88000000))
                            .testTag("player_forward_button")
                    ) {
                        Icon(
                            imageVector = Icons.Rounded.Forward10,
                            contentDescription = "Forward 10 seconds",
                            tint = Color.White,
                            modifier = Modifier.size(26.dp)
                        )
                    }
                }

                Column(
                    modifier = Modifier
                        .fillMaxWidth()
                        .align(Alignment.BottomCenter)
                        .background(Brush.verticalGradient(listOf(Color.Transparent, Color(0xCC060609))))
                        .padding(horizontal = 12.dp, vertical = 4.dp)
                ) {
                    Row(
                        modifier = Modifier.fillMaxWidth(),
                        horizontalArrangement = Arrangement.SpaceBetween,
                        verticalAlignment = Alignment.CenterVertically
                    ) {
                        Text(
                            text = "${formatTimeMs(positionMs)} / ${if (video.isLive) "LIVE" else formatTimeMs(durationMs)}",
                            style = MaterialTheme.typography.labelMedium,
                            color = TextPrimary
                        )
                        Text(
                            text = "${speed}x",
                            style = MaterialTheme.typography.labelMedium,
                            color = RubyBright,
                            modifier = Modifier
                                .minimumInteractiveComponentSize()
                                .clip(RoundedCornerShape(6.dp))
                                .clickable {
                                    speed = when (speed) {
                                        1f -> 1.25f
                                        1.25f -> 1.5f
                                        1.5f -> 2f
                                        else -> 1f
                                    }
                                }
                                .padding(horizontal = 8.dp, vertical = 2.dp)
                        )
                    }
                    Slider(
                        value = progressFraction,
                        onValueChange = { frac ->
                            val target = (frac * durationMs).toInt()
                            positionMs = target
                            if (!usePreviewFallback) runCatching { videoViewRef?.seekTo(target) }
                        },
                        colors = SliderDefaults.colors(
                            thumbColor = RubyBright,
                            activeTrackColor = RubyPrimary,
                            inactiveTrackColor = Color(0x55FFFFFF)
                        ),
                        modifier = Modifier.height(28.dp)
                    )
                }
            }
        }

        // Smart Brain Diagnostics & Auto-Fix Bar + Metadata
        LazyColumn(
            modifier = Modifier
                .fillMaxWidth()
                .weight(1f),
            contentPadding = PaddingValues(16.dp),
            verticalArrangement = Arrangement.spacedBy(14.dp)
        ) {
            // Smart Brain Diagnostics Strip
            item {
                val statusColor = when (currentProbeStatus) {
                    ProbeStatus.OK -> EmeraldLight
                    ProbeStatus.SLOW -> AmberLight
                    ProbeStatus.NOT_FOUND, ProbeStatus.DEAD -> RubyBright
                    ProbeStatus.BLOCKED -> AmberAccent
                    ProbeStatus.UNKNOWN -> TextSecondary
                }
                val statusLabel = when {
                    autoFixRunning -> "SCANNING"
                    currentProbeStatus == ProbeStatus.OK && currentLatencyMs > 0 -> "OK • ${currentLatencyMs}ms"
                    currentProbeStatus == ProbeStatus.SLOW && currentLatencyMs > 0 -> "SLOW • ${currentLatencyMs}ms"
                    currentProbeStatus != ProbeStatus.UNKNOWN -> currentProbeStatus.label.uppercase()
                    isBuffering -> "LOADING"
                    else -> "READY"
                }

                Surface(
                    color = ObsidianCard,
                    shape = RoundedCornerShape(14.dp),
                    modifier = Modifier
                        .fillMaxWidth()
                        .border(1.dp, ObsidianBorderStrong, RoundedCornerShape(14.dp))
                ) {
                    Column(
                        modifier = Modifier.padding(12.dp),
                        verticalArrangement = Arrangement.spacedBy(10.dp)
                    ) {
                        Row(
                            modifier = Modifier
                                .fillMaxWidth()
                                .clickable { diagnosticsExpanded = !diagnosticsExpanded },
                            horizontalArrangement = Arrangement.SpaceBetween,
                            verticalAlignment = Alignment.CenterVertically
                        ) {
                            Row(
                                verticalAlignment = Alignment.CenterVertically,
                                horizontalArrangement = Arrangement.spacedBy(8.dp)
                            ) {
                                Icon(
                                    imageVector = Icons.Rounded.Speed,
                                    contentDescription = null,
                                    tint = RubyBright,
                                    modifier = Modifier.size(18.dp)
                                )
                                Text(
                                    text = "Smart Brain Diagnostics",
                                    style = MaterialTheme.typography.titleSmall,
                                    fontWeight = FontWeight.SemiBold,
                                    color = TextPrimary
                                )
                                Surface(
                                    color = statusColor.copy(alpha = 0.16f),
                                    shape = RoundedCornerShape(999.dp)
                                ) {
                                    Text(
                                        text = statusLabel,
                                        style = MaterialTheme.typography.labelSmall,
                                        color = statusColor,
                                        fontWeight = FontWeight.Bold,
                                        modifier = Modifier.padding(horizontal = 8.dp, vertical = 3.dp)
                                    )
                                }
                            }
                            Icon(
                                imageVector = if (diagnosticsExpanded) Icons.Rounded.ExpandLess else Icons.Rounded.ExpandMore,
                                contentDescription = "Toggle diagnostics",
                                tint = TextMuted,
                                modifier = Modifier.size(20.dp)
                            )
                        }

                        Row(
                            modifier = Modifier.fillMaxWidth(),
                            horizontalArrangement = Arrangement.spacedBy(8.dp),
                            verticalAlignment = Alignment.CenterVertically
                        ) {
                            Surface(
                                color = RubyPrimary.copy(alpha = 0.2f),
                                shape = RoundedCornerShape(10.dp),
                                modifier = Modifier
                                    .minimumInteractiveComponentSize()
                                    .clip(RoundedCornerShape(10.dp))
                                    .border(1.dp, RubyBright.copy(alpha = 0.5f), RoundedCornerShape(10.dp))
                                    .clickable(enabled = !autoFixRunning) { runAutoFixScan() }
                                    .testTag("player_autofix_button")
                            ) {
                                Row(
                                    modifier = Modifier.padding(horizontal = 12.dp, vertical = 8.dp),
                                    verticalAlignment = Alignment.CenterVertically,
                                    horizontalArrangement = Arrangement.spacedBy(6.dp)
                                ) {
                                    Icon(
                                        imageVector = Icons.Rounded.AutoFixHigh,
                                        contentDescription = "Auto-fix broken stream",
                                        tint = RubyBright,
                                        modifier = Modifier.size(16.dp)
                                    )
                                    Text(
                                        text = if (autoFixRunning) "Fixing…" else "Auto-Fix",
                                        style = MaterialTheme.typography.labelMedium,
                                        fontWeight = FontWeight.SemiBold,
                                        color = TextPrimary
                                    )
                                }
                            }

                            Surface(
                                color = ObsidianCardElevated,
                                shape = RoundedCornerShape(10.dp),
                                modifier = Modifier
                                    .minimumInteractiveComponentSize()
                                    .clip(RoundedCornerShape(10.dp))
                                    .border(1.dp, ObsidianBorder, RoundedCornerShape(10.dp))
                                    .clickable {
                                        reloadNonce++
                                        playbackStatusNote = ""
                                        isBuffering = true
                                    }
                                    .testTag("player_retry_button")
                            ) {
                                Row(
                                    modifier = Modifier.padding(horizontal = 12.dp, vertical = 8.dp),
                                    verticalAlignment = Alignment.CenterVertically,
                                    horizontalArrangement = Arrangement.spacedBy(5.dp)
                                ) {
                                    Icon(
                                        imageVector = Icons.Rounded.Refresh,
                                        contentDescription = "Retry current mirror",
                                        tint = TextPrimary,
                                        modifier = Modifier.size(16.dp)
                                    )
                                    Text(
                                        text = "Retry",
                                        style = MaterialTheme.typography.labelMedium,
                                        color = TextPrimary
                                    )
                                }
                            }

                            Surface(
                                color = ObsidianCardElevated,
                                shape = RoundedCornerShape(10.dp),
                                modifier = Modifier
                                    .weight(1f)
                                    .minimumInteractiveComponentSize()
                                    .clip(RoundedCornerShape(10.dp))
                                    .border(1.dp, ObsidianBorder, RoundedCornerShape(10.dp))
                                    .clickable {
                                        if (rankedSources.isNotEmpty()) {
                                            activeSourceIndex = (activeSourceIndex + 1) % rankedSources.size
                                            reloadNonce++
                                            playbackStatusNote = ""
                                            isBuffering = true
                                        }
                                    }
                                    .testTag("player_next_mirror_button")
                            ) {
                                Text(
                                    text = "Feed ${activeSourceIndex + 1}/${rankedSources.size} • Next",
                                    style = MaterialTheme.typography.labelMedium,
                                    color = EmeraldLight,
                                    maxLines = 1,
                                    overflow = TextOverflow.Ellipsis,
                                    modifier = Modifier.padding(horizontal = 12.dp, vertical = 8.dp)
                                )
                            }
                        }

                        if (playbackStatusNote.isNotBlank()) {
                            Text(
                                text = playbackStatusNote,
                                style = MaterialTheme.typography.bodySmall,
                                color = AmberLight
                            )
                        }

                        AnimatedVisibility(visible = diagnosticsExpanded) {
                            Column(verticalArrangement = Arrangement.spacedBy(6.dp)) {
                                rankedSources.take(12).forEachIndexed { idx, src ->
                                    val res = probeResults[src.id]
                                    val rowColor = when (res?.status) {
                                        ProbeStatus.OK -> EmeraldLight
                                        ProbeStatus.SLOW -> AmberLight
                                        ProbeStatus.NOT_FOUND, ProbeStatus.DEAD -> RubyBright
                                        ProbeStatus.BLOCKED -> AmberAccent
                                        else -> TextMuted
                                    }
                                    Row(
                                        modifier = Modifier
                                            .fillMaxWidth()
                                            .clip(RoundedCornerShape(8.dp))
                                            .background(if (idx == activeSourceIndex) RubyPrimary.copy(alpha = 0.14f) else ObsidianCardElevated)
                                            .clickable {
                                                activeSourceIndex = idx
                                                reloadNonce++
                                                playbackStatusNote = ""
                                                isBuffering = true
                                            }
                                            .padding(horizontal = 10.dp, vertical = 7.dp),
                                        horizontalArrangement = Arrangement.SpaceBetween,
                                        verticalAlignment = Alignment.CenterVertically
                                    ) {
                                        Row(
                                            verticalAlignment = Alignment.CenterVertically,
                                            horizontalArrangement = Arrangement.spacedBy(6.dp),
                                            modifier = Modifier.weight(1f)
                                        ) {
                                            Icon(
                                                imageVector = if (res?.status == ProbeStatus.NOT_FOUND || res?.status == ProbeStatus.DEAD) {
                                                    Icons.Rounded.ErrorOutline
                                                } else {
                                                    Icons.Rounded.CheckCircle
                                                },
                                                contentDescription = null,
                                                tint = rowColor,
                                                modifier = Modifier.size(14.dp)
                                            )
                                            Text(
                                                text = "Feed ${idx + 1} · ${src.label}",
                                                style = MaterialTheme.typography.bodySmall,
                                                color = TextPrimary,
                                                maxLines = 1,
                                                overflow = TextOverflow.Ellipsis
                                            )
                                        }
                                        Text(
                                            text = res?.let { "${it.status.label}${if (it.latencyMs > 0) " ${it.latencyMs}ms" else ""}" }
                                                ?: SmartBrainEngine.extractHost(src.url).take(14),
                                            style = MaterialTheme.typography.labelSmall,
                                            color = rowColor
                                        )
                                    }
                                }
                            }
                        }
                    }
                }
            }

            // Title & Metadata
            item {
                Column {
                    Text(
                        text = video.title,
                        style = MaterialTheme.typography.headlineLarge,
                        color = TextPrimary
                    )
                    Spacer(modifier = Modifier.height(4.dp))
                    Row(
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.spacedBy(8.dp)
                    ) {
                        Icon(
                            imageVector = Icons.Rounded.Star,
                            contentDescription = null,
                            tint = AmberAccent,
                            modifier = Modifier.size(15.dp)
                        )
                        Text(video.rating, style = MaterialTheme.typography.labelMedium, color = AmberLight)
                        Text("•", color = TextMuted)
                        Text(video.year, style = MaterialTheme.typography.labelMedium, color = TextSecondary)
                        if (video.imdbId.isNotBlank()) {
                            Text("•", color = TextMuted)
                            Text(video.imdbId, style = MaterialTheme.typography.labelSmall, color = TextMuted)
                        }
                        Text("•", color = TextMuted)
                        Text(video.language, style = MaterialTheme.typography.bodySmall, color = TextSecondary, maxLines = 1, overflow = TextOverflow.Ellipsis)
                    }
                    Spacer(modifier = Modifier.height(8.dp))
                    Text(
                        text = video.description,
                        style = MaterialTheme.typography.bodyMedium,
                        color = TextSecondary
                    )
                }
            }

            // Action row
            item {
                Row(
                    modifier = Modifier.fillMaxWidth(),
                    horizontalArrangement = Arrangement.spacedBy(8.dp)
                ) {
                    EmeraldPillButton(
                        text = "Watch Party",
                        icon = Icons.Rounded.Groups,
                        onClick = onStartParty,
                        modifier = Modifier
                            .weight(1f)
                            .testTag("player_party_button")
                    )
                    GlassActionButton(
                        text = "Save",
                        icon = Icons.Rounded.Download,
                        onClick = onDownloadClick,
                        modifier = Modifier.testTag("player_download_button")
                    )
                    IconButton(
                        onClick = onToggleSave,
                        modifier = Modifier
                            .clip(RoundedCornerShape(14.dp))
                            .background(ObsidianCardElevated)
                            .border(1.dp, ObsidianBorderStrong, RoundedCornerShape(14.dp))
                    ) {
                        Icon(
                            imageVector = if (isSaved) Icons.Rounded.Bookmark else Icons.Rounded.BookmarkBorder,
                            contentDescription = "Save to watchlist",
                            tint = if (isSaved) RubyBright else TextPrimary
                        )
                    }
                    IconButton(
                        onClick = {
                            val sendIntent = Intent(Intent.ACTION_SEND).apply {
                                type = "text/plain"
                                putExtra(Intent.EXTRA_TEXT, "Watch ${video.title} on CinePulse!")
                            }
                            runCatching {
                                context.startActivity(Intent.createChooser(sendIntent, "Share via"))
                            }
                        },
                        modifier = Modifier
                            .clip(RoundedCornerShape(14.dp))
                            .background(ObsidianCardElevated)
                            .border(1.dp, ObsidianBorderStrong, RoundedCornerShape(14.dp))
                    ) {
                        Icon(
                            imageVector = Icons.Rounded.Share,
                            contentDescription = "Share title",
                            tint = TextPrimary
                        )
                    }
                }
            }

            // Backup Servers Rail
            if (rankedSources.isNotEmpty()) {
                item {
                    Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                        Row(
                            verticalAlignment = Alignment.CenterVertically,
                            horizontalArrangement = Arrangement.spacedBy(6.dp)
                        ) {
                            Icon(
                                imageVector = Icons.Rounded.Tune,
                                contentDescription = null,
                                tint = RubyBright,
                                modifier = Modifier.size(16.dp)
                            )
                            Text(
                                text = "Backup Servers (${rankedSources.size})",
                                style = MaterialTheme.typography.titleMedium,
                                color = TextPrimary
                            )
                        }
                        LazyRow(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                            items(rankedSources.size) { index ->
                                val src: StreamSource = rankedSources[index]
                                val status = probeResults[src.id]?.status
                                val suffix = when (status) {
                                    ProbeStatus.OK -> " ✓"
                                    ProbeStatus.NOT_FOUND, ProbeStatus.DEAD -> " ✕"
                                    else -> ""
                                }
                                CategoryFilterChip(
                                    label = "Feed ${index + 1} · ${src.label}$suffix",
                                    selected = index == activeSourceIndex,
                                    onClick = {
                                        activeSourceIndex = index
                                        reloadNonce++
                                        playbackStatusNote = ""
                                        isBuffering = true
                                    },
                                    testTag = "player_source_$index",
                                    compact = true
                                )
                            }
                        }
                    }
                }
            }

            // Next Up / Related
            item {
                Text(
                    text = "Up Next",
                    style = MaterialTheme.typography.headlineMedium,
                    color = TextPrimary
                )
            }

            items(relatedVideos.take(6), key = { "rel_${it.id}" }) { rel ->
                Row(
                    modifier = Modifier
                        .fillMaxWidth()
                        .clip(RoundedCornerShape(14.dp))
                        .background(ObsidianCard)
                        .border(1.dp, ObsidianBorder, RoundedCornerShape(14.dp))
                        .clickable { onSelectRelated(rel) }
                        .padding(8.dp),
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(12.dp)
                ) {
                    Image(
                        painter = painterResource(id = rel.posterResId),
                        contentDescription = rel.title,
                        contentScale = ContentScale.Crop,
                        modifier = Modifier
                            .width(104.dp)
                            .height(62.dp)
                            .clip(RoundedCornerShape(10.dp))
                    )
                    Column(modifier = Modifier.weight(1f)) {
                        Text(
                            text = rel.title,
                            style = MaterialTheme.typography.titleSmall,
                            fontWeight = FontWeight.SemiBold,
                            color = TextPrimary,
                            maxLines = 1,
                            overflow = TextOverflow.Ellipsis
                        )
                        Spacer(modifier = Modifier.height(2.dp))
                        Text(
                            text = "${rel.category.label} • ${rel.duration} • ★ ${rel.rating}",
                            style = MaterialTheme.typography.bodySmall,
                            color = TextMuted,
                            maxLines = 1
                        )
                    }
                    Icon(
                        imageVector = Icons.Rounded.PlayArrow,
                        contentDescription = "Play",
                        tint = RubyBright,
                        modifier = Modifier.size(22.dp)
                    )
                }
            }
        }
    }
}

@Composable
fun FloatingMiniPlayerBar(
    video: VideoItem,
    isPlaying: Boolean,
    progressFraction: Float,
    onExpand: () -> Unit,
    onTogglePlay: () -> Unit,
    onDismiss: () -> Unit,
    modifier: Modifier = Modifier
) {
    Surface(
        modifier = modifier
            .fillMaxWidth()
            .padding(horizontal = 12.dp)
            .clip(RoundedCornerShape(16.dp))
            .border(1.dp, ObsidianBorderStrong, RoundedCornerShape(16.dp))
            .clickable(onClick = onExpand)
            .testTag("floating_mini_player"),
        color = Color(0xF0181820),
        shape = RoundedCornerShape(16.dp),
        tonalElevation = 6.dp
    ) {
        Column {
            Row(
                modifier = Modifier
                    .fillMaxWidth()
                    .padding(horizontal = 10.dp, vertical = 8.dp),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(10.dp)
            ) {
                Image(
                    painter = painterResource(id = video.posterResId),
                    contentDescription = video.title,
                    contentScale = ContentScale.Crop,
                    modifier = Modifier
                        .width(56.dp)
                        .height(38.dp)
                        .clip(RoundedCornerShape(8.dp))
                )
                Column(modifier = Modifier.weight(1f)) {
                    Text(
                        text = video.title,
                        style = MaterialTheme.typography.titleSmall,
                        fontWeight = FontWeight.SemiBold,
                        color = TextPrimary,
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis
                    )
                    Text(
                        text = "${video.category.label} • Tap to expand",
                        style = MaterialTheme.typography.bodySmall,
                        color = TextMuted,
                        maxLines = 1
                    )
                }
                IconButton(onClick = onTogglePlay) {
                    Icon(
                        imageVector = if (isPlaying) Icons.Rounded.Pause else Icons.Rounded.PlayArrow,
                        contentDescription = if (isPlaying) "Pause" else "Play",
                        tint = TextPrimary
                    )
                }
                IconButton(onClick = onDismiss) {
                    Icon(
                        imageVector = Icons.Rounded.Close,
                        contentDescription = "Close mini player",
                        tint = TextSecondary
                    )
                }
            }
            LinearProgressIndicator(
                progress = { progressFraction.coerceIn(0f, 1f) },
                modifier = Modifier
                    .fillMaxWidth()
                    .height(2.5.dp),
                color = RubyBright,
                trackColor = Color(0x33FFFFFF)
            )
        }
    }
}

private fun formatTimeMs(ms: Int): String {
    val totalSec = (ms / 1000).coerceAtLeast(0)
    val min = totalSec / 60
    val sec = totalSec % 60
    return "%d:%02d".format(min, sec)
}
