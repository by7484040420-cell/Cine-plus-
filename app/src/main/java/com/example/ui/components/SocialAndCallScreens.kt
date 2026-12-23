package com.example.ui.components

import androidx.activity.compose.BackHandler
import androidx.compose.animation.core.FastOutSlowInEasing
import androidx.compose.animation.core.RepeatMode
import androidx.compose.animation.core.animateFloat
import androidx.compose.animation.core.infiniteRepeatable
import androidx.compose.animation.core.rememberInfiniteTransition
import androidx.compose.animation.core.tween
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
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.statusBarsPadding
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.rounded.ArrowBack
import androidx.compose.material.icons.automirrored.rounded.Send
import androidx.compose.material.icons.rounded.Call
import androidx.compose.material.icons.rounded.CallEnd
import androidx.compose.material.icons.rounded.Mic
import androidx.compose.material.icons.rounded.MicOff
import androidx.compose.material.icons.rounded.PersonAdd
import androidx.compose.material.icons.rounded.Videocam
import androidx.compose.material.icons.rounded.VideocamOff
import androidx.compose.material.icons.rounded.VolumeUp
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.OutlinedTextFieldDefaults
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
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
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import com.example.data.model.CallSession
import com.example.data.model.ChatMessage
import com.example.data.model.SocialFriend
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
import kotlinx.coroutines.delay

@Composable
fun SocialHubScreen(
    friends: List<SocialFriend>,
    messages: List<ChatMessage>,
    activeChatFriendId: String?,
    onOpenChat: (String?) -> Unit,
    onSendMessage: (friendId: String, text: String) -> Unit,
    onStartCall: (SocialFriend, isVideo: Boolean) -> Unit,
    onAddFriend: (name: String, handle: String) -> Unit,
    contentPadding: PaddingValues
) {
    val activeFriend = friends.firstOrNull { it.id == activeChatFriendId }
    var showAddDialog by remember { mutableStateOf(false) }

    if (activeFriend != null) {
        BackHandler { onOpenChat(null) }
        DirectChatView(
            friend = activeFriend,
            messages = messages.filter { it.friendId == activeFriend.id },
            onBack = { onOpenChat(null) },
            onSend = { onSendMessage(activeFriend.id, it) },
            onVoiceCall = { onStartCall(activeFriend, false) },
            onVideoCall = { onStartCall(activeFriend, true) },
            bottomInset = contentPadding.calculateBottomPadding()
        )
        return
    }

    LazyColumn(
        modifier = Modifier
            .fillMaxSize()
            .statusBarsPadding()
            .testTag("social_hub_screen"),
        contentPadding = PaddingValues(
            start = 16.dp,
            end = 16.dp,
            top = 12.dp,
            bottom = contentPadding.calculateBottomPadding() + 92.dp
        ),
        verticalArrangement = Arrangement.spacedBy(12.dp)
    ) {
        item {
            Row(
                modifier = Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.SpaceBetween,
                verticalAlignment = Alignment.CenterVertically
            ) {
                Column {
                    Text(
                        text = "Social Hub",
                        style = MaterialTheme.typography.headlineLarge,
                        color = TextPrimary
                    )
                    Text(
                        text = "${friends.count { it.isOnline }} friends online now",
                        style = MaterialTheme.typography.bodySmall,
                        color = EmeraldLight
                    )
                }
                IconButton(
                    onClick = { showAddDialog = true },
                    modifier = Modifier
                        .clip(CircleShape)
                        .background(ObsidianCardElevated)
                        .border(1.dp, ObsidianBorderStrong, CircleShape)
                        .testTag("social_add_friend_button")
                ) {
                    Icon(
                        imageVector = Icons.Rounded.PersonAdd,
                        contentDescription = "Add friend",
                        tint = TextPrimary
                    )
                }
            }
        }

        items(friends, key = { it.id }) { friend ->
            val lastMessage = messages.lastOrNull { it.friendId == friend.id }
            val shape = RoundedCornerShape(16.dp)
            Surface(
                modifier = Modifier
                    .fillMaxWidth()
                    .clip(shape)
                    .border(1.dp, ObsidianBorder, shape)
                    .clickable { onOpenChat(friend.id) }
                    .testTag("friend_row_${friend.id}"),
                color = ObsidianCard,
                shape = shape
            ) {
                Row(
                    modifier = Modifier.padding(12.dp),
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(12.dp)
                ) {
                    AvatarCircle(
                        initials = friend.initials,
                        accentColor = Color(friend.accentHex),
                        isOnline = friend.isOnline,
                        sizeDp = 48
                    )
                    Column(modifier = Modifier.weight(1f)) {
                        Text(
                            text = friend.name,
                            style = MaterialTheme.typography.titleMedium,
                            color = TextPrimary,
                            maxLines = 1,
                            overflow = TextOverflow.Ellipsis
                        )
                        Text(
                            text = lastMessage?.text ?: friend.statusText,
                            style = MaterialTheme.typography.bodySmall,
                            color = if (friend.isOnline) EmeraldLight else TextMuted,
                            maxLines = 1,
                            overflow = TextOverflow.Ellipsis
                        )
                        if (!friend.currentlyWatching.isNullOrBlank()) {
                            Text(
                                text = "Watching: ${friend.currentlyWatching}",
                                style = MaterialTheme.typography.labelMedium,
                                color = RubyBright,
                                maxLines = 1,
                                overflow = TextOverflow.Ellipsis
                            )
                        }
                    }
                    IconButton(onClick = { onStartCall(friend, false) }) {
                        Icon(
                            imageVector = Icons.Rounded.Call,
                            contentDescription = "Voice call ${friend.name}",
                            tint = EmeraldLight,
                            modifier = Modifier.size(20.dp)
                        )
                    }
                    IconButton(onClick = { onStartCall(friend, true) }) {
                        Icon(
                            imageVector = Icons.Rounded.Videocam,
                            contentDescription = "Video call ${friend.name}",
                            tint = RubyBright,
                            modifier = Modifier.size(22.dp)
                        )
                    }
                }
            }
        }
    }

    if (showAddDialog) {
        var name by remember { mutableStateOf("") }
        var handle by remember { mutableStateOf("") }
        AlertDialog(
            onDismissRequest = { showAddDialog = false },
            containerColor = ObsidianCardElevated,
            titleContentColor = TextPrimary,
            title = { Text("Add Friend", style = MaterialTheme.typography.headlineMedium) },
            text = {
                Column(verticalArrangement = Arrangement.spacedBy(10.dp)) {
                    OutlinedTextField(
                        value = name,
                        onValueChange = { name = it },
                        label = { Text("Name") },
                        singleLine = true,
                        modifier = Modifier.fillMaxWidth()
                    )
                    OutlinedTextField(
                        value = handle,
                        onValueChange = { handle = it },
                        label = { Text("Handle (e.g. @alex)") },
                        singleLine = true,
                        modifier = Modifier.fillMaxWidth()
                    )
                }
            },
            confirmButton = {
                TextButton(
                    onClick = {
                        if (name.isNotBlank()) {
                            onAddFriend(name, handle)
                            showAddDialog = false
                        }
                    }
                ) {
                    Text("Add", color = RubyBright, fontWeight = FontWeight.Bold)
                }
            },
            dismissButton = {
                TextButton(onClick = { showAddDialog = false }) {
                    Text("Cancel", color = TextSecondary)
                }
            }
        )
    }
}

@Composable
private fun DirectChatView(
    friend: SocialFriend,
    messages: List<ChatMessage>,
    onBack: () -> Unit,
    onSend: (String) -> Unit,
    onVoiceCall: () -> Unit,
    onVideoCall: () -> Unit,
    bottomInset: androidx.compose.ui.unit.Dp
) {
    var draft by remember { mutableStateOf("") }

    Column(
        modifier = Modifier
            .fillMaxSize()
            .statusBarsPadding()
            .imePadding()
            .padding(bottom = bottomInset + 64.dp)
    ) {
        // Header
        Row(
            modifier = Modifier
                .fillMaxWidth()
                .background(ObsidianCard)
                .border(1.dp, ObsidianBorder)
                .padding(horizontal = 6.dp, vertical = 8.dp),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(8.dp)
        ) {
            IconButton(onClick = onBack) {
                Icon(
                    imageVector = Icons.AutoMirrored.Rounded.ArrowBack,
                    contentDescription = "Back to friends",
                    tint = TextPrimary
                )
            }
            AvatarCircle(
                initials = friend.initials,
                accentColor = Color(friend.accentHex),
                isOnline = friend.isOnline,
                sizeDp = 38
            )
            Column(modifier = Modifier.weight(1f)) {
                Text(friend.name, style = MaterialTheme.typography.titleMedium, color = TextPrimary)
                Text(
                    text = if (friend.isOnline) "Online" else friend.statusText,
                    style = MaterialTheme.typography.bodySmall,
                    color = if (friend.isOnline) EmeraldLight else TextMuted
                )
            }
            IconButton(onClick = onVoiceCall) {
                Icon(Icons.Rounded.Call, contentDescription = "Voice call", tint = EmeraldLight)
            }
            IconButton(onClick = onVideoCall) {
                Icon(Icons.Rounded.Videocam, contentDescription = "Video call", tint = RubyBright)
            }
        }

        // Messages
        LazyColumn(
            modifier = Modifier
                .weight(1f)
                .fillMaxWidth()
                .padding(horizontal = 14.dp),
            contentPadding = PaddingValues(vertical = 12.dp),
            verticalArrangement = Arrangement.spacedBy(8.dp)
        ) {
            items(messages, key = { it.id }) { msg ->
                Row(
                    modifier = Modifier.fillMaxWidth(),
                    horizontalArrangement = if (msg.isMine) Arrangement.End else Arrangement.Start
                ) {
                    Surface(
                        color = if (msg.isMine) RubyPrimary else ObsidianCardElevated,
                        shape = RoundedCornerShape(
                            topStart = 16.dp,
                            topEnd = 16.dp,
                            bottomStart = if (msg.isMine) 16.dp else 4.dp,
                            bottomEnd = if (msg.isMine) 4.dp else 16.dp
                        ),
                        modifier = Modifier.widthIn(max = 270.dp)
                    ) {
                        Column(modifier = Modifier.padding(horizontal = 12.dp, vertical = 8.dp)) {
                            Text(msg.text, style = MaterialTheme.typography.bodyMedium, color = TextPrimary)
                            Spacer(modifier = Modifier.height(2.dp))
                            Text(
                                text = msg.timestampLabel,
                                style = MaterialTheme.typography.labelSmall,
                                color = if (msg.isMine) Color(0xFFFFE4E6) else TextMuted
                            )
                        }
                    }
                }
            }
        }

        // Input row
        Row(
            modifier = Modifier
                .fillMaxWidth()
                .padding(horizontal = 12.dp, vertical = 8.dp),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(8.dp)
        ) {
            OutlinedTextField(
                value = draft,
                onValueChange = { draft = it },
                placeholder = { Text("Message ${friend.name}…", color = TextMuted) },
                singleLine = true,
                shape = RoundedCornerShape(24.dp),
                colors = OutlinedTextFieldDefaults.colors(
                    focusedContainerColor = ObsidianCard,
                    unfocusedContainerColor = ObsidianCard,
                    focusedBorderColor = RubyBright.copy(alpha = 0.6f),
                    unfocusedBorderColor = ObsidianBorder,
                    focusedTextColor = TextPrimary,
                    unfocusedTextColor = TextPrimary
                ),
                modifier = Modifier
                    .weight(1f)
                    .testTag("chat_message_input")
            )
            IconButton(
                onClick = {
                    if (draft.isNotBlank()) {
                        onSend(draft)
                        draft = ""
                    }
                },
                modifier = Modifier
                    .size(48.dp)
                    .clip(CircleShape)
                    .background(RubyPrimary)
                    .testTag("chat_send_button")
            ) {
                Icon(
                    imageVector = Icons.AutoMirrored.Rounded.Send,
                    contentDescription = "Send message",
                    tint = Color.White,
                    modifier = Modifier.size(20.dp)
                )
            }
        }
    }
}

@Composable
fun CallOverlayScreen(
    call: CallSession,
    onTick: () -> Unit,
    onToggleMute: () -> Unit,
    onToggleSpeaker: () -> Unit,
    onToggleCamera: () -> Unit,
    onEndCall: () -> Unit
) {
    BackHandler { onEndCall() }

    LaunchedEffect(call.friend.id) {
        while (true) {
            delay(1000)
            onTick()
        }
    }

    val infinite = rememberInfiniteTransition(label = "call_ring")
    val ringScale by infinite.animateFloat(
        initialValue = 1f,
        targetValue = 1.24f,
        animationSpec = infiniteRepeatable(tween(1100, easing = FastOutSlowInEasing), RepeatMode.Reverse),
        label = "ring_scale"
    )

    val mins = call.elapsedSeconds / 60
    val secs = call.elapsedSeconds % 60
    val durationLabel = "%02d:%02d".format(mins, secs)

    Box(
        modifier = Modifier
            .fillMaxSize()
            .background(
                Brush.verticalGradient(
                    listOf(Color(0xFF150A12), ObsidianBg, Color(0xFF071310))
                )
            )
            .statusBarsPadding()
            .padding(24.dp)
            .testTag("call_overlay_screen")
    ) {
        Column(
            modifier = Modifier.align(Alignment.TopCenter),
            horizontalAlignment = Alignment.CenterHorizontally
        ) {
            Spacer(modifier = Modifier.height(48.dp))
            Text(
                text = if (call.isVideo) "VIDEO CALL" else "VOICE CALL",
                style = MaterialTheme.typography.labelMedium,
                color = EmeraldLight
            )
            Spacer(modifier = Modifier.height(6.dp))
            Text(
                text = call.friend.name,
                style = MaterialTheme.typography.displayMedium,
                color = TextPrimary
            )
            Spacer(modifier = Modifier.height(4.dp))
            Text(
                text = if (call.elapsedSeconds < 2) "Connecting…" else durationLabel,
                style = MaterialTheme.typography.labelMedium,
                color = TextSecondary
            )
        }

        Box(modifier = Modifier.align(Alignment.Center), contentAlignment = Alignment.Center) {
            Box(
                modifier = Modifier
                    .size(164.dp)
                    .scale(ringScale)
                    .clip(CircleShape)
                    .background(Color(call.friend.accentHex).copy(alpha = 0.14f))
            )
            AvatarCircle(
                initials = call.friend.initials,
                accentColor = Color(call.friend.accentHex),
                isOnline = true,
                sizeDp = 112
            )
        }

        Row(
            modifier = Modifier
                .align(Alignment.BottomCenter)
                .padding(bottom = 32.dp)
                .clip(RoundedCornerShape(32.dp))
                .background(ObsidianCardElevated)
                .border(1.dp, ObsidianBorderStrong, RoundedCornerShape(32.dp))
                .padding(horizontal = 16.dp, vertical = 12.dp),
            horizontalArrangement = Arrangement.spacedBy(16.dp),
            verticalAlignment = Alignment.CenterVertically
        ) {
            IconButton(
                onClick = onToggleMute,
                modifier = Modifier
                    .size(52.dp)
                    .clip(CircleShape)
                    .background(if (call.isMuted) Color.White else Color(0xFF282834))
            ) {
                Icon(
                    imageVector = if (call.isMuted) Icons.Rounded.MicOff else Icons.Rounded.Mic,
                    contentDescription = "Toggle microphone",
                    tint = if (call.isMuted) ObsidianBg else Color.White
                )
            }
            if (call.isVideo) {
                IconButton(
                    onClick = onToggleCamera,
                    modifier = Modifier
                        .size(52.dp)
                        .clip(CircleShape)
                        .background(if (!call.isCameraOn) Color.White else Color(0xFF282834))
                ) {
                    Icon(
                        imageVector = if (call.isCameraOn) Icons.Rounded.Videocam else Icons.Rounded.VideocamOff,
                        contentDescription = "Toggle camera",
                        tint = if (!call.isCameraOn) ObsidianBg else Color.White
                    )
                }
            }
            IconButton(
                onClick = onToggleSpeaker,
                modifier = Modifier
                    .size(52.dp)
                    .clip(CircleShape)
                    .background(if (call.isSpeakerOn) EmeraldAccent.copy(alpha = 0.25f) else Color(0xFF282834))
            ) {
                Icon(
                    imageVector = Icons.Rounded.VolumeUp,
                    contentDescription = "Toggle speaker",
                    tint = if (call.isSpeakerOn) EmeraldLight else Color.White
                )
            }
            IconButton(
                onClick = onEndCall,
                modifier = Modifier
                    .size(56.dp)
                    .clip(CircleShape)
                    .background(RubyPrimary)
                    .testTag("end_call_button")
            ) {
                Icon(
                    imageVector = Icons.Rounded.CallEnd,
                    contentDescription = "End call",
                    tint = Color.White,
                    modifier = Modifier.size(26.dp)
                )
            }
        }
    }
}
