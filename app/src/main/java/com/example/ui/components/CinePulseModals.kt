package com.example.ui.components

import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.lazy.LazyRow
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.rounded.Download
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.OutlinedTextFieldDefaults
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import com.example.data.model.VideoCategory
import com.example.data.model.VideoItem
import com.example.ui.theme.EmeraldLight
import com.example.ui.theme.ObsidianBorder
import com.example.ui.theme.ObsidianCard
import com.example.ui.theme.ObsidianCardElevated
import com.example.ui.theme.RubyBright
import com.example.ui.theme.TextMuted
import com.example.ui.theme.TextPrimary
import com.example.ui.theme.TextSecondary

@Composable
fun AddVideoDialog(
    onDismiss: () -> Unit,
    onAdd: (title: String, description: String, category: VideoCategory, year: String, language: String, streamUrl: String) -> Unit
) {
    var title by remember { mutableStateOf("") }
    var description by remember { mutableStateOf("") }
    var url by remember { mutableStateOf("") }
    var year by remember { mutableStateOf("2026") }
    var language by remember { mutableStateOf("Hindi / English") }
    var category by remember { mutableStateOf(VideoCategory.MOVIES) }

    AlertDialog(
        onDismissRequest = onDismiss,
        containerColor = ObsidianCardElevated,
        titleContentColor = TextPrimary,
        title = { Text("Add Video or Stream", style = MaterialTheme.typography.headlineMedium) },
        text = {
            Column(verticalArrangement = Arrangement.spacedBy(10.dp)) {
                OutlinedTextField(
                    value = title,
                    onValueChange = { title = it },
                    label = { Text("Title *") },
                    singleLine = true,
                    colors = modalFieldColors(),
                    modifier = Modifier
                        .fillMaxWidth()
                        .testTag("add_video_title_input")
                )
                OutlinedTextField(
                    value = url,
                    onValueChange = { url = it },
                    label = { Text("MP4 / HLS (.m3u8) / Archive URL") },
                    singleLine = true,
                    colors = modalFieldColors(),
                    modifier = Modifier
                        .fillMaxWidth()
                        .testTag("add_video_url_input")
                )
                LazyRow(horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                    items(VideoCategory.entries) { cat ->
                        CategoryFilterChip(
                            label = cat.label,
                            selected = cat == category,
                            onClick = { category = cat },
                            testTag = "add_cat_${cat.name.lowercase()}",
                            compact = true
                        )
                    }
                }
                Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    OutlinedTextField(
                        value = year,
                        onValueChange = { year = it.take(4) },
                        label = { Text("Year") },
                        singleLine = true,
                        colors = modalFieldColors(),
                        modifier = Modifier.weight(1f)
                    )
                    OutlinedTextField(
                        value = language,
                        onValueChange = { language = it },
                        label = { Text("Language") },
                        singleLine = true,
                        colors = modalFieldColors(),
                        modifier = Modifier.weight(1.4f)
                    )
                }
                OutlinedTextField(
                    value = description,
                    onValueChange = { description = it },
                    label = { Text("Short description") },
                    maxLines = 2,
                    colors = modalFieldColors(),
                    modifier = Modifier.fillMaxWidth()
                )
            }
        },
        confirmButton = {
            TextButton(
                onClick = {
                    if (title.isNotBlank()) {
                        onAdd(title, description, category, year, language, url)
                    }
                },
                modifier = Modifier.testTag("add_video_confirm_button")
            ) {
                Text("Add to Library", color = RubyBright, fontWeight = FontWeight.Bold)
            }
        },
        dismissButton = {
            TextButton(onClick = onDismiss) {
                Text("Cancel", color = TextSecondary)
            }
        }
    )
}

@Composable
fun DownloadQualityDialog(
    video: VideoItem,
    onDismiss: () -> Unit,
    onStartDownload: (quality: String, sizeBytes: Long) -> Unit
) {
    val options = listOf(
        Triple("1080p Full HD", "Best sharpness • Dolby Audio", 1180L * 1024L * 1024L),
        Triple("720p HD", "Balanced quality & storage", 640L * 1024L * 1024L),
        Triple("480p Data Saver", "Fast offline save on mobile data", 295L * 1024L * 1024L),
        Triple("Audio Only (AAC)", "Compact soundtrack / podcast copy", 48L * 1024L * 1024L)
    )

    AlertDialog(
        onDismissRequest = onDismiss,
        containerColor = ObsidianCardElevated,
        titleContentColor = TextPrimary,
        title = { Text("Save Offline", style = MaterialTheme.typography.headlineMedium) },
        text = {
            Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                Text(
                    text = video.title,
                    style = MaterialTheme.typography.bodyMedium,
                    color = TextSecondary
                )
                options.forEach { (label, hint, bytes) ->
                    val mb = bytes / (1024L * 1024L)
                    Surface(
                        color = ObsidianCard,
                        shape = RoundedCornerShape(12.dp),
                        modifier = Modifier
                            .fillMaxWidth()
                            .border(1.dp, ObsidianBorder, RoundedCornerShape(12.dp))
                            .clickable { onStartDownload(label, bytes) }
                            .testTag("download_option_${label.take(4).lowercase()}")
                    ) {
                        Row(
                            modifier = Modifier.padding(12.dp),
                            verticalAlignment = Alignment.CenterVertically,
                            horizontalArrangement = Arrangement.SpaceBetween
                        ) {
                            Column(modifier = Modifier.weight(1f)) {
                                Text(label, style = MaterialTheme.typography.titleSmall, color = TextPrimary)
                                Text(hint, style = MaterialTheme.typography.bodySmall, color = TextMuted)
                            }
                            Row(
                                verticalAlignment = Alignment.CenterVertically,
                                horizontalArrangement = Arrangement.spacedBy(6.dp)
                            ) {
                                Text("$mb MB", style = MaterialTheme.typography.labelMedium, color = EmeraldLight)
                                Icon(Icons.Rounded.Download, contentDescription = null, tint = RubyBright)
                            }
                        }
                    }
                }
            }
        },
        confirmButton = {},
        dismissButton = {
            TextButton(onClick = onDismiss) {
                Text("Close", color = TextSecondary)
            }
        }
    )
}

@Composable
private fun modalFieldColors() = OutlinedTextFieldDefaults.colors(
    focusedContainerColor = ObsidianCard,
    unfocusedContainerColor = ObsidianCard,
    focusedBorderColor = RubyBright,
    unfocusedBorderColor = ObsidianBorder,
    focusedTextColor = TextPrimary,
    unfocusedTextColor = TextPrimary,
    focusedLabelColor = RubyBright,
    unfocusedLabelColor = TextMuted
)
