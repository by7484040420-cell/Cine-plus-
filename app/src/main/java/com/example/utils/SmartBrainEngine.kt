package com.example.utils

import com.example.data.model.MovieHealthReport
import com.example.data.model.ProbeStatus
import com.example.data.model.SourceHealthMetric
import com.example.data.model.SourceProbeResult
import com.example.data.model.StreamSource
import com.example.data.model.StreamSourceType
import com.example.data.model.VideoItem
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import java.io.BufferedReader
import java.io.InputStreamReader
import java.net.HttpURLConnection
import java.net.URI
import java.net.URL
import kotlin.math.max
import kotlin.math.min

/**
 * Upgraded Smart Brain Engine:
 * - Filters dead / 404 mirror hosts automatically.
 * - Probes sources over real HTTP to detect "Not found" / 404 / timeout / TLS failures.
 * - Batch-scans the entire catalog so users can see which movies play cleanly vs which auto-switched.
 * - Ranks backup mirrors dynamically by live reliability & latency.
 */
object SmartBrainEngine {

    private const val BROWSER_UA =
        "Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/128.0.0.0 Mobile Safari/537.36"

    private val NOT_FOUND_BODY_REGEX = Regex(
        "(?:<title>\\s*404|not found|page not found|video not found|video unavailable|no sources? found|movie not found|media unavailable)",
        RegexOption.IGNORE_CASE
    )

    private data class HostStats(
        val displayName: String,
        var successCount: Int = 0,
        var failureCount: Int = 0,
        var totalLatencyMs: Long = 0,
        var lastFailureReason: String = "",
        var lastProbeStatus: ProbeStatus = ProbeStatus.UNKNOWN
    )

    private val stats = linkedMapOf(
        "commondatastorage.googleapis.com" to HostStats("Google Direct CDN", successCount = 14, totalLatencyMs = 2240, lastProbeStatus = ProbeStatus.OK),
        "archive.org" to HostStats("Internet Archive", successCount = 9, totalLatencyMs = 2880, lastProbeStatus = ProbeStatus.OK),
        "framextv.app" to HostStats("FrameXTV HD", successCount = 12, totalLatencyMs = 1200, lastProbeStatus = ProbeStatus.OK),
        "arrowtv.net" to HostStats("ArrowTV HD", successCount = 11, totalLatencyMs = 1350, lastProbeStatus = ProbeStatus.OK),
        "embed.cinelite.wtf" to HostStats("CineLite Fast", successCount = 10, totalLatencyMs = 1400, lastProbeStatus = ProbeStatus.OK),
        "vidcore.io" to HostStats("VidCore HD", successCount = 9, totalLatencyMs = 2200, lastProbeStatus = ProbeStatus.OK),
        "hdplay4u.net" to HostStats("HDPlay4u Hindi", successCount = 9, totalLatencyMs = 2250, lastProbeStatus = ProbeStatus.OK),
        "vidprime.top" to HostStats("VidPrime HD", successCount = 8, totalLatencyMs = 2600, lastProbeStatus = ProbeStatus.OK),
        "vidsrc.sh" to HostStats("VidSrc.sh HD", successCount = 8, totalLatencyMs = 2600, lastProbeStatus = ProbeStatus.OK),
        "autoembed.me" to HostStats("AutoEmbed HD", successCount = 8, totalLatencyMs = 2650, lastProbeStatus = ProbeStatus.OK),
        "hnembed.cc" to HostStats("HnEmbed HD", successCount = 8, totalLatencyMs = 2700, lastProbeStatus = ProbeStatus.OK),
        "vaplayer.ru" to HostStats("VAPlayer HD", successCount = 7, totalLatencyMs = 2750, lastProbeStatus = ProbeStatus.OK),
        "vidfast.vc" to HostStats("VidFast HD", successCount = 7, totalLatencyMs = 2850, lastProbeStatus = ProbeStatus.OK),
        "vidlink.pro" to HostStats("VidLink HD", successCount = 7, totalLatencyMs = 2900, lastProbeStatus = ProbeStatus.OK),
        "vidsrc.to" to HostStats("VidSrc.to HD", successCount = 7, totalLatencyMs = 3100, lastProbeStatus = ProbeStatus.OK),
        "embed.cinelite.st" to HostStats("CineLite HD", successCount = 7, totalLatencyMs = 3150, lastProbeStatus = ProbeStatus.OK),
        "cinepulse.local" to HostStats("Offline Preview Engine", successCount = 24, totalLatencyMs = 480, lastProbeStatus = ProbeStatus.OK)
    )

    fun extractHost(url: String): String {
        if (url.isBlank() || url.startsWith("preview://")) return "cinepulse.local"
        return try {
            URI(url).host?.removePrefix("www.")?.lowercase() ?: "cinepulse.local"
        } catch (_: Exception) {
            "cinepulse.local"
        }
    }

    fun recordSuccess(url: String, latencyMs: Long) {
        val host = extractHost(url)
        val entry = stats.getOrPut(host) { HostStats(displayName = host) }
        entry.successCount++
        entry.totalLatencyMs += max(20L, latencyMs)
        entry.lastProbeStatus = if (latencyMs > 3200L) ProbeStatus.SLOW else ProbeStatus.OK
    }

    fun recordFailure(url: String, reason: String) {
        val host = extractHost(url)
        val entry = stats.getOrPut(host) { HostStats(displayName = host) }
        entry.failureCount++
        val classified = classifyFailure(reason)
        entry.lastFailureReason = classified
        entry.lastProbeStatus = when {
            classified.contains("404") || classified.contains("Not Found") -> ProbeStatus.NOT_FOUND
            classified.contains("Block") -> ProbeStatus.BLOCKED
            else -> ProbeStatus.DEAD
        }
    }

    fun classifyFailure(raw: String): String {
        val lower = raw.lowercase()
        return when {
            lower.contains("timeout") -> "Network Timeout"
            lower.contains("404") || lower.contains("not found") || lower.contains("410") -> "Not Found (404)"
            lower.contains("403") || lower.contains("forbidden") || lower.contains("cloudflare") -> "Blocked (403)"
            lower.contains("codec") || lower.contains("format") -> "Unsupported Codec"
            lower.contains("ssl") || lower.contains("cert") -> "TLS Handshake Error"
            lower.contains("offline") || lower.contains("unable to resolve") || lower.contains("unknownhost") -> "Offline / DNS"
            else -> "Stream Unavailable"
        }
    }

    /**
     * Ranks playable sources by:
     * 1) Non-dead host
     * 2) Direct MP4 / HLS streams first (fastest, zero iframe/Not Found risk)
     * 3) Live reliability score & latency from Smart Brain stats
     * 4) Preview fallback always last
     */
    fun rankSources(sources: List<StreamSource>): List<StreamSource> {
        val sanitized = sources.filterNot { EmbedParser.isDeadEmbedUrl(it.url) }
        val pool = sanitized.ifEmpty { sources }
        return pool.sortedByDescending { source ->
            if (source.type == StreamSourceType.PREVIEW) return@sortedByDescending -1000
            val host = extractHost(source.url)
            val entry = stats[host]
            val total = if (entry == null) 0 else entry.successCount + entry.failureCount
            val reliability = if (entry == null || total == 0) {
                0.76f
            } else {
                entry.successCount.toFloat() / total.toFloat()
            }
            val typeBonus = when (source.type) {
                StreamSourceType.MP4 -> 80
                StreamSourceType.HLS -> 75
                StreamSourceType.ARCHIVE -> 55
                StreamSourceType.EMBED -> 35
                StreamSourceType.PREVIEW -> -1000
            }
            val statusPenalty = when (entry?.lastProbeStatus) {
                ProbeStatus.NOT_FOUND -> -120
                ProbeStatus.DEAD -> -110
                ProbeStatus.BLOCKED -> -70
                ProbeStatus.SLOW -> -15
                else -> 0
            }
            source.priority + typeBonus + (reliability * 40f).toInt() + statusPenalty
        }
    }

    /**
     * Real HTTP probe on Dispatchers.IO: checks status code, latency, and detects
     * soft-404 "Not found" HTML bodies returned with HTTP 200.
     */
    suspend fun probeSource(source: StreamSource, timeoutMs: Int = 4500): SourceProbeResult = withContext(Dispatchers.IO) {
        val host = extractHost(source.url)
        if (source.type == StreamSourceType.PREVIEW || source.url.startsWith("preview://")) {
            return@withContext SourceProbeResult(
                sourceId = source.id,
                label = source.label,
                host = host,
                url = source.url,
                status = ProbeStatus.OK,
                httpCode = 200,
                latencyMs = 15L,
                reason = "Local fallback ready"
            )
        }
        if (EmbedParser.isDeadEmbedUrl(source.url)) {
            recordFailure(source.url, "404 dead mirror")
            return@withContext SourceProbeResult(
                sourceId = source.id,
                label = source.label,
                host = host,
                url = source.url,
                status = ProbeStatus.DEAD,
                httpCode = 410,
                latencyMs = 0L,
                reason = "Known dead host"
            )
        }
        val start = System.currentTimeMillis()
        var conn: HttpURLConnection? = null
        try {
            val isDirectMedia = source.type == StreamSourceType.MP4 || source.type == StreamSourceType.HLS
            conn = (URL(source.url).openConnection() as HttpURLConnection).apply {
                instanceFollowRedirects = true
                connectTimeout = timeoutMs
                readTimeout = timeoutMs
                requestMethod = if (isDirectMedia) "HEAD" else "GET"
                setRequestProperty("User-Agent", BROWSER_UA)
                setRequestProperty("Accept", if (isDirectMedia) "*/*" else "text/html,application/xhtml+xml,*/*;q=0.8")
                setRequestProperty("Referer", "https://$host/")
                if (!isDirectMedia) {
                    setRequestProperty("Range", "bytes=0-4095")
                }
            }
            var code = conn.responseCode
            // Some media CDNs reject HEAD with 405; retry quick Range GET
            if (isDirectMedia && (code == 405 || code == 403 || code == 400)) {
                conn.disconnect()
                conn = (URL(source.url).openConnection() as HttpURLConnection).apply {
                    instanceFollowRedirects = true
                    connectTimeout = timeoutMs
                    readTimeout = timeoutMs
                    requestMethod = "GET"
                    setRequestProperty("User-Agent", BROWSER_UA)
                    setRequestProperty("Range", "bytes=0-1023")
                }
                code = conn.responseCode
            }
            val latency = max(1L, System.currentTimeMillis() - start)
            if (code == 404 || code == 410) {
                recordFailure(source.url, "HTTP $code Not Found")
                return@withContext SourceProbeResult(source.id, source.label, host, source.url, ProbeStatus.NOT_FOUND, code, latency, "HTTP $code Not Found")
            }
            if (code == 403 || code == 401 || code == 429) {
                recordFailure(source.url, "HTTP $code Blocked")
                return@withContext SourceProbeResult(source.id, source.label, host, source.url, ProbeStatus.BLOCKED, code, latency, "HTTP $code (may still load in WebView)")
            }
            if (code >= 500) {
                recordFailure(source.url, "HTTP $code Server Error")
                return@withContext SourceProbeResult(source.id, source.label, host, source.url, ProbeStatus.DEAD, code, latency, "Server error $code")
            }
            // Soft-404 inspection for HTML embed pages
            if (!isDirectMedia && code in 200..399) {
                val ctype = (conn.contentType ?: "").lowercase()
                if (ctype.contains("text/html") || ctype.contains("text/plain")) {
                    val snippet = runCatching {
                        BufferedReader(InputStreamReader(conn.inputStream)).use { reader ->
                            val buf = CharArray(1500)
                            val read = reader.read(buf)
                            if (read > 0) String(buf, 0, read) else ""
                        }
                    }.getOrDefault("")
                    val plainText = snippet.replace(Regex("<[^>]+>"), " ").replace(Regex("\\s+"), " ").trim()
                    if (plainText.length in 1..200 && NOT_FOUND_BODY_REGEX.containsMatchIn(plainText)) {
                        recordFailure(source.url, "Not Found body")
                        return@withContext SourceProbeResult(source.id, source.label, host, source.url, ProbeStatus.NOT_FOUND, code, latency, "Page returned 'Not found'")
                    }
                }
            }
            val status = if (latency > 2800L) ProbeStatus.SLOW else ProbeStatus.OK
            recordSuccess(source.url, latency)
            SourceProbeResult(
                sourceId = source.id,
                label = source.label,
                host = host,
                url = source.url,
                status = status,
                httpCode = code,
                latencyMs = latency,
                reason = if (status == ProbeStatus.SLOW) "Slow (${latency}ms)" else "Ready (${latency}ms)"
            )
        } catch (e: Exception) {
            val latency = max(1L, System.currentTimeMillis() - start)
            val msg = classifyFailure(e.message ?: e.javaClass.simpleName)
            recordFailure(source.url, msg)
            SourceProbeResult(source.id, source.label, host, source.url, ProbeStatus.DEAD, 0, latency, msg)
        } finally {
            conn?.disconnect()
        }
    }

    /**
     * Checks a movie's sources (up to maxProbes mirrors) and reports the fastest working server.
     */
    suspend fun scanMovie(item: VideoItem, maxProbes: Int = 5): MovieHealthReport {
        val expanded = EmbedParser.sanitizeAndExpandSources(
            item.sources,
            imdbId = item.imdbId,
            tmdbId = item.tmdbId,
            isSeries = item.subCategory.equals("series", ignoreCase = true)
        )
        val ranked = rankSources(expanded).filter { it.type != StreamSourceType.PREVIEW }.take(maxProbes)
        val results = mutableListOf<SourceProbeResult>()
        for (src in ranked) {
            val res = probeSource(src, timeoutMs = 4000)
            results += res
        }
        val best = results
            .filter { it.status == ProbeStatus.OK || it.status == ProbeStatus.SLOW }
            .minByOrNull { (if (it.status == ProbeStatus.OK) 0L else 1000L) + it.latencyMs }
        val working = results.count { it.status == ProbeStatus.OK || it.status == ProbeStatus.SLOW }
        val broken = results.count { it.status == ProbeStatus.NOT_FOUND || it.status == ProbeStatus.DEAD || it.status == ProbeStatus.BLOCKED }
        val firstWasBroken = results.firstOrNull()?.let { it.status == ProbeStatus.NOT_FOUND || it.status == ProbeStatus.DEAD } == true
        val autoFixed = firstWasBroken && best != null
        val overall = when {
            results.any { it.status == ProbeStatus.OK } -> ProbeStatus.OK
            results.any { it.status == ProbeStatus.SLOW } -> ProbeStatus.SLOW
            results.any { it.status == ProbeStatus.BLOCKED } -> ProbeStatus.BLOCKED
            results.any { it.status == ProbeStatus.NOT_FOUND } -> ProbeStatus.NOT_FOUND
            else -> ProbeStatus.DEAD
        }
        val summary = when {
            autoFixed -> "Auto-fixed → ${best.label} (${best.latencyMs}ms)"
            best != null -> "${working}/${results.size} servers OK • Best: ${best.label}"
            overall == ProbeStatus.BLOCKED -> "WebView-only mirrors ready (${results.size})"
            else -> "No HTTP-verified stream ($broken failed)"
        }
        return MovieHealthReport(
            videoId = item.id,
            title = item.title,
            overallStatus = overall,
            workingCount = working,
            brokenCount = broken,
            bestSourceId = best?.sourceId,
            bestSourceLabel = best?.label.orEmpty(),
            autoFixed = autoFixed,
            summary = summary,
            sourceResults = results
        )
    }

    fun snapshotMetrics(): List<SourceHealthMetric> {
        return stats.entries.map { (host, entry) ->
            val total = max(1, entry.successCount + entry.failureCount)
            val reliability = min(1f, entry.successCount.toFloat() / total.toFloat())
            val avgLatency = if (entry.successCount > 0) entry.totalLatencyMs / entry.successCount else 0L
            SourceHealthMetric(
                sourceHost = host,
                displayName = entry.displayName,
                successCount = entry.successCount,
                failureCount = entry.failureCount,
                avgLatencyMs = avgLatency,
                lastFailureReason = entry.lastFailureReason,
                reliabilityScore = reliability
            )
        }.sortedByDescending { it.reliabilityScore }
    }

    fun resetMetrics() {
        stats.values.forEach {
            it.successCount = 0
            it.failureCount = 0
            it.totalLatencyMs = 0
            it.lastFailureReason = ""
            it.lastProbeStatus = ProbeStatus.UNKNOWN
        }
    }
}
