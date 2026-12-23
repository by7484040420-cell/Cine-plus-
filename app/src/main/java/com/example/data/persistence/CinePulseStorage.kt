package com.example.data.persistence

import android.content.Context
import androidx.datastore.preferences.core.booleanPreferencesKey
import androidx.datastore.preferences.core.edit
import androidx.datastore.preferences.core.stringPreferencesKey
import androidx.datastore.preferences.core.stringSetPreferencesKey
import androidx.datastore.preferences.preferencesDataStore
import com.example.data.model.DataSaverMode
import com.example.data.model.StreamSource
import com.example.data.model.StreamSourceType
import com.example.data.model.VideoCategory
import com.example.data.model.VideoItem
import com.example.data.model.WatchHistoryEntry
import com.example.R
import kotlinx.coroutines.flow.first
import org.json.JSONArray
import org.json.JSONObject

private val Context.cinePulseStore by preferencesDataStore(name = "cinepulse_prefs")

data class PersistedAppState(
    val watchlistIds: Set<String> = emptySet(),
    val dataSaverMode: DataSaverMode = DataSaverMode.AUTO,
    val autoplayEnabled: Boolean = true,
    val customBackendOrigin: String = "",
    val history: List<WatchHistoryEntry> = emptyList(),
    val customVideos: List<VideoItem> = emptyList()
)

class CinePulseStorage(private val context: Context) {

    private object Keys {
        val WATCHLIST = stringSetPreferencesKey("watchlist_ids")
        val DATA_SAVER = stringPreferencesKey("data_saver_mode")
        val AUTOPLAY = booleanPreferencesKey("autoplay_enabled")
        val BACKEND_ORIGIN = stringPreferencesKey("backend_origin")
        val HISTORY_JSON = stringPreferencesKey("watch_history_json")
        val CUSTOM_VIDEOS_JSON = stringPreferencesKey("custom_videos_json")
    }

    suspend fun load(): PersistedAppState {
        val prefs = context.cinePulseStore.data.first()
        val saverRaw = prefs[Keys.DATA_SAVER] ?: DataSaverMode.AUTO.name
        val saver = runCatching { DataSaverMode.valueOf(saverRaw) }.getOrDefault(DataSaverMode.AUTO)
        val history = decodeHistory(prefs[Keys.HISTORY_JSON].orEmpty())
        val customVideos = decodeCustomVideos(prefs[Keys.CUSTOM_VIDEOS_JSON].orEmpty())
        return PersistedAppState(
            watchlistIds = prefs[Keys.WATCHLIST] ?: emptySet(),
            dataSaverMode = saver,
            autoplayEnabled = prefs[Keys.AUTOPLAY] ?: true,
            customBackendOrigin = prefs[Keys.BACKEND_ORIGIN].orEmpty(),
            history = history,
            customVideos = customVideos
        )
    }

    suspend fun saveWatchlist(ids: Set<String>) {
        context.cinePulseStore.edit { it[Keys.WATCHLIST] = ids }
    }

    suspend fun saveDataSaver(mode: DataSaverMode) {
        context.cinePulseStore.edit { it[Keys.DATA_SAVER] = mode.name }
    }

    suspend fun saveAutoplay(enabled: Boolean) {
        context.cinePulseStore.edit { it[Keys.AUTOPLAY] = enabled }
    }

    suspend fun saveBackendOrigin(origin: String) {
        context.cinePulseStore.edit { it[Keys.BACKEND_ORIGIN] = origin }
    }

    suspend fun saveHistory(entries: List<WatchHistoryEntry>) {
        val arr = JSONArray()
        entries.take(30).forEach { entry ->
            arr.put(
                JSONObject().apply {
                    put("videoId", entry.videoId)
                    put("title", entry.title)
                    put("progressFraction", entry.progressFraction.toDouble())
                    put("positionSeconds", entry.positionSeconds)
                    put("durationSeconds", entry.durationSeconds)
                    put("updatedAtMillis", entry.updatedAtMillis)
                }
            )
        }
        context.cinePulseStore.edit { it[Keys.HISTORY_JSON] = arr.toString() }
    }

    suspend fun saveCustomVideos(items: List<VideoItem>) {
        val arr = JSONArray()
        items.forEach { item ->
            val src = item.sources.firstOrNull()
            arr.put(
                JSONObject().apply {
                    put("id", item.id)
                    put("title", item.title)
                    put("description", item.description)
                    put("year", item.year)
                    put("duration", item.duration)
                    put("rating", item.rating)
                    put("category", item.category.name)
                    put("language", item.language)
                    put("sourceUrl", src?.url.orEmpty())
                    put("sourceLabel", src?.label ?: "Custom Source")
                    put("sourceType", src?.type?.name ?: StreamSourceType.MP4.name)
                }
            )
        }
        context.cinePulseStore.edit { it[Keys.CUSTOM_VIDEOS_JSON] = arr.toString() }
    }

    private fun decodeHistory(raw: String): List<WatchHistoryEntry> {
        if (raw.isBlank()) return emptyList()
        return runCatching {
            val arr = JSONArray(raw)
            buildList {
                for (i in 0 until arr.length()) {
                    val o = arr.getJSONObject(i)
                    add(
                        WatchHistoryEntry(
                            videoId = o.getString("videoId"),
                            title = o.optString("title", "Untitled"),
                            progressFraction = o.optDouble("progressFraction", 0.0).toFloat(),
                            positionSeconds = o.optInt("positionSeconds", 0),
                            durationSeconds = o.optInt("durationSeconds", 120),
                            updatedAtMillis = o.optLong("updatedAtMillis", System.currentTimeMillis())
                        )
                    )
                }
            }
        }.getOrDefault(emptyList())
    }

    private fun decodeCustomVideos(raw: String): List<VideoItem> {
        if (raw.isBlank()) return emptyList()
        return runCatching {
            val arr = JSONArray(raw)
            buildList {
                for (i in 0 until arr.length()) {
                    val o = arr.getJSONObject(i)
                    val category = runCatching {
                        VideoCategory.valueOf(o.optString("category", VideoCategory.MOVIES.name))
                    }.getOrDefault(VideoCategory.MOVIES)
                    val sourceType = runCatching {
                        StreamSourceType.valueOf(o.optString("sourceType", StreamSourceType.MP4.name))
                    }.getOrDefault(StreamSourceType.MP4)
                    val url = o.optString("sourceUrl")
                    add(
                        VideoItem(
                            id = o.getString("id"),
                            title = o.getString("title"),
                            subtitle = "Added to Library",
                            description = o.optString("description"),
                            year = o.optString("year", "2026"),
                            duration = o.optString("duration", "HD"),
                            rating = o.optString("rating", "8.5"),
                            category = category,
                            language = o.optString("language", "English"),
                            posterResId = defaultPosterFor(category),
                            sources = listOf(
                                StreamSource(
                                    id = "custom_src_$i",
                                    label = o.optString("sourceLabel", "Custom Source"),
                                    url = url.ifBlank { "preview://cinepulse-local" },
                                    type = sourceType
                                )
                            ),
                            provider = "User Feed"
                        )
                    )
                }
            }
        }.getOrDefault(emptyList())
    }

    companion object {
        fun defaultPosterFor(category: VideoCategory): Int = when (category) {
            VideoCategory.CRICKET -> R.drawable.img_cricket_hero
            VideoCategory.NEWS -> R.drawable.img_news_desk
            VideoCategory.SONGS -> R.drawable.img_cosmos_nebula
            VideoCategory.STUDY -> R.drawable.img_hero_scifi
            VideoCategory.WORLD_TV -> R.drawable.img_ocean_expedition
            VideoCategory.TV_SHOWS -> R.drawable.img_animation_workshop
            else -> R.drawable.img_nature_forest
        }
    }
}
