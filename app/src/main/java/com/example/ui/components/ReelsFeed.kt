package com.example.ui.components

import android.content.Intent
import androidx.compose.animation.core.animateFloatAsState
import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.gestures.detectTapGestures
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
import androidx.compose.foundation.pager.VerticalPager
import androidx.compose.foundation.pager.rememberPagerState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.rounded.Bookmark
import androidx.compose.material.icons.rounded.BookmarkBorder
import androidx.compose.material.icons.rounded.ChatBubbleOutline
import androidx.compose.material.icons.rounded.Favorite
import androidx.compose.material.icons.rounded.FavoriteBorder
import androidx.compose.material.icons.rounded.MusicNote
import androidx.compose.material.icons.rounded.PlayArrow
import androidx.compose.material.icons.rounded.Share
import androidx.compose.material.icons.rounded.VolumeOff
import androidx.compose.material.icons.rounded.VolumeUp
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.scale
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import com.example.data.model.ReelItem
import com.example.ui.theme.ObsidianBorderStrong
import com.example.ui.theme.RubyBright
import com.example.ui.theme.RubyPrimary
import com.example.ui.theme.TextPrimary
import com.example.ui.theme.TextSecondary
import kotlinx.coroutines.delay

@Composable
fun ReelsFeedScreen(
    reels: List<ReelItem>,
    onToggleLike: (String) -> Unit,
    onToggleSave: (String) -> Unit,
    onWatchFullMovie: (String) -> Unit,
    contentPadding: PaddingValues
) {
    val context = LocalContext.current
    val pagerState = rememberPagerState(pageCount = { reels.size })
    var isMuted by remember { mutableStateOf(false) }

    Box(
        modifier = Modifier
            .fillMaxSize()
            .background(Color.Black)
            .testTag("reels_feed_screen")
    ) {
        VerticalPager(
            state = pagerState,
            modifier = Modifier.fillMaxSize()
        ) { page ->
            val reel = reels[page]
            var showHeartBurst by remember { mutableStateOf(false) }
            val heartScale by animateFloatAsState(
                targetValue = if (showHeartBurst) 1.25f else 0f,
                label = "heart_burst"
            )

            LaunchedEffect(showHeartBurst) {
                if (showHeartBurst) {
                    delay(650)
                    showHeartBurst = false
                }
            }

            Box(
                modifier = Modifier
                    .fillMaxSize()
                    .pointerInput(reel.id) {
                        detectTapGestures(
                            onDoubleTap = {
                                if (!reel.isLiked) onToggleLike(reel.id)
                                showHeartBurst = true
                            }
                        )
                    }
            ) {
                Image(
                    painter = painterResource(id = reel.posterResId),
                    contentDescription = reel.title,
                    contentScale = ContentScale.Crop,
                    modifier = Modifier.fillMaxSize()
                )
                Box(
                    modifier = Modifier
                        .fillMaxSize()
                        .background(
                            Brush.verticalGradient(
                                colors = listOf(
                                    Color(0x66060609),
                                    Color(0x11060609),
                                    Color(0x55060609),
                                    Color(0xE6060609)
                                )
                            )
                        )
                )

                // Double-tap heart feedback
                if (heartScale > 0.05f) {
                    Icon(
                        imageVector = Icons.Rounded.Favorite,
                        contentDescription = null,
                        tint = RubyBright,
                        modifier = Modifier
                            .size(96.dp)
                            .scale(heartScale)
                            .align(Alignment.Center)
                    )
                }

                // Right action rail
                Column(
                    modifier = Modifier
                        .align(Alignment.BottomEnd)
                        .padding(
                            end = 12.dp,
                            bottom = contentPadding.calculateBottomPadding() + 96.dp
                        ),
                    horizontalAlignment = Alignment.CenterHorizontally,
                    verticalArrangement = Arrangement.spacedBy(12.dp)
                ) {
                    ReelActionCounter(
                        icon = if (reel.isLiked) Icons.Rounded.Favorite else Icons.Rounded.FavoriteBorder,
                        count = formatCompactCount(reel.likesCount),
                        tint = if (reel.isLiked) RubyBright else Color.White,
                        contentDescription = "Like reel",
                        onClick = { onToggleLike(reel.id) }
                    )
                    ReelActionCounter(
                        icon = Icons.Rounded.ChatBubbleOutline,
                        count = formatCompactCount(reel.commentsCount),
                        tint = Color.White,
                        contentDescription = "Comments",
                        onClick = { onWatchFullMovie(reel.videoId) }
                    )
                    ReelActionCounter(
                        icon = if (reel.isSaved) Icons.Rounded.Bookmark else Icons.Rounded.BookmarkBorder,
                        count = if (reel.isSaved) "Saved" else "Save",
                        tint = if (reel.isSaved) RubyBright else Color.White,
                        contentDescription = "Save reel",
                        onClick = { onToggleSave(reel.id) }
                    )
                    ReelActionCounter(
                        icon = Icons.Rounded.Share,
                        count = formatCompactCount(reel.sharesCount),
                        tint = Color.White,
                        contentDescription = "Share reel",
                        onClick = {
                            val sendIntent = Intent(Intent.ACTION_SEND).apply {
                                type = "text/plain"
                                putExtra(Intent.EXTRA_TEXT, "Check out ${reel.title} on CinePulse Reels!")
                            }
                            runCatching {
                                context.startActivity(Intent.createChooser(sendIntent, "Share Reel"))
                            }
                        }
                    )
                }

                // Bottom metadata & Watch Full CTA
                Column(
                    modifier = Modifier
                        .align(Alignment.BottomStart)
                        .fillMaxWidth(0.78f)
                        .padding(
                            start = 16.dp,
                            bottom = contentPadding.calculateBottomPadding() + 92.dp
                        )
                ) {
                    Surface(
                        color = RubyPrimary.copy(alpha = 0.85f),
                        shape = RoundedCornerShape(6.dp)
                    ) {
                        Text(
                            text = reel.category.label.uppercase(),
                            style = MaterialTheme.typography.labelSmall,
                            color = Color.White,
                            modifier = Modifier.padding(horizontal = 8.dp, vertical = 3.dp)
                        )
                    }
                    Spacer(modifier = Modifier.height(8.dp))
                    Text(
                        text = reel.creator,
                        style = MaterialTheme.typography.labelLarge,
                        color = TextPrimary,
                        fontWeight = FontWeight.Bold
                    )
                    Spacer(modifier = Modifier.height(4.dp))
                    Text(
                        text = reel.title,
                        style = MaterialTheme.typography.headlineMedium,
                        color = Color.White
                    )
                    Spacer(modifier = Modifier.height(4.dp))
                    Text(
                        text = reel.caption,
                        style = MaterialTheme.typography.bodyMedium,
                        color = TextSecondary,
                        maxLines = 2,
                        overflow = TextOverflow.Ellipsis
                    )
                    Spacer(modifier = Modifier.height(8.dp))
                    Row(
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.spacedBy(6.dp)
                    ) {
                        Icon(
                            imageVector = Icons.Rounded.MusicNote,
                            contentDescription = null,
                            tint = Color.White,
                            modifier = Modifier.size(14.dp)
                        )
                        Text(
                            text = reel.audioTag,
                            style = MaterialTheme.typography.bodySmall,
                            color = TextPrimary,
                            maxLines = 1,
                            overflow = TextOverflow.Ellipsis
                        )
                    }
                    Spacer(modifier = Modifier.height(12.dp))
                    RubyPrimaryButton(
                        text = "Watch Full Title",
                        icon = Icons.Rounded.PlayArrow,
                        onClick = { onWatchFullMovie(reel.videoId) },
                        modifier = Modifier.testTag("reel_watch_full_${reel.id}")
                    )
                }
            }
        }

        // Top Reels bar
        Row(
            modifier = Modifier
                .fillMaxWidth()
                .statusBarsPadding()
                .padding(horizontal = 16.dp, vertical = 10.dp),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.SpaceBetween
        ) {
            Text(
                text = "Reels",
                style = MaterialTheme.typography.headlineLarge,
                color = Color.White
            )
            IconButton(
                onClick = { isMuted = !isMuted },
                modifier = Modifier
                    .clip(CircleShape)
                    .background(Color(0x66000000))
                    .border(1.dp, ObsidianBorderStrong, CircleShape)
            ) {
                Icon(
                    imageVector = if (isMuted) Icons.Rounded.VolumeOff else Icons.Rounded.VolumeUp,
                    contentDescription = if (isMuted) "Unmute" else "Mute",
                    tint = Color.White
                )
            }
        }
    }
}

@Composable
private fun ReelActionCounter(
    icon: androidx.compose.ui.graphics.vector.ImageVector,
    count: String,
    tint: Color,
    contentDescription: String,
    onClick: () -> Unit
) {
    Column(horizontalAlignment = Alignment.CenterHorizontally) {
        IconButton(
            onClick = onClick,
            modifier = Modifier
                .clip(CircleShape)
                .background(Color(0x77000000))
                .border(1.dp, ObsidianBorderStrong.copy(alpha = 0.5f), CircleShape)
        ) {
            Icon(
                imageVector = icon,
                contentDescription = contentDescription,
                tint = tint,
                modifier = Modifier.size(24.dp)
            )
        }
        Spacer(modifier = Modifier.height(2.dp))
        Text(
            text = count,
            style = MaterialTheme.typography.labelMedium,
            color = Color.White
        )
    }
}

private fun formatCompactCount(count: Int): String {
    return if (count >= 1000) "${"%.1f".format(count / 1000f)}K" else count.toString()
}
