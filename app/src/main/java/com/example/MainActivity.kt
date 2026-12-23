package com.example

import android.graphics.Color as AndroidColor
import android.os.Bundle
import androidx.activity.ComponentActivity
import androidx.activity.SystemBarStyle
import androidx.activity.compose.BackHandler
import androidx.activity.compose.setContent
import androidx.activity.enableEdgeToEdge
import androidx.compose.animation.AnimatedVisibility
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.navigationBars
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.outlined.BookmarkBorder
import androidx.compose.material.icons.outlined.Groups
import androidx.compose.material.icons.outlined.Home
import androidx.compose.material.icons.outlined.Message
import androidx.compose.material.icons.outlined.SmartDisplay
import androidx.compose.material.icons.rounded.Bookmark
import androidx.compose.material.icons.rounded.Groups
import androidx.compose.material.icons.rounded.Home
import androidx.compose.material.icons.rounded.Message
import androidx.compose.material.icons.rounded.SmartDisplay
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.NavigationBar
import androidx.compose.material3.NavigationBarItem
import androidx.compose.material3.NavigationBarItemDefaults
import androidx.compose.material3.Scaffold
import androidx.compose.material3.SnackbarHost
import androidx.compose.material3.SnackbarHostState
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.remember
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.unit.dp
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import androidx.lifecycle.viewmodel.compose.viewModel
import com.example.data.model.ActiveTab
import com.example.data.model.LibrarySubTab
import com.example.ui.CinePulseViewModel
import com.example.ui.components.AddVideoDialog
import com.example.ui.components.BrowseScreen
import com.example.ui.components.CallOverlayScreen
import com.example.ui.components.CinePulseIntroSplash
import com.example.ui.components.DownloadQualityDialog
import com.example.ui.components.FloatingMiniPlayerBar
import com.example.ui.components.LibraryScreen
import com.example.ui.components.ReelsFeedScreen
import com.example.ui.components.SocialHubScreen
import com.example.ui.components.TheaterPlayerScreen
import com.example.ui.components.WatchPartyScreen
import com.example.ui.components.cinePulseCanvas
import com.example.ui.theme.CinePulseTheme
import com.example.ui.theme.ObsidianCard
import com.example.ui.theme.ObsidianCardElevated
import com.example.ui.theme.RubyBright
import com.example.ui.theme.RubyPrimary
import com.example.ui.theme.TextMuted
import com.example.ui.theme.TextPrimary

class MainActivity : ComponentActivity() {
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        enableEdgeToEdge(
            statusBarStyle = SystemBarStyle.dark(AndroidColor.TRANSPARENT),
            navigationBarStyle = SystemBarStyle.dark(AndroidColor.TRANSPARENT)
        )
        setContent {
            CinePulseTheme {
                CinePulseApp()
            }
        }
    }
}

@Composable
private fun CinePulseApp(vm: CinePulseViewModel = viewModel()) {
    val state by vm.uiState.collectAsStateWithLifecycle()
    val snackbarHostState = remember { SnackbarHostState() }

    LaunchedEffect(state.toastMessage) {
        val msg = state.toastMessage ?: return@LaunchedEffect
        snackbarHostState.showSnackbar(msg)
        vm.clearToast()
    }

    if (state.activeTab != ActiveTab.BROWSE && state.activePlayerVideo == null && state.activeCall == null && state.activeChatFriendId == null) {
        BackHandler { vm.selectTab(ActiveTab.BROWSE) }
    }

    Box(
        modifier = Modifier
            .fillMaxSize()
            .cinePulseCanvas()
    ) {
        Scaffold(
            modifier = Modifier.fillMaxSize(),
            containerColor = Color.Transparent,
            contentWindowInsets = WindowInsets(0, 0, 0, 0),
            snackbarHost = { SnackbarHost(hostState = snackbarHostState) },
            bottomBar = {
                NavigationBar(
                    containerColor = Color(0xEC0C0C12),
                    windowInsets = WindowInsets.navigationBars,
                    tonalElevation = 0.dp
                ) {
                    ActiveTab.entries.forEach { tab ->
                        val selected = state.activeTab == tab
                        val icon = when (tab) {
                            ActiveTab.BROWSE -> if (selected) Icons.Rounded.Home else Icons.Outlined.Home
                            ActiveTab.REELS -> if (selected) Icons.Rounded.SmartDisplay else Icons.Outlined.SmartDisplay
                            ActiveTab.SOCIAL -> if (selected) Icons.Rounded.Message else Icons.Outlined.Message
                            ActiveTab.PARTY -> if (selected) Icons.Rounded.Groups else Icons.Outlined.Groups
                            ActiveTab.LIBRARY -> if (selected) Icons.Rounded.Bookmark else Icons.Outlined.BookmarkBorder
                        }
                        NavigationBarItem(
                            selected = selected,
                            onClick = { vm.selectTab(tab) },
                            icon = {
                                Icon(
                                    imageVector = icon,
                                    contentDescription = tab.label,
                                    modifier = Modifier.size(22.dp)
                                )
                            },
                            label = {
                                Text(
                                    text = tab.label,
                                    style = MaterialTheme.typography.labelSmall,
                                    maxLines = 1
                                )
                            },
                            colors = NavigationBarItemDefaults.colors(
                                selectedIconColor = RubyBright,
                                selectedTextColor = TextPrimary,
                                indicatorColor = RubyPrimary.copy(alpha = 0.18f),
                                unselectedIconColor = TextMuted,
                                unselectedTextColor = TextMuted
                            ),
                            modifier = Modifier.testTag("nav_tab_${tab.name.lowercase()}")
                        )
                    }
                }
            }
        ) { innerPadding ->
            Box(modifier = Modifier.fillMaxSize()) {
                when (state.activeTab) {
                    ActiveTab.BROWSE -> BrowseScreen(
                        state = state,
                        onSearchChange = vm::updateSearchQuery,
                        onSelectCategory = vm::selectCategory,
                        onSelectSubFilter = vm::selectSubFilter,
                        onOpenPlayer = vm::openPlayer,
                        onToggleWatchlist = vm::toggleWatchlist,
                        onOpenDownload = vm::openDownloadModal,
                        onStartParty = vm::startWatchPartyWith,
                        onOpenAddVideo = vm::openAddVideoModal,
                        onOpenSettings = {
                            vm.selectLibrarySubTab(LibrarySubTab.ADMIN)
                            vm.selectTab(ActiveTab.LIBRARY)
                        },
                        contentPadding = innerPadding
                    )

                    ActiveTab.REELS -> ReelsFeedScreen(
                        reels = state.reels,
                        onToggleLike = vm::toggleReelLike,
                        onToggleSave = vm::toggleReelSave,
                        onWatchFullMovie = vm::openVideoById,
                        contentPadding = innerPadding
                    )

                    ActiveTab.SOCIAL -> SocialHubScreen(
                        friends = state.friends,
                        messages = state.messages,
                        activeChatFriendId = state.activeChatFriendId,
                        onOpenChat = vm::openChat,
                        onSendMessage = vm::sendDirectMessage,
                        onStartCall = vm::startCall,
                        onAddFriend = vm::addFriend,
                        contentPadding = innerPadding
                    )

                    ActiveTab.PARTY -> WatchPartyScreen(
                        party = state.watchParty,
                        catalog = state.catalog,
                        onTogglePlayback = vm::togglePartyPlayback,
                        onJoinRoom = vm::joinWatchPartyRoom,
                        onSendMessage = vm::sendPartyMessage,
                        onSendReaction = vm::sendPartyReaction,
                        onSelectVideo = vm::setPartyVideo,
                        contentPadding = innerPadding
                    )

                    ActiveTab.LIBRARY -> LibraryScreen(
                        state = state,
                        onSelectSubTab = vm::selectLibrarySubTab,
                        onOpenPlayer = vm::openPlayer,
                        onToggleWatchlist = vm::toggleWatchlist,
                        onRemoveDownload = vm::removeDownload,
                        onSetDataSaver = vm::setDataSaverMode,
                        onSetAutoplay = vm::setAutoplayEnabled,
                        onSaveBackendOrigin = vm::setCustomBackendOrigin,
                        onClearHistory = vm::clearHistory,
                        onResetDiagnostics = vm::resetSmartBrain,
                        onScanAllMovies = vm::scanAllCatalogMovies,
                        contentPadding = innerPadding
                    )
                }

                // Floating Mini Player docked above bottom navigation bar
                val mini = state.miniPlayer
                if (mini != null && state.activePlayerVideo == null) {
                    FloatingMiniPlayerBar(
                        video = mini.video,
                        isPlaying = mini.isPlaying,
                        progressFraction = mini.progressFraction,
                        onExpand = vm::expandMiniPlayer,
                        onTogglePlay = vm::toggleMiniPlayerPlayback,
                        onDismiss = vm::dismissMiniPlayer,
                        modifier = Modifier
                            .align(Alignment.BottomCenter)
                            .padding(bottom = innerPadding.calculateBottomPadding() + 8.dp)
                    )
                }
            }
        }

        // Full-screen Theater Player overlay
        val activeVideo = state.activePlayerVideo
        AnimatedVisibility(
            visible = activeVideo != null,
            enter = fadeIn(),
            exit = fadeOut()
        ) {
            if (activeVideo != null) {
                TheaterPlayerScreen(
                    video = activeVideo,
                    isOnline = state.isOnline,
                    isSaved = activeVideo.id in state.watchlistIds,
                    relatedVideos = state.catalog.filterNot { it.id == activeVideo.id },
                    onBack = vm::closePlayer,
                    onMinimize = vm::minimizePlayer,
                    onToggleSave = { vm.toggleWatchlist(activeVideo.id) },
                    onDownloadClick = { vm.openDownloadModal(activeVideo) },
                    onStartParty = { vm.startWatchPartyWith(activeVideo) },
                    onSelectRelated = vm::openPlayer,
                    onRecordOutcome = vm::recordSourceOutcome,
                    onRecordHistory = { progress, pos, dur ->
                        vm.recordHistory(activeVideo, progress, pos, dur)
                    }
                )
            }
        }

        // Full-screen Voice / Video Call overlay
        val activeCall = state.activeCall
        AnimatedVisibility(
            visible = activeCall != null,
            enter = fadeIn(),
            exit = fadeOut()
        ) {
            if (activeCall != null) {
                CallOverlayScreen(
                    call = activeCall,
                    onTick = vm::tickCallTimer,
                    onToggleMute = vm::toggleCallMute,
                    onToggleSpeaker = vm::toggleCallSpeaker,
                    onToggleCamera = vm::toggleCallCamera,
                    onEndCall = vm::endCall
                )
            }
        }

        // Add Video Modal
        if (state.showAddVideoModal) {
            AddVideoDialog(
                onDismiss = vm::closeAddVideoModal,
                onAdd = vm::addCustomVideo
            )
        }

        // Download Quality Modal
        state.downloadModalVideo?.let { target ->
            DownloadQualityDialog(
                video = target,
                onDismiss = vm::closeDownloadModal,
                onStartDownload = { quality, bytes ->
                    vm.startDownload(target, quality, bytes)
                }
            )
        }

        // Intro Splash overlay
        AnimatedVisibility(
            visible = state.showSplash,
            enter = fadeIn(),
            exit = fadeOut()
        ) {
            CinePulseIntroSplash(onSkip = vm::dismissSplash)
        }
    }
}
