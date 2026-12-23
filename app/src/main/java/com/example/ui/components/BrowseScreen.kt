package com.example.ui.components

import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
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
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.LazyRow
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.rounded.Add
import androidx.compose.material.icons.rounded.Clear
import androidx.compose.material.icons.rounded.Search
import androidx.compose.material.icons.rounded.Settings
import androidx.compose.material.icons.rounded.Videocam
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.OutlinedTextFieldDefaults
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.minimumInteractiveComponentSize
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalUriHandler
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import com.example.data.catalog.BundledCatalog
import com.example.data.model.VideoCategory
import com.example.data.model.VideoItem
import com.example.ui.CinePulseUiState
import com.example.ui.theme.ObsidianBorder
import com.example.ui.theme.ObsidianBorderStrong
import com.example.ui.theme.ObsidianCard
import com.example.ui.theme.ObsidianCardElevated
import com.example.ui.theme.RubyBright
import com.example.ui.theme.RubyPrimary
import com.example.ui.theme.TextMuted
import com.example.ui.theme.TextPrimary
import com.example.ui.theme.TextSecondary

@Composable
fun BrowseScreen(
    state: CinePulseUiState,
    onSearchChange: (String) -> Unit,
    onSelectCategory: (VideoCategory?) -> Unit,
    onSelectSubFilter: (String) -> Unit,
    onOpenPlayer: (VideoItem) -> Unit,
    onToggleWatchlist: (String) -> Unit,
    onOpenDownload: (VideoItem) -> Unit,
    onStartParty: (VideoItem) -> Unit,
    onOpenAddVideo: () -> Unit,
    onOpenSettings: () -> Unit,
    contentPadding: PaddingValues
) {
    val uriHandler = LocalUriHandler.current
    val isFiltering = state.selectedCategory != null || state.searchQuery.isNotBlank()

    LazyColumn(
        modifier = Modifier
            .fillMaxSize()
            .statusBarsPadding()
            .testTag("browse_screen"),
        contentPadding = PaddingValues(
            top = 8.dp,
            bottom = contentPadding.calculateBottomPadding() + 92.dp
        ),
        verticalArrangement = Arrangement.spacedBy(18.dp)
    ) {
        // Header Bar
        item {
            Row(
                modifier = Modifier
                    .fillMaxWidth()
                    .padding(horizontal = 16.dp),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.SpaceBetween
            ) {
                CinePulseLogoMark()
                Row(
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(4.dp)
                ) {
                    IconButton(
                        onClick = onOpenAddVideo,
                        modifier = Modifier
                            .clip(CircleShape)
                            .background(ObsidianCardElevated)
                            .border(1.dp, ObsidianBorder, CircleShape)
                            .testTag("add_video_header_button")
                    ) {
                        Icon(
                            imageVector = Icons.Rounded.Add,
                            contentDescription = "Add custom video",
                            tint = TextPrimary,
                            modifier = Modifier.size(20.dp)
                        )
                    }
                    IconButton(
                        onClick = onOpenSettings,
                        modifier = Modifier
                            .clip(CircleShape)
                            .background(ObsidianCardElevated)
                            .border(1.dp, ObsidianBorder, CircleShape)
                            .testTag("open_settings_header_button")
                    ) {
                        Icon(
                            imageVector = Icons.Rounded.Settings,
                            contentDescription = "Settings",
                            tint = TextSecondary,
                            modifier = Modifier.size(20.dp)
                        )
                    }
                }
            }
        }

        // Offline indicator when disconnected
        if (!state.isOnline) {
            item {
                OfflineBanner(modifier = Modifier.padding(horizontal = 16.dp))
            }
        }

        // Fuzzy Search Bar
        item {
            OutlinedTextField(
                value = state.searchQuery,
                onValueChange = onSearchChange,
                placeholder = {
                    Text(
                        text = "Search movies, cricket, news, shows…",
                        style = MaterialTheme.typography.bodyMedium,
                        color = TextMuted
                    )
                },
                leadingIcon = {
                    Icon(
                        imageVector = Icons.Rounded.Search,
                        contentDescription = "Search",
                        tint = TextSecondary,
                        modifier = Modifier.size(20.dp)
                    )
                },
                trailingIcon = {
                    if (state.searchQuery.isNotEmpty()) {
                        IconButton(onClick = { onSearchChange("") }) {
                            Icon(
                                imageVector = Icons.Rounded.Clear,
                                contentDescription = "Clear search",
                                tint = TextSecondary,
                                modifier = Modifier.size(18.dp)
                            )
                        }
                    }
                },
                singleLine = true,
                shape = RoundedCornerShape(16.dp),
                colors = OutlinedTextFieldDefaults.colors(
                    focusedContainerColor = ObsidianCard,
                    unfocusedContainerColor = ObsidianCard,
                    focusedBorderColor = RubyBright.copy(alpha = 0.65f),
                    unfocusedBorderColor = ObsidianBorder,
                    focusedTextColor = TextPrimary,
                    unfocusedTextColor = TextPrimary,
                    cursorColor = RubyBright
                ),
                modifier = Modifier
                    .fillMaxWidth()
                    .padding(horizontal = 16.dp)
                    .testTag("browse_search_input")
            )
        }

        // Category Explorer Chip Rail
        item {
            LazyRow(
                contentPadding = PaddingValues(horizontal = 16.dp),
                horizontalArrangement = Arrangement.spacedBy(8.dp)
            ) {
                item {
                    CategoryFilterChip(
                        label = "All",
                        selected = state.selectedCategory == null,
                        onClick = { onSelectCategory(null) },
                        testTag = "chip_category_all"
                    )
                }
                items(VideoCategory.entries) { category ->
                    CategoryFilterChip(
                        label = category.label,
                        selected = state.selectedCategory == category,
                        onClick = { onSelectCategory(category) },
                        testTag = "chip_category_${category.name.lowercase()}"
                    )
                }
            }
        }

        // Sub-filter rail when exploring Cricket, News, TV Shows, or Study
        val subFilters = subFiltersFor(state.selectedCategory)
        if (subFilters.isNotEmpty()) {
            item {
                LazyRow(
                    contentPadding = PaddingValues(horizontal = 16.dp),
                    horizontalArrangement = Arrangement.spacedBy(8.dp)
                ) {
                    items(subFilters) { (key, label) ->
                        CategoryFilterChip(
                            label = label,
                            selected = state.selectedSubFilter == key,
                            onClick = { onSelectSubFilter(key) },
                            testTag = "subchip_$key",
                            compact = true
                        )
                    }
                }
            }
        }

        if (!isFiltering) {
            // Featured Hero Spotlight
            item {
                HeroSpotlightCard(
                    item = state.featuredHero,
                    isSaved = state.featuredHero.id in state.watchlistIds,
                    onWatchClick = { onOpenPlayer(state.featuredHero) },
                    onToggleSave = { onToggleWatchlist(state.featuredHero.id) },
                    onPartyClick = { onStartParty(state.featuredHero) },
                    modifier = Modifier.padding(horizontal = 16.dp)
                )
            }

            // Continue Watching rail from persisted WatchHistory
            if (state.watchHistory.isNotEmpty()) {
                item {
                    val historyPairs = state.watchHistory.mapNotNull { entry ->
                        state.catalog.firstOrNull { it.id == entry.videoId }?.let { it to entry.progressFraction }
                    }
                    if (historyPairs.isNotEmpty()) {
                        Column(modifier = Modifier.fillMaxWidth()) {
                            Text(
                                text = "Continue Watching",
                                style = MaterialTheme.typography.headlineMedium,
                                color = TextPrimary,
                                modifier = Modifier.padding(horizontal = 16.dp)
                            )
                            Spacer(modifier = Modifier.height(10.dp))
                            LazyRow(
                                contentPadding = PaddingValues(horizontal = 16.dp),
                                horizontalArrangement = Arrangement.spacedBy(12.dp)
                            ) {
                                items(historyPairs, key = { "hist_${it.first.id}" }) { (video, progress) ->
                                    CinemaVideoCard(
                                        item = video,
                                        isSaved = video.id in state.watchlistIds,
                                        progressFraction = progress,
                                        onClick = { onOpenPlayer(video) },
                                        onSaveClick = { onToggleWatchlist(video.id) },
                                        onDownloadClick = { onOpenDownload(video) }
                                    )
                                }
                            }
                        }
                    }
                }
            }

            // Cinema Carousel Shelves
            items(state.shelves, key = { it.id }) { shelf ->
                CinemaCarouselShelfRow(
                    shelf = shelf,
                    watchlistIds = state.watchlistIds,
                    onVideoClick = onOpenPlayer,
                    onToggleSave = onToggleWatchlist,
                    onDownloadClick = onOpenDownload
                )
            }

            // Open Streaming & Archive Directory Hub (port of TbcplDirectoryHub)
            item {
                Column(modifier = Modifier.fillMaxWidth()) {
                    Text(
                        text = "Backup Servers & Open Directory",
                        style = MaterialTheme.typography.headlineMedium,
                        color = TextPrimary,
                        modifier = Modifier.padding(horizontal = 16.dp)
                    )
                    Spacer(modifier = Modifier.height(4.dp))
                    Text(
                        text = "Net27, RedFlix, HDPlay4u, FrameXTV, ArrowTV, VidPrime, VidSrc, TBCPL & open archives.",
                        style = MaterialTheme.typography.bodySmall,
                        color = TextMuted,
                        modifier = Modifier.padding(horizontal = 16.dp)
                    )
                    Spacer(modifier = Modifier.height(10.dp))
                    LazyRow(
                        contentPadding = PaddingValues(horizontal = 16.dp),
                        horizontalArrangement = Arrangement.spacedBy(12.dp)
                    ) {
                        items(BundledCatalog.portals, key = { it.id }) { portal ->
                            DirectoryPortalCard(
                                portal = portal,
                                onOpen = { runCatching { uriHandler.openUri(portal.url) } }
                            )
                        }
                    }
                }
            }
        } else {
            // Filtered Grid Results
            item {
                Text(
                    text = if (state.searchQuery.isNotBlank()) {
                        "Results for \"${state.searchQuery}\" (${state.filteredCatalog.size})"
                    } else {
                        "${state.selectedCategory?.label ?: "All"} (${state.filteredCatalog.size})"
                    },
                    style = MaterialTheme.typography.headlineMedium,
                    color = TextPrimary,
                    modifier = Modifier.padding(horizontal = 16.dp)
                )
            }

            if (state.filteredCatalog.isEmpty()) {
                item {
                    Surface(
                        modifier = Modifier
                            .fillMaxWidth()
                            .padding(horizontal = 16.dp),
                        color = ObsidianCard,
                        shape = RoundedCornerShape(18.dp)
                    ) {
                        Column(
                            modifier = Modifier
                                .border(1.dp, ObsidianBorder, RoundedCornerShape(18.dp))
                                .padding(28.dp),
                            horizontalAlignment = Alignment.CenterHorizontally
                        ) {
                            Icon(
                                imageVector = Icons.Rounded.Videocam,
                                contentDescription = null,
                                tint = TextMuted,
                                modifier = Modifier.size(40.dp)
                            )
                            Spacer(modifier = Modifier.height(10.dp))
                            Text(
                                text = "No matching titles found",
                                style = MaterialTheme.typography.titleMedium,
                                color = TextPrimary
                            )
                            Spacer(modifier = Modifier.height(4.dp))
                            Text(
                                text = "Try a different keyword or add your own stream URL.",
                                style = MaterialTheme.typography.bodySmall,
                                color = TextMuted
                            )
                            Spacer(modifier = Modifier.height(14.dp))
                            RubyPrimaryButton(
                                text = "Add Custom Video",
                                icon = Icons.Rounded.Add,
                                onClick = onOpenAddVideo
                            )
                        }
                    }
                }
            } else {
                val rows = state.filteredCatalog.chunked(2)
                items(rows) { pair ->
                    Row(
                        modifier = Modifier
                            .fillMaxWidth()
                            .padding(horizontal = 16.dp),
                        horizontalArrangement = Arrangement.spacedBy(12.dp)
                    ) {
                        pair.forEach { video ->
                            CinemaVideoCard(
                                item = video,
                                isSaved = video.id in state.watchlistIds,
                                onClick = { onOpenPlayer(video) },
                                onSaveClick = { onToggleWatchlist(video.id) },
                                onDownloadClick = { onOpenDownload(video) },
                                modifier = Modifier.weight(1f),
                                cardWidthDp = 170
                            )
                        }
                        if (pair.size == 1) {
                            Spacer(modifier = Modifier.weight(1f))
                        }
                    }
                }
            }
        }
    }
}

@Composable
fun CategoryFilterChip(
    label: String,
    selected: Boolean,
    onClick: () -> Unit,
    testTag: String,
    compact: Boolean = false
) {
    val shape = RoundedCornerShape(999.dp)
    Box(
        modifier = Modifier
            .minimumInteractiveComponentSize()
            .height(if (compact) 36.dp else 40.dp)
            .clip(shape)
            .background(
                brush = if (selected) Brush.linearGradient(listOf(Color(0xFFF43F5E), RubyPrimary))
                else Brush.linearGradient(listOf(ObsidianCardElevated, ObsidianCardElevated)),
                shape = shape
            )
            .border(
                width = 1.dp,
                color = if (selected) Color(0x66FFB4C4) else ObsidianBorderStrong.copy(alpha = 0.6f),
                shape = shape
            )
            .clickable(onClick = onClick)
            .padding(horizontal = 14.dp)
            .testTag(testTag),
        contentAlignment = Alignment.Center
    ) {
        Text(
            text = label,
            style = MaterialTheme.typography.labelLarge,
            fontWeight = if (selected) FontWeight.Bold else FontWeight.Medium,
            color = if (selected) Color.White else TextSecondary,
            maxLines = 1
        )
    }
}

private fun subFiltersFor(category: VideoCategory?): List<Pair<String, String>> = when (category) {
    VideoCategory.CRICKET -> listOf(
        "all" to "All",
        "cricket_live" to "Live",
        "cricket_highlights" to "Highlights"
    )
    VideoCategory.NEWS -> listOf(
        "all" to "All",
        "news_hindi" to "Hindi Desk",
        "news_business" to "Business & Tech"
    )
    VideoCategory.TV_SHOWS -> listOf(
        "all" to "All",
        "live" to "Live Feed",
        "comedy" to "Comedy"
    )
    VideoCategory.STUDY -> listOf(
        "all" to "All",
        "coding" to "Coding & DSA",
        "upsc" to "UPSC"
    )
    else -> emptyList()
}
