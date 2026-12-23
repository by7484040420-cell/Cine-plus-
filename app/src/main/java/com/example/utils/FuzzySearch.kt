package com.example.utils

import com.example.data.model.VideoItem
import java.util.Locale

object FuzzySearch {

    fun normalize(input: String): String {
        return input
            .lowercase(Locale.ROOT)
            .replace(Regex("[^a-z0-9\\s]"), " ")
            .replace(Regex("\\s+"), " ")
            .trim()
    }

    fun computeScore(query: String, item: VideoItem): Int {
        val q = normalize(query)
        if (q.isEmpty()) return 1

        val title = normalize(item.title)
        val subtitle = normalize(item.subtitle)
        val category = normalize(item.category.label)
        val subCat = normalize(item.subCategory)
        val lang = normalize(item.language)
        val year = normalize(item.year)
        val tags = item.tags.joinToString(" ") { normalize(it) }
        val desc = normalize(item.description)

        if (title == q) return 1000
        if (title.startsWith(q)) return 850
        if (title.contains(q)) return 700

        val tokens = q.split(" ").filter { it.isNotBlank() }
        var score = 0
        for (token in tokens) {
            when {
                title.contains(token) -> score += 180
                subtitle.contains(token) -> score += 120
                category.contains(token) || subCat.contains(token) -> score += 110
                tags.contains(token) -> score += 95
                lang.contains(token) || year.contains(token) -> score += 80
                desc.contains(token) -> score += 40
                isSubsequence(token, title) -> score += 35
            }
        }
        return score
    }

    private fun isSubsequence(needle: String, haystack: String): Boolean {
        if (needle.length < 3) return false
        var ni = 0
        for (ch in haystack) {
            if (ch == needle[ni]) {
                ni++
                if (ni == needle.length) return true
            }
        }
        return false
    }

    fun deduplicateByTitleYear(items: List<VideoItem>): List<VideoItem> {
        val seen = HashSet<String>()
        return items.filter { item ->
            val key = "${normalize(item.title)}::${item.year.take(4)}"
            seen.add(key)
        }
    }
}
