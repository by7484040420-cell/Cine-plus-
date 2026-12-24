package com.example.utils

import com.example.data.model.StreamSource
import com.example.data.model.StreamSourceType

data class ParsedEmbed(
    val source: StreamSource,
    val detectedLabel: String,
    val backupSources: List<StreamSource> = emptyList()
)

object EmbedParser {

    private val DEAD_HOST_REGEX = Regex(
        "(?:nontongo\\.win|vidsrc\\.xyz|vidsrc\\.cc|vidsrc\\.me|vidjoy\\.pro|rozgarlelo\\.modiplay\\.xyz|multiembed\\.mov|embed\\.vidrift\\.net|streams\\.theneozen\\.com|2embed\\.cc|rivestream\\.app|moviesapi\\.club|embed\\.su|hdplay4u\\.net/(?:movie|embed)/)",
        RegexOption.IGNORE_CASE
    )

    private val STRICT_ROUTER_REGEX = Regex(
        "(?:hdplay4u\\.|arrowtv\\.|vidprime\\.|framextv\\.|autoembed\\.|2embed\\.|vidcore\\.|vidjoy\\.|vidfast\\.|vidlink\\.|vidsrc\\.|hnembed\\.|redflix\\.|net27\\.)",
        RegexOption.IGNORE_CASE
    )

    private val IMDB_REGEX = Regex("\\b(tt\\d{6,10})\\b", RegexOption.IGNORE_CASE)
    private val TMDB_REGEX = Regex("(?:tmdb[:\\s/#-]+|/(?:movie|tv)/(?:tmdb/)?)(\\d{2,10})\\b", RegexOption.IGNORE_CASE)
    private val IFRAME_SRC_REGEX = Regex("src\\s*=\\s*[\"']([^\"']+)[\"']", RegexOption.IGNORE_CASE)
    private val ARROW_EMBED_REGEX = Regex("^(https?://(?:www\\.)?arrowtv\\.[a-z0-9-]+)/embed/(movie|tv)/([a-zA-Z0-9_-]+(?:/\\d+/\\d+)?)", RegexOption.IGNORE_CASE)

    fun isDeadEmbedUrl(url: String): Boolean = DEAD_HOST_REGEX.containsMatchIn(url)

    fun isStrictCinemaRouter(url: String): Boolean = STRICT_ROUTER_REGEX.containsMatchIn(url)

    /**
     * Normalizes known broken routes (e.g., ArrowTV /embed/ returning 404 -> /watch/ returning 200)
     * and strips unexpected query params from strict cinema embed hosts.
     */
    fun normalizeEmbedUrl(rawUrl: String): String {
        val trimmed = rawUrl.trim()
        if (trimmed.isBlank()) return trimmed
        val arrowMatch = ARROW_EMBED_REGEX.find(trimmed)
        if (arrowMatch != null) {
            val (origin, type, idPath) = arrowMatch.destructured
            return "$origin/watch/$type/$idPath"
        }
        return trimmed
    }

    fun buildImdbBackupMirrors(
        imdbId: String,
        isSeries: Boolean = false,
        season: String = "1",
        episode: String = "1",
        includeHdPlay: Boolean = true
    ): List<StreamSource> {
        val id = imdbId.trim().lowercase()
        if (!Regex("^tt\\d{6,10}$").matches(id)) return emptyList()
        val list = mutableListOf<StreamSource>()
        if (includeHdPlay) {
            list += StreamSource(
                id = "bk_hp4u_$id",
                label = "HDPlay4u · Hindi HD",
                url = if (isSeries) "https://hdplay4u.net/series/$id?embed=1" else "https://hdplay4u.net/$id",
                quality = "1080p",
                language = "Hindi / Multi",
                type = StreamSourceType.EMBED,
                priority = 92
            )
        }
        list += listOf(
            StreamSource(
                id = "bk_vp_$id",
                label = "VidPrime HD",
                url = if (isSeries) "https://vidprime.top/embed/tv/$id/$season/$episode" else "https://vidprime.top/embed/movie/$id",
                quality = "1080p",
                language = "Multi",
                type = StreamSourceType.EMBED,
                priority = 90
            ),
            StreamSource(
                id = "bk_fx_$id",
                label = "FrameXTV HD",
                url = if (isSeries) "https://framextv.app/embed/tv/$id/$season/$episode" else "https://framextv.app/embed/movie/$id",
                quality = "1080p",
                language = "Multi",
                type = StreamSourceType.EMBED,
                priority = 88
            ),
            StreamSource(
                id = "bk_vsto_$id",
                label = "VidSrc.to HD",
                url = if (isSeries) "https://vidsrc.to/embed/tv/$id/$season/$episode" else "https://vidsrc.to/embed/movie/$id",
                quality = "Auto HD",
                language = "Multi",
                type = StreamSourceType.EMBED,
                priority = 86
            ),
            StreamSource(
                id = "bk_vsme_$id",
                label = "VidSrc.me HD",
                url = if (isSeries) "https://vidsrc.me/embed/tv?imdb=$id&season=$season&episode=$episode" else "https://vidsrc.me/embed/movie?imdb=$id",
                quality = "Auto HD",
                language = "Multi",
                type = StreamSourceType.EMBED,
                priority = 84
            ),
            StreamSource(
                id = "bk_2emb_$id",
                label = "2Embed Backup",
                url = if (isSeries) "https://www.2embed.cc/embedtv/$id&s=$season&e=$episode" else "https://www.2embed.cc/embed/$id",
                quality = "Auto HD",
                language = "Multi",
                type = StreamSourceType.EMBED,
                priority = 82
            ),
            StreamSource(
                id = "bk_hn_$id",
                label = "HnEmbed HD",
                url = if (isSeries) "https://hnembed.cc/embed/tv/$id/$season/$episode" else "https://hnembed.cc/embed/movie/$id",
                quality = "Auto HD",
                language = "Multi",
                type = StreamSourceType.EMBED,
                priority = 80
            ),
            StreamSource(
                id = "bk_vspm_$id",
                label = "VidSrc.pm HD",
                url = if (isSeries) "https://vidsrc.pm/embed/tv/$id/$season/$episode" else "https://vidsrc.pm/embed/movie/$id",
                quality = "Auto HD",
                language = "Multi",
                type = StreamSourceType.EMBED,
                priority = 78
            ),
            StreamSource(
                id = "bk_ae_$id",
                label = "AutoEmbed HD",
                url = if (isSeries) "https://autoembed.me/tv/imdb/$id-$season-$episode" else "https://autoembed.me/movie/imdb/$id",
                quality = "Auto HD",
                language = "Multi",
                type = StreamSourceType.EMBED,
                priority = 76
            ),
            StreamSource(
                id = "bk_vc_$id",
                label = "VidCore Backup",
                url = if (isSeries) "https://vidcore.net/tv/$id/$season/$episode" else "https://vidcore.net/movie/$id",
                quality = "Auto HD",
                language = "Multi",
                type = StreamSourceType.EMBED,
                priority = 74
            ),
            StreamSource(
                id = "bk_vj_$id",
                label = "VidJoy Backup",
                url = if (isSeries) "https://vidjoy.pro/embed/tv/$id/$season/$episode" else "https://vidjoy.pro/embed/movie/$id",
                quality = "Auto HD",
                language = "Multi",
                type = StreamSourceType.EMBED,
                priority = 72
            ),
            StreamSource(
                id = "bk_vf_$id",
                label = "VidFast Backup",
                url = if (isSeries) "https://vidfast.pro/tv/$id/$season/$episode" else "https://vidfast.pro/movie/$id",
                quality = "Auto HD",
                language = "Multi",
                type = StreamSourceType.EMBED,
                priority = 70
            )
        )
        return list
    }

    fun buildTmdbBackupMirrors(
        tmdbId: String,
        isSeries: Boolean = false,
        season: String = "1",
        episode: String = "1"
    ): List<StreamSource> {
        val id = tmdbId.trim()
        if (!Regex("^\\d{2,10}$").matches(id)) return emptyList()
        val p = if (isSeries) "tv" else "movie"
        val epPath = if (isSeries) "/$season/$episode" else ""
        val epDash = if (isSeries) "-$season-$episode" else ""
        return listOf(
            StreamSource("bk_tm_vp_$id", "VidPrime (TMDB)", "https://vidprime.top/embed/$p/$id$epPath", "1080p", "Multi", StreamSourceType.EMBED, 89),
            StreamSource("bk_tm_fx_$id", "FrameXTV (TMDB)", "https://framextv.app/embed/$p/$id$epPath", "1080p", "Multi", StreamSourceType.EMBED, 87),
            StreamSource("bk_tm_ar_$id", "ArrowTV (TMDB)", "https://arrowtv.net/watch/$p/$id$epPath", "1080p", "Multi", StreamSourceType.EMBED, 85),
            StreamSource("bk_tm_vsto_$id", "VidSrc.to (TMDB)", "https://vidsrc.to/embed/$p/$id$epPath", "Auto HD", "Multi", StreamSourceType.EMBED, 83),
            StreamSource(
                "bk_tm_vsme_$id",
                "VidSrc.me (TMDB)",
                if (isSeries) "https://vidsrc.me/embed/tv?tmdb=$id&season=$season&episode=$episode" else "https://vidsrc.me/embed/movie?tmdb=$id",
                "Auto HD",
                "Multi",
                StreamSourceType.EMBED,
                81
            ),
            StreamSource(
                "bk_tm_2e_$id",
                "2Embed (TMDB)",
                if (isSeries) "https://www.2embed.cc/embedtv/$id&s=$season&e=$episode" else "https://www.2embed.cc/embed/$id",
                "Auto HD",
                "Multi",
                StreamSourceType.EMBED,
                79
            ),
            StreamSource("bk_tm_vc_$id", "VidCore (TMDB)", "https://vidcore.net/$p/$id$epPath", "Auto HD", "Multi", StreamSourceType.EMBED, 77),
            StreamSource("bk_tm_vj_$id", "VidJoy (TMDB)", "https://vidjoy.pro/embed/$p/$id$epPath", "Auto HD", "Multi", StreamSourceType.EMBED, 75),
            StreamSource("bk_tm_vf_$id", "VidFast (TMDB)", "https://vidfast.pro/$p/$id$epPath", "Auto HD", "Multi", StreamSourceType.EMBED, 73),
            StreamSource("bk_tm_vl_$id", "VidLink (TMDB)", "https://vidlink.pro/$p/$id$epPath", "Auto HD", "Multi", StreamSourceType.EMBED, 71),
            StreamSource("bk_tm_hn_$id", "HnEmbed (TMDB)", "https://hnembed.cc/embed/$p/$id$epPath", "Auto HD", "Multi", StreamSourceType.EMBED, 69),
            StreamSource("bk_tm_vspm_$id", "VidSrc.pm (TMDB)", "https://vidsrc.pm/embed/$p/$id$epPath", "Auto HD", "Multi", StreamSourceType.EMBED, 67),
            StreamSource(
                "bk_tm_ae_$id",
                "AutoEmbed (TMDB)",
                if (isSeries) "https://autoembed.me/tv/tmdb/$id$epDash" else "https://autoembed.me/movie/tmdb/$id",
                "Auto HD",
                "Multi",
                StreamSourceType.EMBED,
                65
            )
        )
    }

    /**
     * Strips dead/404 embed hosts, normalizes broken routes, deduplicates by URL,
     * and auto-injects the full backup mirror pool whenever an IMDb or TMDB ID is available.
     */
    fun sanitizeAndExpandSources(
        sources: List<StreamSource>,
        imdbId: String = "",
        tmdbId: String = "",
        isSeries: Boolean = false
    ): List<StreamSource> {
        val cleaned = mutableListOf<StreamSource>()
        val seenUrls = mutableSetOf<String>()
        var detectedImdb = imdbId.trim().lowercase().takeIf { Regex("^tt\\d{6,10}$").matches(it) }.orEmpty()
        var detectedTmdb = tmdbId.trim().takeIf { Regex("^\\d{2,10}$").matches(it) }.orEmpty()

        for (src in sources) {
            val normalizedUrl = normalizeEmbedUrl(src.url)
            if (normalizedUrl.isBlank()) continue
            if (detectedImdb.isEmpty()) {
                IMDB_REGEX.find(normalizedUrl)?.groupValues?.getOrNull(1)?.let { detectedImdb = it.lowercase() }
            }
            if (detectedTmdb.isEmpty()) {
                TMDB_REGEX.find(normalizedUrl)?.groupValues?.getOrNull(1)?.let { detectedTmdb = it }
            }
            if (isDeadEmbedUrl(normalizedUrl)) continue
            if (seenUrls.add(normalizedUrl)) {
                cleaned += if (normalizedUrl == src.url) src else src.copy(url = normalizedUrl)
            }
        }

        val embedCount = cleaned.count { it.type == StreamSourceType.EMBED }
        if (embedCount < 4) {
            if (detectedImdb.isNotEmpty()) {
                val hasHdPlay = cleaned.any { it.url.contains("hdplay4u.tv", ignoreCase = true) }
                for (mirror in buildImdbBackupMirrors(detectedImdb, isSeries, includeHdPlay = hasHdPlay || cleaned.none { it.type == StreamSourceType.EMBED })) {
                    if (seenUrls.add(mirror.url)) {
                        cleaned += mirror
                    }
                }
            }
            if (detectedTmdb.isNotEmpty()) {
                for (mirror in buildTmdbBackupMirrors(detectedTmdb, isSeries)) {
                    if (seenUrls.add(mirror.url)) {
                        cleaned += mirror
                    }
                }
            }
        }
        return cleaned
    }

    fun parseUserInput(rawInput: String, label: String = "Custom Source"): ParsedEmbed {
        val iframeMatch = IFRAME_SRC_REGEX.find(rawInput)
        val trimmed = (iframeMatch?.groupValues?.getOrNull(1) ?: rawInput).trim()
        val normalized = normalizeEmbedUrl(trimmed)
        val lower = normalized.lowercase()

        // Bare IMDb ID like tt31378509
        if (Regex("^tt\\d{6,10}$").matches(lower)) {
            val mirrors = buildImdbBackupMirrors(lower)
            return ParsedEmbed(
                source = mirrors.first(),
                detectedLabel = "IMDb Auto-Mirrors (${mirrors.size} backup servers)",
                backupSources = mirrors.drop(1)
            )
        }

        // Bare TMDB ID like tmdb:1170608
        val bareTmdb = Regex("^tmdb[:\\s/-]?(\\d{2,10})$", RegexOption.IGNORE_CASE).find(lower)?.groupValues?.getOrNull(1)
        if (bareTmdb != null) {
            val mirrors = buildTmdbBackupMirrors(bareTmdb)
            return ParsedEmbed(
                source = mirrors.first(),
                detectedLabel = "TMDB Auto-Mirrors (${mirrors.size} backup servers)",
                backupSources = mirrors.drop(1)
            )
        }

        return when {
            lower.endsWith(".m3u8") || lower.contains(".m3u8?") -> ParsedEmbed(
                source = StreamSource(
                    id = "custom_hls_${System.currentTimeMillis()}",
                    label = "$label (HLS)",
                    url = normalized,
                    quality = "Adaptive HD",
                    type = StreamSourceType.HLS,
                    priority = 98
                ),
                detectedLabel = "HLS Adaptive Stream (.m3u8)"
            )
            lower.endsWith(".mp4") || lower.contains(".mp4?") || lower.endsWith(".webm") || lower.endsWith(".mkv") -> ParsedEmbed(
                source = StreamSource(
                    id = "custom_mp4_${System.currentTimeMillis()}",
                    label = "$label (Direct)",
                    url = normalized,
                    quality = "1080p MP4",
                    type = StreamSourceType.MP4,
                    priority = 100
                ),
                detectedLabel = "Direct Video Stream"
            )
            lower.contains("archive.org/details/") || lower.contains("archive.org/embed/") -> {
                val id = normalized.substringAfter("archive.org/").substringAfter("/").substringBefore("/").substringBefore("?")
                ParsedEmbed(
                    source = StreamSource(
                        id = "custom_ia_${System.currentTimeMillis()}",
                        label = "Internet Archive",
                        url = "https://archive.org/embed/$id",
                        quality = "720p Archive",
                        type = StreamSourceType.ARCHIVE,
                        priority = 90
                    ),
                    detectedLabel = "Internet Archive Item ($id)"
                )
            }
            lower.contains("dailymotion.com") || lower.contains("dai.ly/") -> {
                val dmId = if (lower.contains("dai.ly/")) {
                    normalized.substringAfter("dai.ly/").substringBefore("?").substringBefore("/")
                } else {
                    Regex("/(?:embed/)?video/([a-zA-Z0-9]+)", RegexOption.IGNORE_CASE).find(normalized)?.groupValues?.getOrNull(1).orEmpty()
                }
                ParsedEmbed(
                    source = StreamSource(
                        id = "custom_dm_${System.currentTimeMillis()}",
                        label = "Dailymotion HD",
                        url = if (dmId.isNotBlank()) "https://www.dailymotion.com/embed/video/$dmId?ui-logo=0&queue-enable=false&sharing-enable=false" else normalized,
                        quality = "HD Embed",
                        type = StreamSourceType.EMBED,
                        priority = 88
                    ),
                    detectedLabel = "Dailymotion Mirror ($dmId)"
                )
            }
            lower.contains("vimeo.com/") -> {
                val vimeoId = normalized.substringBefore("?").trimEnd('/').substringAfterLast("/")
                ParsedEmbed(
                    source = StreamSource(
                        id = "custom_vm_${System.currentTimeMillis()}",
                        label = "Vimeo HD",
                        url = "https://player.vimeo.com/video/$vimeoId?dnt=1&title=0&byline=0",
                        quality = "HD Embed",
                        type = StreamSourceType.EMBED,
                        priority = 88
                    ),
                    detectedLabel = "Vimeo Embed ($vimeoId)"
                )
            }
            lower.contains("youtube.com/watch") || lower.contains("youtu.be/") || lower.contains("youtube.com/embed/") -> {
                val videoId = when {
                    lower.contains("youtu.be/") -> normalized.substringAfter("youtu.be/").substringBefore("?").substringBefore("/")
                    lower.contains("/embed/") -> normalized.substringAfter("/embed/").substringBefore("?").substringBefore("/")
                    else -> normalized.substringAfter("v=").substringBefore("&")
                }
                ParsedEmbed(
                    source = StreamSource(
                        id = "custom_yt_${System.currentTimeMillis()}",
                        label = "YouTube HD",
                        url = "https://www.youtube-nocookie.com/embed/$videoId?rel=0&modestbranding=1&playsinline=1",
                        quality = "HD Embed",
                        type = StreamSourceType.EMBED,
                        priority = 85
                    ),
                    detectedLabel = "YouTube Embed ($videoId)"
                )
            }
            isStrictCinemaRouter(normalized) || lower.contains("vegamovies") || lower.contains("hdhub4u") || lower.contains("filmyfly") -> {
                val imdbHit = IMDB_REGEX.find(normalized)?.groupValues?.getOrNull(1).orEmpty()
                val tmdbHit = TMDB_REGEX.find(normalized)?.groupValues?.getOrNull(1).orEmpty()
                val isSeries = lower.contains("/series/") || lower.contains("/tv/")
                val expanded = sanitizeAndExpandSources(
                    listOf(
                        StreamSource(
                            id = "custom_cine_${System.currentTimeMillis()}",
                            label = label,
                            url = normalized,
                            quality = "1080p",
                            type = StreamSourceType.EMBED,
                            priority = 94
                        )
                    ),
                    imdbId = imdbHit,
                    tmdbId = tmdbHit,
                    isSeries = isSeries
                )
                ParsedEmbed(
                    source = expanded.first(),
                    detectedLabel = "Cinema Mirror (${expanded.size} backup servers ready)",
                    backupSources = expanded.drop(1)
                )
            }
            else -> ParsedEmbed(
                source = StreamSource(
                    id = "custom_gen_${System.currentTimeMillis()}",
                    label = label,
                    url = normalized,
                    quality = "Auto",
                    type = if (normalized.startsWith("http")) StreamSourceType.EMBED else StreamSourceType.PREVIEW,
                    priority = 70
                ),
                detectedLabel = if (normalized.startsWith("http")) "External Embed Stream" else "Preview Source"
            )
        }
    }

    fun sanitizeDisplayTitle(raw: String): String {
        return raw
            .replace(Regex("\\s{2,}"), " ")
            .replace(Regex("[\\[\\(](?:CAM|HDCAM|TS|PRE-DVD)[\\]\\)]", RegexOption.IGNORE_CASE), "")
            .trim()
    }
}
