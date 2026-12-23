package com.example.ui.components

import android.speech.tts.TextToSpeech
import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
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
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.rounded.BookmarkRemove
import androidx.compose.material.icons.rounded.DeleteOutline
import androidx.compose.material.icons.rounded.PlayArrow
import androidx.compose.material.icons.rounded.Refresh
import androidx.compose.material.icons.rounded.Stop
import androidx.compose.material.icons.rounded.Translate
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.LinearProgressIndicator
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.OutlinedTextFieldDefaults
import androidx.compose.material3.Surface
import androidx.compose.material3.Switch
import androidx.compose.material3.SwitchDefaults
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.material.icons.rounded.AutoFixHigh
import com.example.data.model.DataSaverMode
import com.example.data.model.LibrarySubTab
import com.example.data.model.ProbeStatus
import com.example.data.model.VideoItem
import com.example.ui.CinePulseUiState
import com.example.ui.theme.AmberLight
import com.example.ui.theme.EmeraldAccent
import com.example.ui.theme.EmeraldLight
import com.example.ui.theme.ObsidianBorder
import com.example.ui.theme.ObsidianCard
import com.example.ui.theme.ObsidianCardElevated
import com.example.ui.theme.RubyBright
import com.example.ui.theme.RubyPrimary
import com.example.ui.theme.TextMuted
import com.example.ui.theme.TextPrimary
import com.example.ui.theme.TextSecondary
import java.util.Locale

@Composable
fun LibraryScreen(
    state: CinePulseUiState,
    onSelectSubTab: (LibrarySubTab) -> Unit,
    onOpenPlayer: (VideoItem) -> Unit,
    onToggleWatchlist: (String) -> Unit,
    onRemoveDownload: (String) -> Unit,
    onSetDataSaver: (DataSaverMode) -> Unit,
    onSetAutoplay: (Boolean) -> Unit,
    onSaveBackendOrigin: (String) -> Unit,
    onClearHistory: () -> Unit,
    onResetDiagnostics: () -> Unit,
    onScanAllMovies: () -> Unit,
    contentPadding: PaddingValues
) {
    LazyColumn(
        modifier = Modifier
            .fillMaxSize()
            .statusBarsPadding()
            .testTag("library_screen"),
        contentPadding = PaddingValues(
            start = 16.dp,
            end = 16.dp,
            top = 12.dp,
            bottom = contentPadding.calculateBottomPadding() + 92.dp
        ),
        verticalArrangement = Arrangement.spacedBy(14.dp)
    ) {
        item {
            Text(
                text = "Library & Studio",
                style = MaterialTheme.typography.headlineLarge,
                color = TextPrimary
            )
        }

        // Sub-tab chip rail
        item {
            LazyRow(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                items(LibrarySubTab.entries) { sub ->
                    CategoryFilterChip(
                        label = sub.label,
                        selected = state.librarySubTab == sub,
                        onClick = { onSelectSubTab(sub) },
                        testTag = "lib_subtab_${sub.name.lowercase()}"
                    )
                }
            }
        }

        when (state.librarySubTab) {
            LibrarySubTab.WATCHLIST -> {
                if (state.watchlistItems.isEmpty()) {
                    item {
                        EmptyLibraryCard(
                            title = "Your watchlist is empty",
                            subtitle = "Tap the bookmark icon on any movie or live match to save it here."
                        )
                    }
                } else {
                    items(state.watchlistItems, key = { "wl_${it.id}" }) { item ->
                        LibraryMediaRow(
                            item = item,
                            subtitle = "${item.category.label} • ${item.year} • ${item.duration}",
                            onPlay = { onOpenPlayer(item) },
                            trailingIcon = Icons.Rounded.BookmarkRemove,
                            trailingDesc = "Remove from watchlist",
                            onTrailingClick = { onToggleWatchlist(item.id) }
                        )
                    }
                }
            }

            LibrarySubTab.DOWNLOADS -> {
                val totalMb = state.downloads.sumOf { it.sizeBytes } / (1024L * 1024L)
                item {
                    Surface(
                        color = ObsidianCard,
                        shape = RoundedCornerShape(16.dp),
                        modifier = Modifier
                            .fillMaxWidth()
                            .border(1.dp, ObsidianBorder, RoundedCornerShape(16.dp))
                    ) {
                        Column(modifier = Modifier.padding(14.dp)) {
                            Row(
                                modifier = Modifier.fillMaxWidth(),
                                horizontalArrangement = Arrangement.SpaceBetween
                            ) {
                                Text("Offline Storage", style = MaterialTheme.typography.titleMedium, color = TextPrimary)
                                Text(
                                    text = "$totalMb MB used",
                                    style = MaterialTheme.typography.labelMedium,
                                    color = EmeraldLight
                                )
                            }
                            Spacer(modifier = Modifier.height(8.dp))
                            LinearProgressIndicator(
                                progress = { (totalMb / 2048f).coerceIn(0.03f, 1f) },
                                modifier = Modifier
                                    .fillMaxWidth()
                                    .height(6.dp)
                                    .clip(RoundedCornerShape(999.dp)),
                                color = EmeraldAccent,
                                trackColor = ObsidianCardElevated
                            )
                        }
                    }
                }

                if (state.downloads.isEmpty()) {
                    item {
                        EmptyLibraryCard(
                            title = "No offline downloads yet",
                            subtitle = "Choose Save on any video card or player to download for offline viewing."
                        )
                    }
                } else {
                    items(state.downloads, key = { it.id }) { dl ->
                        val linkedVideo = state.catalog.firstOrNull { it.id == dl.videoId }
                        Surface(
                            color = ObsidianCard,
                            shape = RoundedCornerShape(14.dp),
                            modifier = Modifier
                                .fillMaxWidth()
                                .border(1.dp, ObsidianBorder, RoundedCornerShape(14.dp))
                                .clickable(enabled = linkedVideo != null) {
                                    linkedVideo?.let(onOpenPlayer)
                                }
                        ) {
                            Row(
                                modifier = Modifier.padding(10.dp),
                                verticalAlignment = Alignment.CenterVertically,
                                horizontalArrangement = Arrangement.spacedBy(12.dp)
                            ) {
                                Image(
                                    painter = painterResource(id = dl.posterResId),
                                    contentDescription = dl.title,
                                    contentScale = ContentScale.Crop,
                                    modifier = Modifier
                                        .width(84.dp)
                                        .height(54.dp)
                                        .clip(RoundedCornerShape(10.dp))
                                )
                                Column(modifier = Modifier.weight(1f)) {
                                    Text(
                                        text = dl.title,
                                        style = MaterialTheme.typography.titleSmall,
                                        fontWeight = FontWeight.SemiBold,
                                        color = TextPrimary,
                                        maxLines = 1,
                                        overflow = TextOverflow.Ellipsis
                                    )
                                    val sizeMb = dl.sizeBytes / (1024L * 1024L)
                                    Text(
                                        text = "${dl.quality} • ${sizeMb} MB • ${if (dl.isCompleted) "Ready" else "${(dl.progress * 100).toInt()}%"}",
                                        style = MaterialTheme.typography.bodySmall,
                                        color = if (dl.isCompleted) EmeraldLight else RubyBright
                                    )
                                    if (!dl.isCompleted) {
                                        Spacer(modifier = Modifier.height(6.dp))
                                        LinearProgressIndicator(
                                            progress = { dl.progress },
                                            modifier = Modifier
                                                .fillMaxWidth()
                                                .height(4.dp)
                                                .clip(RoundedCornerShape(999.dp)),
                                            color = RubyBright,
                                            trackColor = ObsidianCardElevated
                                        )
                                    }
                                }
                                IconButton(onClick = { onRemoveDownload(dl.id) }) {
                                    Icon(
                                        imageVector = Icons.Rounded.DeleteOutline,
                                        contentDescription = "Delete download",
                                        tint = TextSecondary
                                    )
                                }
                            }
                        }
                    }
                }
            }

            LibrarySubTab.DUB -> {
                item {
                    LiveDubStudioCard(catalog = state.catalog)
                }
            }

            LibrarySubTab.ADMIN -> {
                item {
                    SettingsAndDiagnosticsSection(
                        state = state,
                        onSetDataSaver = onSetDataSaver,
                        onSetAutoplay = onSetAutoplay,
                        onSaveBackendOrigin = onSaveBackendOrigin,
                        onClearHistory = onClearHistory,
                        onResetDiagnostics = onResetDiagnostics,
                        onScanAllMovies = onScanAllMovies,
                        onOpenPlayer = onOpenPlayer
                    )
                }
            }
        }
    }
}

@Composable
private fun LiveDubStudioCard(catalog: List<VideoItem>) {
    val context = LocalContext.current
    var selectedVideoIndex by remember { mutableStateOf(0) }
    var targetLanguage by remember { mutableStateOf("Hindi") }
    var isSpeaking by remember { mutableStateOf(false) }

    val tts = remember {
        var instance: TextToSpeech? = null
        instance = TextToSpeech(context) { /* initialized on-device */ }
        instance
    }
    DisposableEffect(Unit) {
        onDispose {
            tts.stop()
            tts.shutdown()
        }
    }

    val selectedVideo = catalog.getOrNull(selectedVideoIndex) ?: catalog.first()
    val dubPreviewLine = remember(selectedVideo.id, targetLanguage) {
        when (targetLanguage) {
            "Hindi" -> "Ab dekh rahe hain ${selectedVideo.title}. CinePulse live dub audio preview taiyar hai."
            "Spanish" -> "Reproduciendo ${selectedVideo.title}. Vista previa de doblaje en vivo en CinePulse."
            "French" -> "Lecture de ${selectedVideo.title}. Apercu du doublage en direct CinePulse."
            else -> "Now playing ${selectedVideo.title}. CinePulse on-device live dubbing preview is ready."
        }
    }

    Surface(
        color = ObsidianCard,
        shape = RoundedCornerShape(18.dp),
        modifier = Modifier
            .fillMaxWidth()
            .border(1.dp, ObsidianBorder, RoundedCornerShape(18.dp))
    ) {
        Column(
            modifier = Modifier.padding(16.dp),
            verticalArrangement = Arrangement.spacedBy(12.dp)
        ) {
            Row(
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(8.dp)
            ) {
                Icon(Icons.Rounded.Translate, contentDescription = null, tint = RubyBright)
                Column {
                    Text("Live Dub Studio", style = MaterialTheme.typography.headlineMedium, color = TextPrimary)
                    Text(
                        text = "On-device voice preview powered by Android Speech",
                        style = MaterialTheme.typography.bodySmall,
                        color = TextMuted
                    )
                }
            }

            Text("Select Title", style = MaterialTheme.typography.titleSmall, color = TextSecondary)
            LazyRow(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                items(catalog.take(5).size) { idx ->
                    val item = catalog[idx]
                    CategoryFilterChip(
                        label = item.title.take(18),
                        selected = idx == selectedVideoIndex,
                        onClick = { selectedVideoIndex = idx },
                        testTag = "dub_title_$idx",
                        compact = true
                    )
                }
            }

            Text("Target Language", style = MaterialTheme.typography.titleSmall, color = TextSecondary)
            LazyRow(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                items(listOf("English", "Hindi", "Spanish", "French")) { lang ->
                    CategoryFilterChip(
                        label = lang,
                        selected = lang == targetLanguage,
                        onClick = { targetLanguage = lang },
                        testTag = "dub_lang_${lang.lowercase()}",
                        compact = true
                    )
                }
            }

            Surface(
                color = ObsidianCardElevated,
                shape = RoundedCornerShape(12.dp),
                modifier = Modifier.fillMaxWidth()
            ) {
                Text(
                    text = "\"$dubPreviewLine\"",
                    style = MaterialTheme.typography.bodyMedium,
                    color = TextSecondary,
                    modifier = Modifier.padding(12.dp)
                )
            }

            RubyPrimaryButton(
                text = if (isSpeaking) "Stop Voice Preview" else "Speak Dub Preview",
                icon = if (isSpeaking) Icons.Rounded.Stop else Icons.Rounded.PlayArrow,
                onClick = {
                    if (isSpeaking) {
                        tts.stop()
                        isSpeaking = false
                    } else {
                        val locale = when (targetLanguage) {
                            "Hindi" -> Locale("hi", "IN")
                            "Spanish" -> Locale("es", "ES")
                            "French" -> Locale.FRENCH
                            else -> Locale.US
                        }
                        runCatching { tts.language = locale }
                        tts.speak(dubPreviewLine, TextToSpeech.QUEUE_FLUSH, null, "cinepulse_dub")
                        isSpeaking = true
                    }
                },
                modifier = Modifier
                    .fillMaxWidth()
                    .testTag("dub_speak_button")
            )
        }
    }
}

@Composable
private fun SettingsAndDiagnosticsSection(
    state: CinePulseUiState,
    onSetDataSaver: (DataSaverMode) -> Unit,
    onSetAutoplay: (Boolean) -> Unit,
    onSaveBackendOrigin: (String) -> Unit,
    onClearHistory: () -> Unit,
    onResetDiagnostics: () -> Unit,
    onScanAllMovies: () -> Unit,
    onOpenPlayer: (VideoItem) -> Unit
) {
    var originDraft by remember(state.customBackendOrigin) { mutableStateOf(state.customBackendOrigin) }

    Column(verticalArrangement = Arrangement.spacedBy(14.dp)) {
        // Playback Quality & Data Saver
        Surface(
            color = ObsidianCard,
            shape = RoundedCornerShape(16.dp),
            modifier = Modifier
                .fillMaxWidth()
                .border(1.dp, ObsidianBorder, RoundedCornerShape(16.dp))
        ) {
            Column(
                modifier = Modifier.padding(14.dp),
                verticalArrangement = Arrangement.spacedBy(10.dp)
            ) {
                Text("Streaming Quality", style = MaterialTheme.typography.titleMedium, color = TextPrimary)
                Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    DataSaverMode.entries.forEach { mode ->
                        CategoryFilterChip(
                            label = mode.label,
                            selected = state.dataSaverMode == mode,
                            onClick = { onSetDataSaver(mode) },
                            testTag = "datasaver_${mode.name.lowercase()}",
                            compact = true
                        )
                    }
                }
                Row(
                    modifier = Modifier.fillMaxWidth(),
                    horizontalArrangement = Arrangement.SpaceBetween,
                    verticalAlignment = Alignment.CenterVertically
                ) {
                    Column(modifier = Modifier.weight(1f)) {
                        Text("Autoplay Next", style = MaterialTheme.typography.titleSmall, color = TextPrimary)
                        Text("Automatically queue the next episode", style = MaterialTheme.typography.bodySmall, color = TextMuted)
                    }
                    Switch(
                        checked = state.autoplayEnabled,
                        onCheckedChange = onSetAutoplay,
                        colors = SwitchDefaults.colors(checkedTrackColor = RubyPrimary)
                    )
                }
            }
        }

        // Cloud Origin / Feed Manager
        Surface(
            color = ObsidianCard,
            shape = RoundedCornerShape(16.dp),
            modifier = Modifier
                .fillMaxWidth()
                .border(1.dp, ObsidianBorder, RoundedCornerShape(16.dp))
        ) {
            Column(
                modifier = Modifier.padding(14.dp),
                verticalArrangement = Arrangement.spacedBy(10.dp)
            ) {
                Text("Sync Origin", style = MaterialTheme.typography.titleMedium, color = TextPrimary)
                OutlinedTextField(
                    value = originDraft,
                    onValueChange = { originDraft = it },
                    placeholder = { Text("Optional backend origin URL", color = TextMuted) },
                    singleLine = true,
                    shape = RoundedCornerShape(12.dp),
                    colors = OutlinedTextFieldDefaults.colors(
                        focusedContainerColor = ObsidianCardElevated,
                        unfocusedContainerColor = ObsidianCardElevated,
                        focusedBorderColor = RubyBright,
                        unfocusedBorderColor = ObsidianBorder,
                        focusedTextColor = TextPrimary,
                        unfocusedTextColor = TextPrimary
                    ),
                    modifier = Modifier.fillMaxWidth()
                )
                Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    GlassActionButton(
                        text = "Save Origin",
                        onClick = { onSaveBackendOrigin(originDraft) },
                        modifier = Modifier.weight(1f)
                    )
                    GlassActionButton(
                        text = "Clear History",
                        icon = Icons.Rounded.DeleteOutline,
                        onClick = onClearHistory,
                        modifier = Modifier.weight(1f)
                    )
                }
            }
        }

        // Batch Movie Health Scanner (Smart Brain: check ALL movies at once & auto-fix broken feeds)
        Surface(
            color = ObsidianCard,
            shape = RoundedCornerShape(16.dp),
            modifier = Modifier
                .fillMaxWidth()
                .border(1.dp, ObsidianBorder, RoundedCornerShape(16.dp))
        ) {
            Column(
                modifier = Modifier.padding(14.dp),
                verticalArrangement = Arrangement.spacedBy(10.dp)
            ) {
                Row(
                    modifier = Modifier.fillMaxWidth(),
                    horizontalArrangement = Arrangement.SpaceBetween,
                    verticalAlignment = Alignment.CenterVertically
                ) {
                    Column(modifier = Modifier.weight(1f)) {
                        Text(
                            text = "Movie Health Scanner",
                            style = MaterialTheme.typography.titleMedium,
                            color = TextPrimary
                        )
                        Text(
                            text = "Check all ${state.catalog.size} titles & auto-switch broken servers",
                            style = MaterialTheme.typography.bodySmall,
                            color = TextMuted
                        )
                    }
                }
                RubyPrimaryButton(
                    text = if (state.isScanningCatalog) "Scanning Movies…" else "Scan & Auto-Fix All Movies",
                    icon = Icons.Rounded.AutoFixHigh,
                    onClick = onScanAllMovies,
                    modifier = Modifier
                        .fillMaxWidth()
                        .testTag("scan_all_movies_button")
                )
                if (state.isScanningCatalog) {
                    LinearProgressIndicator(
                        color = RubyBright,
                        trackColor = ObsidianCardElevated,
                        modifier = Modifier.fillMaxWidth()
                    )
                }
                if (state.scanProgressText.isNotBlank()) {
                    Text(
                        text = state.scanProgressText,
                        style = MaterialTheme.typography.labelMedium,
                        color = EmeraldLight
                    )
                }
                if (state.healthReports.isNotEmpty()) {
                    Column(verticalArrangement = Arrangement.spacedBy(6.dp)) {
                        state.healthReports.forEach { report ->
                            val badgeColor = when {
                                report.autoFixed -> AmberLight
                                report.overallStatus == ProbeStatus.OK -> EmeraldLight
                                report.overallStatus == ProbeStatus.SLOW -> AmberLight
                                report.overallStatus == ProbeStatus.BLOCKED -> AmberLight
                                else -> RubyBright
                            }
                            val badgeText = when {
                                report.autoFixed -> "FIXED"
                                else -> report.overallStatus.label.uppercase()
                            }
                            Surface(
                                color = ObsidianCardElevated,
                                shape = RoundedCornerShape(10.dp),
                                modifier = Modifier
                                    .fillMaxWidth()
                                    .clickable {
                                        state.catalog.firstOrNull { it.id == report.videoId }?.let(onOpenPlayer)
                                    }
                            ) {
                                Row(
                                    modifier = Modifier.padding(horizontal = 10.dp, vertical = 8.dp),
                                    horizontalArrangement = Arrangement.SpaceBetween,
                                    verticalAlignment = Alignment.CenterVertically
                                ) {
                                    Column(modifier = Modifier.weight(1f)) {
                                        Text(
                                            text = report.title,
                                            style = MaterialTheme.typography.titleSmall,
                                            color = TextPrimary,
                                            maxLines = 1,
                                            overflow = TextOverflow.Ellipsis
                                        )
                                        Text(
                                            text = report.summary,
                                            style = MaterialTheme.typography.bodySmall,
                                            color = TextMuted,
                                            maxLines = 1,
                                            overflow = TextOverflow.Ellipsis
                                        )
                                    }
                                    Surface(
                                        color = badgeColor.copy(alpha = 0.16f),
                                        shape = RoundedCornerShape(999.dp)
                                    ) {
                                        Text(
                                            text = badgeText,
                                            style = MaterialTheme.typography.labelSmall,
                                            color = badgeColor,
                                            fontWeight = FontWeight.Bold,
                                            modifier = Modifier.padding(horizontal = 8.dp, vertical = 3.dp)
                                        )
                                    }
                                }
                            }
                        }
                    }
                }
            }
        }

        // Smart Brain Playback Diagnostics
        Surface(
            color = ObsidianCard,
            shape = RoundedCornerShape(16.dp),
            modifier = Modifier
                .fillMaxWidth()
                .border(1.dp, ObsidianBorder, RoundedCornerShape(16.dp))
        ) {
            Column(
                modifier = Modifier.padding(14.dp),
                verticalArrangement = Arrangement.spacedBy(10.dp)
            ) {
                Row(
                    modifier = Modifier.fillMaxWidth(),
                    horizontalArrangement = Arrangement.SpaceBetween,
                    verticalAlignment = Alignment.CenterVertically
                ) {
                    Text("Source Diagnostics", style = MaterialTheme.typography.titleMedium, color = TextPrimary)
                    IconButton(onClick = onResetDiagnostics) {
                        Icon(Icons.Rounded.Refresh, contentDescription = "Reset diagnostics", tint = RubyBright)
                    }
                }
                state.sourceMetrics.forEach { metric ->
                    Surface(
                        color = ObsidianCardElevated,
                        shape = RoundedCornerShape(12.dp),
                        modifier = Modifier.fillMaxWidth()
                    ) {
                        Column(modifier = Modifier.padding(10.dp)) {
                            Row(
                                modifier = Modifier.fillMaxWidth(),
                                horizontalArrangement = Arrangement.SpaceBetween
                            ) {
                                Text(metric.displayName, style = MaterialTheme.typography.titleSmall, color = TextPrimary)
                                Text(
                                    text = "${(metric.reliabilityScore * 100).toInt()}% OK",
                                    style = MaterialTheme.typography.labelMedium,
                                    color = if (metric.reliabilityScore >= 0.7f) EmeraldLight else RubyBright
                                )
                            }
                            Text(
                                text = "Hits: ${metric.successCount} • Errors: ${metric.failureCount} • ${metric.avgLatencyMs}ms",
                                style = MaterialTheme.typography.bodySmall,
                                color = TextMuted
                            )
                            if (metric.lastFailureReason.isNotBlank()) {
                                Text(
                                    text = "Last: ${metric.lastFailureReason}",
                                    style = MaterialTheme.typography.labelSmall,
                                    color = RubyBright
                                )
                            }
                        }
                    }
                }
            }
        }
    }
}

@Composable
private fun LibraryMediaRow(
    item: VideoItem,
    subtitle: String,
    onPlay: () -> Unit,
    trailingIcon: androidx.compose.ui.graphics.vector.ImageVector,
    trailingDesc: String,
    onTrailingClick: () -> Unit
) {
    Surface(
        color = ObsidianCard,
        shape = RoundedCornerShape(14.dp),
        modifier = Modifier
            .fillMaxWidth()
            .border(1.dp, ObsidianBorder, RoundedCornerShape(14.dp))
            .clickable(onClick = onPlay)
    ) {
        Row(
            modifier = Modifier.padding(10.dp),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(12.dp)
        ) {
            Image(
                painter = painterResource(id = item.posterResId),
                contentDescription = item.title,
                contentScale = ContentScale.Crop,
                modifier = Modifier
                    .width(92.dp)
                    .height(58.dp)
                    .clip(RoundedCornerShape(10.dp))
            )
            Column(modifier = Modifier.weight(1f)) {
                Text(
                    text = item.title,
                    style = MaterialTheme.typography.titleSmall,
                    fontWeight = FontWeight.SemiBold,
                    color = TextPrimary,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis
                )
                Spacer(modifier = Modifier.height(2.dp))
                Text(
                    text = subtitle,
                    style = MaterialTheme.typography.bodySmall,
                    color = TextMuted,
                    maxLines = 1
                )
            }
            IconButton(onClick = onTrailingClick) {
                Icon(
                    imageVector = trailingIcon,
                    contentDescription = trailingDesc,
                    tint = Color(0xFFFCA5A5)
                )
            }
        }
    }
}

@Composable
private fun EmptyLibraryCard(title: String, subtitle: String) {
    Surface(
        color = ObsidianCard,
        shape = RoundedCornerShape(16.dp),
        modifier = Modifier
            .fillMaxWidth()
            .border(1.dp, ObsidianBorder, RoundedCornerShape(16.dp))
    ) {
        Column(
            modifier = Modifier.padding(24.dp),
            horizontalAlignment = Alignment.CenterHorizontally
        ) {
            Text(title, style = MaterialTheme.typography.titleMedium, color = TextPrimary)
            Spacer(modifier = Modifier.height(4.dp))
            Text(subtitle, style = MaterialTheme.typography.bodySmall, color = TextMuted)
        }
    }
}
