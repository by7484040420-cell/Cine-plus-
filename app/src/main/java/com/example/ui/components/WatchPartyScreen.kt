package com.example.ui.components

import android.content.Intent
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
import androidx.compose.material.icons.automirrored.rounded.Send
import androidx.compose.material.icons.rounded.Groups
import androidx.compose.material.icons.rounded.Pause
import androidx.compose.material.icons.rounded.PlayArrow
import androidx.compose.material.icons.rounded.Share
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.OutlinedTextFieldDefaults
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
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
import androidx.compose.ui.unit.sp
import com.example.data.model.VideoItem
import com.example.data.model.WatchPartyState
import com.example.ui.theme.EmeraldContainer
import com.example.ui.theme.EmeraldLight
import com.example.ui.theme.EmeraldText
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
fun WatchPartyScreen(
    party: WatchPartyState,
    catalog: List<VideoItem>,
    onTogglePlayback: () -> Unit,
    onJoinRoom: (String) -> Unit,
    onSendMessage: (String) -> Unit,
    onSendReaction: (String) -> Unit,
    onSelectVideo: (VideoItem) -> Unit,
    contentPadding: PaddingValues
) {
    val context = LocalContext.current
    var roomCodeInput by remember { mutableStateOf("") }
    var chatDraft by remember { mutableStateOf("") }
    val activeVideo = party.video ?: catalog.first()

    LazyColumn(
        modifier = Modifier
            .fillMaxSize()
            .statusBarsPadding()
            .testTag("watch_party_screen"),
        contentPadding = PaddingValues(
            start = 16.dp,
            end = 16.dp,
            top = 12.dp,
            bottom = contentPadding.calculateBottomPadding() + 92.dp
        ),
        verticalArrangement = Arrangement.spacedBy(14.dp)
    ) {
        // Header + Room Badge
        item {
            Row(
                modifier = Modifier.fillMaxWidth(),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.SpaceBetween
            ) {
                Column {
                    Text(
                        text = "Watch Party",
                        style = MaterialTheme.typography.headlineLarge,
                        color = TextPrimary
                    )
                    Row(
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.spacedBy(6.dp)
                    ) {
                        Icon(
                            imageVector = Icons.Rounded.Groups,
                            contentDescription = null,
                            tint = EmeraldLight,
                            modifier = Modifier.size(16.dp)
                        )
                        Text(
                            text = "Room ${party.roomCode} • ${party.participants.size} synced",
                            style = MaterialTheme.typography.labelMedium,
                            color = EmeraldLight
                        )
                    }
                }
                IconButton(
                    onClick = {
                        val sendIntent = Intent(Intent.ACTION_SEND).apply {
                            type = "text/plain"
                            putExtra(
                                Intent.EXTRA_TEXT,
                                "Join my CinePulse Watch Party (${activeVideo.title}) using code: ${party.roomCode}"
                            )
                        }
                        runCatching {
                            context.startActivity(Intent.createChooser(sendIntent, "Invite Friends"))
                        }
                    },
                    modifier = Modifier
                        .clip(CircleShape)
                        .background(EmeraldContainer)
                        .border(1.dp, EmeraldLight.copy(alpha = 0.4f), CircleShape)
                        .testTag("party_share_code_button")
                ) {
                    Icon(
                        imageVector = Icons.Rounded.Share,
                        contentDescription = "Share room code",
                        tint = EmeraldText
                    )
                }
            }
        }

        // Synced Player Preview Card
        item {
            val shape = RoundedCornerShape(18.dp)
            Box(
                modifier = Modifier
                    .fillMaxWidth()
                    .aspectRatio(16f / 9f)
                    .clip(shape)
                    .border(1.dp, ObsidianBorderStrong, shape)
            ) {
                Image(
                    painter = painterResource(id = activeVideo.posterResId),
                    contentDescription = activeVideo.title,
                    contentScale = ContentScale.Crop,
                    modifier = Modifier.fillMaxSize()
                )
                Box(
                    modifier = Modifier
                        .fillMaxSize()
                        .background(
                            Brush.verticalGradient(listOf(Color(0x44000000), Color(0xBB060609)))
                        )
                )

                // Live Emoji Reaction Bursts
                party.reactions.forEach { reaction ->
                    Text(
                        text = reaction.emoji,
                        fontSize = 26.sp,
                        modifier = Modifier
                            .align(Alignment.BottomStart)
                            .padding(
                                start = (reaction.offsetFraction * 260).dp,
                                bottom = 68.dp
                            )
                    )
                }

                LivePulseBadge(
                    text = if (party.isPlaying) "SYNCED" else "PAUSED",
                    modifier = Modifier
                        .align(Alignment.TopStart)
                        .padding(10.dp)
                )

                IconButton(
                    onClick = onTogglePlayback,
                    modifier = Modifier
                        .size(54.dp)
                        .align(Alignment.Center)
                        .clip(CircleShape)
                        .background(RubyPrimary.copy(alpha = 0.9f))
                        .testTag("party_play_pause_button")
                ) {
                    Icon(
                        imageVector = if (party.isPlaying) Icons.Rounded.Pause else Icons.Rounded.PlayArrow,
                        contentDescription = "Sync play/pause",
                        tint = Color.White,
                        modifier = Modifier.size(30.dp)
                    )
                }

                Column(
                    modifier = Modifier
                        .align(Alignment.BottomStart)
                        .padding(12.dp)
                ) {
                    Text(
                        text = activeVideo.title,
                        style = MaterialTheme.typography.titleMedium,
                        color = TextPrimary,
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis
                    )
                    Text(
                        text = "${activeVideo.category.label} • ${activeVideo.quality}",
                        style = MaterialTheme.typography.bodySmall,
                        color = TextSecondary
                    )
                }
            }
        }

        // Quick Reaction Row
        item {
            Row(
                modifier = Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.spacedBy(8.dp)
            ) {
                listOf("🔥", "👏", "😂", "❤️", "😮").forEach { emoji ->
                    Surface(
                        color = ObsidianCardElevated,
                        shape = RoundedCornerShape(12.dp),
                        modifier = Modifier
                            .weight(1f)
                            .height(48.dp)
                            .clip(RoundedCornerShape(12.dp))
                            .border(1.dp, ObsidianBorder, RoundedCornerShape(12.dp))
                            .clickable { onSendReaction(emoji) }
                    ) {
                        Box(contentAlignment = Alignment.Center) {
                            Text(text = emoji, fontSize = 20.sp)
                        }
                    }
                }
            }
        }

        // Join Room by Code
        item {
            Row(
                modifier = Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.spacedBy(8.dp),
                verticalAlignment = Alignment.CenterVertically
            ) {
                OutlinedTextField(
                    value = roomCodeInput,
                    onValueChange = { roomCodeInput = it.uppercase() },
                    placeholder = { Text("Enter room code (e.g. CP-9012)", color = TextMuted) },
                    singleLine = true,
                    shape = RoundedCornerShape(14.dp),
                    colors = OutlinedTextFieldDefaults.colors(
                        focusedContainerColor = ObsidianCard,
                        unfocusedContainerColor = ObsidianCard,
                        focusedBorderColor = EmeraldLight,
                        unfocusedBorderColor = ObsidianBorder,
                        focusedTextColor = TextPrimary,
                        unfocusedTextColor = TextPrimary
                    ),
                    modifier = Modifier
                        .weight(1f)
                        .testTag("party_code_input")
                )
                EmeraldPillButton(
                    text = "Join",
                    onClick = {
                        if (roomCodeInput.isNotBlank()) {
                            onJoinRoom(roomCodeInput)
                            roomCodeInput = ""
                        }
                    },
                    modifier = Modifier.testTag("party_join_button")
                )
            }
        }

        // Switch Movie in Room
        item {
            Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                Text(
                    text = "Switch Room Stream",
                    style = MaterialTheme.typography.titleMedium,
                    color = TextPrimary
                )
                LazyRow(horizontalArrangement = Arrangement.spacedBy(10.dp)) {
                    items(catalog.take(6), key = { "sw_${it.id}" }) { vid ->
                        val isSelected = vid.id == activeVideo.id
                        Row(
                            modifier = Modifier
                                .clip(RoundedCornerShape(12.dp))
                                .background(if (isSelected) RubyPrimary.copy(alpha = 0.2f) else ObsidianCard)
                                .border(
                                    1.dp,
                                    if (isSelected) RubyBright else ObsidianBorder,
                                    RoundedCornerShape(12.dp)
                                )
                                .clickable { onSelectVideo(vid) }
                                .padding(6.dp),
                            verticalAlignment = Alignment.CenterVertically,
                            horizontalArrangement = Arrangement.spacedBy(8.dp)
                        ) {
                            Image(
                                painter = painterResource(id = vid.posterResId),
                                contentDescription = vid.title,
                                contentScale = ContentScale.Crop,
                                modifier = Modifier
                                    .width(56.dp)
                                    .height(36.dp)
                                    .clip(RoundedCornerShape(8.dp))
                            )
                            Text(
                                text = vid.title,
                                style = MaterialTheme.typography.bodySmall,
                                color = TextPrimary,
                                fontWeight = if (isSelected) FontWeight.Bold else FontWeight.Normal,
                                maxLines = 1,
                                overflow = TextOverflow.Ellipsis,
                                modifier = Modifier.padding(end = 6.dp)
                            )
                        }
                    }
                }
            }
        }

        // Live Party Chat Card
        item {
            Surface(
                color = ObsidianCard,
                shape = RoundedCornerShape(16.dp),
                modifier = Modifier
                    .fillMaxWidth()
                    .border(1.dp, ObsidianBorder, RoundedCornerShape(16.dp))
            ) {
                Column(
                    modifier = Modifier.padding(14.dp),
                    verticalArrangement = Arrangement.spacedBy(8.dp)
                ) {
                    Text(
                        text = "Room Chat",
                        style = MaterialTheme.typography.titleMedium,
                        color = TextPrimary
                    )
                    party.messages.takeLast(6).forEach { msg ->
                        Column {
                            Text(
                                text = "${msg.senderName} • ${msg.timestampLabel}",
                                style = MaterialTheme.typography.labelSmall,
                                color = when {
                                    msg.isSystem -> EmeraldLight
                                    msg.isMine -> RubyBright
                                    else -> TextMuted
                                }
                            )
                            Text(
                                text = msg.text,
                                style = MaterialTheme.typography.bodyMedium,
                                color = TextPrimary
                            )
                        }
                    }
                    Spacer(modifier = Modifier.height(4.dp))
                    Row(
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.spacedBy(8.dp)
                    ) {
                        OutlinedTextField(
                            value = chatDraft,
                            onValueChange = { chatDraft = it },
                            placeholder = { Text("Say something to the room…", color = TextMuted) },
                            singleLine = true,
                            shape = RoundedCornerShape(20.dp),
                            colors = OutlinedTextFieldDefaults.colors(
                                focusedContainerColor = ObsidianCardElevated,
                                unfocusedContainerColor = ObsidianCardElevated,
                                focusedBorderColor = RubyBright.copy(alpha = 0.6f),
                                unfocusedBorderColor = ObsidianBorder,
                                focusedTextColor = TextPrimary,
                                unfocusedTextColor = TextPrimary
                            ),
                            modifier = Modifier.weight(1f)
                        )
                        IconButton(
                            onClick = {
                                if (chatDraft.isNotBlank()) {
                                    onSendMessage(chatDraft)
                                    chatDraft = ""
                                }
                            },
                            modifier = Modifier
                                .size(48.dp)
                                .clip(CircleShape)
                                .background(RubyPrimary)
                        ) {
                            Icon(
                                imageVector = Icons.AutoMirrored.Rounded.Send,
                                contentDescription = "Send room message",
                                tint = Color.White,
                                modifier = Modifier.size(18.dp)
                            )
                        }
                    }
                }
            }
        }
    }
}
