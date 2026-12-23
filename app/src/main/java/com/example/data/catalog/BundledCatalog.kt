package com.example.data.catalog

import com.example.R
import com.example.data.model.CinemaShelf
import com.example.data.model.DirectoryPortal
import com.example.data.model.StreamSource
import com.example.data.model.StreamSourceType
import com.example.data.model.VideoCategory
import com.example.data.model.VideoItem

object BundledCatalog {

    private fun sampleMp4Sources(
        primaryUrl: String,
        primaryLabel: String = "HD Direct Stream",
        backupUrl: String = "https://commondatastorage.googleapis.com/gtv-videos-bucket/sample/ElephantsDream.mp4",
        language: String = "English"
    ): List<StreamSource> = listOf(
        StreamSource(
            id = "src_primary_${primaryUrl.hashCode()}",
            label = primaryLabel,
            url = primaryUrl,
            quality = "1080p HD",
            language = language,
            type = StreamSourceType.MP4,
            priority = 100
        ),
        StreamSource(
            id = "src_backup_${backupUrl.hashCode()}",
            label = "Mirror Server (720p)",
            url = backupUrl,
            quality = "720p HD",
            language = language,
            type = StreamSourceType.MP4,
            priority = 85
        ),
        StreamSource(
            id = "src_preview_local",
            label = "Studio Preview Mode",
            url = "preview://cinepulse-local",
            quality = "Instant",
            language = language,
            type = StreamSourceType.PREVIEW,
            priority = 50
        )
    )

    val items: List<VideoItem> = listOf(
        VideoItem(
            id = "feat_horizon_echo",
            title = "Horizon Echo: 2049",
            subtitle = "CinePulse Original Sci-Fi Feature",
            description = "A deep-space cartographer intercepts a repeating signal from an abandoned orbital station above a neon-lit ocean world.",
            year = "2026",
            duration = "2h 14m",
            rating = "8.9",
            category = VideoCategory.MOVIES,
            subCategory = "Sci-Fi",
            language = "Hindi / English",
            quality = "4K HDR",
            isTrending = true,
            isFeatured = true,
            tags = listOf("Sci-Fi", "Hindi Dub", "Original", "Dolby", "Trending"),
            posterResId = R.drawable.img_hero_scifi,
            sources = sampleMp4Sources(
                "https://commondatastorage.googleapis.com/gtv-videos-bucket/sample/TearsOfSteel.mp4",
                "Studio Master MP4",
                language = "Hindi / English"
            ),
            provider = "CinePulse Originals"
        ),
        VideoItem(
            id = "n27-1170608",
            title = "Dune: Part Three",
            subtitle = "Multi-Mirror Cinema • Hindi Dub & Multi-Audio",
            description = "Dune: Part Three — Auto-synced from Net27 Watch (TMDB #1170608) with 15+ verified backup servers and automatic Not-Found failover.",
            year = "2026",
            duration = "Full Movie",
            rating = "9.0",
            category = VideoCategory.MOVIES,
            subCategory = "Sci-Fi",
            language = "Hindi Dub / Multi",
            quality = "1080p HD",
            isTrending = true,
            tags = listOf("Sci-Fi", "Hindi Dub", "Net27", "Multi-Mirror", "Trending"),
            posterResId = R.drawable.img_hero_scifi,
            imdbId = "tt31378509",
            tmdbId = "1170608",
            sources = listOf(
                StreamSource(
                    id = "srv_dune3_vp",
                    label = "VidPrime · Mirror 1",
                    url = "https://vidprime.top/embed/movie/1170608",
                    quality = "1080p",
                    language = "Hindi / Multi",
                    type = StreamSourceType.EMBED,
                    priority = 96
                ),
                StreamSource(
                    id = "srv_dune3_fx",
                    label = "FrameXTV · Mirror 2",
                    url = "https://framextv.app/embed/movie/1170608",
                    quality = "1080p",
                    language = "Hindi / Multi",
                    type = StreamSourceType.EMBED,
                    priority = 94
                ),
                StreamSource(
                    id = "srv_dune3_ar",
                    label = "ArrowTV · Mirror 3",
                    url = "https://arrowtv.net/watch/movie/1170608",
                    quality = "1080p",
                    language = "Multi",
                    type = StreamSourceType.EMBED,
                    priority = 92
                ),
                StreamSource(
                    id = "srv_dune3_vsto",
                    label = "VidSrc.to · Mirror 4",
                    url = "https://vidsrc.to/embed/movie/1170608",
                    quality = "1080p",
                    language = "Multi",
                    type = StreamSourceType.EMBED,
                    priority = 90
                ),
                StreamSource(
                    id = "srv_dune3_vsme",
                    label = "VidSrc.me · Mirror 5",
                    url = "https://vidsrc.me/embed/movie?imdb=tt31378509",
                    quality = "Auto HD",
                    language = "Multi",
                    type = StreamSourceType.EMBED,
                    priority = 88
                ),
                StreamSource(
                    id = "srv_dune3_2emb",
                    label = "2Embed · Mirror 6",
                    url = "https://www.2embed.cc/embed/tt31378509",
                    quality = "Auto HD",
                    language = "Multi",
                    type = StreamSourceType.EMBED,
                    priority = 86
                ),
                StreamSource(
                    id = "srv_dune3_vc",
                    label = "VidCore · Mirror 7",
                    url = "https://vidcore.net/movie/1170608",
                    quality = "1080p",
                    language = "Multi",
                    type = StreamSourceType.EMBED,
                    priority = 84
                ),
                StreamSource(
                    id = "srv_dune3_vj",
                    label = "VidJoy · Mirror 8",
                    url = "https://vidjoy.pro/embed/movie/1170608",
                    quality = "1080p",
                    language = "Multi",
                    type = StreamSourceType.EMBED,
                    priority = 82
                ),
                StreamSource(
                    id = "srv_dune3_ae",
                    label = "AutoEmbed · Mirror 9",
                    url = "https://autoembed.me/movie/tmdb/1170608",
                    quality = "Auto HD",
                    language = "Multi",
                    type = StreamSourceType.EMBED,
                    priority = 80
                ),
                StreamSource(
                    id = "srv_dune3_hn",
                    label = "HnEmbed · Mirror 10",
                    url = "https://hnembed.cc/embed/movie/tt31378509",
                    quality = "Auto HD",
                    language = "Multi",
                    type = StreamSourceType.EMBED,
                    priority = 78
                ),
                StreamSource(
                    id = "srv_dune3_hp4u",
                    label = "HDPlay4u · Hindi Backup",
                    url = "https://hdplay4u.tv/tt31378509",
                    quality = "1080p",
                    language = "Hindi",
                    type = StreamSourceType.EMBED,
                    priority = 70
                ),
                StreamSource(
                    id = "src_dune3_preview",
                    label = "Studio Preview Mode",
                    url = "preview://cinepulse-local",
                    quality = "Instant",
                    language = "Multi",
                    type = StreamSourceType.PREVIEW,
                    priority = 40
                )
            ),
            provider = "Net27 · Multi-Mirror"
        ),
        VideoItem(
            id = "cricket_ind_aus_live",
            title = "India vs Australia — 3rd T20I",
            subtitle = "Live Stadium Broadcast • Mumbai",
            description = "Ball-by-ball coverage under the floodlights with multi-angle replays, live commentary, and Watch Party room sync.",
            year = "2026",
            duration = "LIVE",
            rating = "9.4",
            category = VideoCategory.CRICKET,
            subCategory = "cricket_live",
            language = "Hindi / English",
            quality = "1080p 60fps",
            isLive = true,
            isTrending = true,
            tags = listOf("India", "T20I", "Live", "Sports", "Hindi"),
            posterResId = R.drawable.img_cricket_hero,
            sources = sampleMp4Sources(
                "https://commondatastorage.googleapis.com/gtv-videos-bucket/sample/ForBiggerBlazes.mp4",
                "Live Feed A (Hindi)",
                "https://commondatastorage.googleapis.com/gtv-videos-bucket/sample/ForBiggerEscapes.mp4",
                language = "Hindi"
            ),
            provider = "CinePulse Sports",
            liveScoreBadge = "IND 178/4 (17.2)"
        ),
        VideoItem(
            id = "news_prime_desk",
            title = "Prime News Desk — Live Bulletin",
            subtitle = "24x7 National & World Headlines",
            description = "Breaking business, tech, weather, and global stories updated continuously from the CinePulse newsroom desk.",
            year = "2026",
            duration = "LIVE",
            rating = "8.7",
            category = VideoCategory.NEWS,
            subCategory = "news_hindi",
            language = "Hindi / English",
            quality = "1080p HD",
            isLive = true,
            isTrending = true,
            tags = listOf("News", "Live", "Hindi", "World", "Business"),
            posterResId = R.drawable.img_news_desk,
            sources = sampleMp4Sources(
                "https://commondatastorage.googleapis.com/gtv-videos-bucket/sample/ForBiggerFun.mp4",
                "Newsroom Live HD",
                language = "Hindi"
            ),
            provider = "CinePulse News",
            liveScoreBadge = "ON AIR"
        ),
        VideoItem(
            id = "movie_cosmos_drift",
            title = "Nebula Drift",
            subtitle = "Deep Space Documentary",
            description = "Journey across glowing molecular clouds, neutron stars, and newly formed exoplanet systems in stunning cinema format.",
            year = "2026",
            duration = "1h 32m",
            rating = "9.1",
            category = VideoCategory.MOVIES,
            subCategory = "Cosmos",
            language = "English / Hindi",
            quality = "4K UHD",
            isTrending = true,
            tags = listOf("Space", "Documentary", "4K", "Hindi Dub"),
            posterResId = R.drawable.img_cosmos_nebula,
            sources = sampleMp4Sources(
                "https://commondatastorage.googleapis.com/gtv-videos-bucket/sample/Sintel.mp4",
                "Open Cinema Master",
                language = "English"
            ),
            provider = "Cosmic Lens"
        ),
        VideoItem(
            id = "movie_emerald_canopy",
            title = "Wild Canopy",
            subtitle = "Rainforest Expedition Series",
            description = "Hidden camera rigs capture rare nocturnal wildlife and monsoon canopy transformations across untouched old-growth forests.",
            year = "2025",
            duration = "54m",
            rating = "8.8",
            category = VideoCategory.FREE_MOVIES,
            subCategory = "Nature",
            language = "Hindi / English",
            quality = "1080p HD",
            isTrending = true,
            tags = listOf("Nature", "Free", "Documentary", "HD"),
            posterResId = R.drawable.img_nature_forest,
            sources = sampleMp4Sources(
                "https://commondatastorage.googleapis.com/gtv-videos-bucket/sample/BigBuckBunny.mp4",
                "Open Source HD",
                language = "English"
            ),
            provider = "Earth Archive"
        ),
        VideoItem(
            id = "movie_deep_trench",
            title = "Abyssal Blue",
            subtitle = "Ocean Frontier Expedition",
            description = "Marine scientists pilot autonomous submersibles into volcanic hydrothermal vents three kilometers below the Pacific surface.",
            year = "2026",
            duration = "1h 18m",
            rating = "8.6",
            category = VideoCategory.ARCHIVE,
            subCategory = "Ocean",
            language = "English",
            quality = "1080p HD",
            tags = listOf("Archive", "Ocean", "Science", "Free"),
            posterResId = R.drawable.img_ocean_expedition,
            sources = sampleMp4Sources(
                "https://commondatastorage.googleapis.com/gtv-videos-bucket/sample/SubaruOutbackOnStreetAndDirt.mp4",
                "Archive Direct MP4"
            ),
            provider = "Public Archive"
        ),
        VideoItem(
            id = "movie_studio_craft",
            title = "Frames in Motion",
            subtitle = "Animation Workshop Feature",
            description = "Behind the scenes with independent animators building stop-motion miniatures, expressive rigs, and painted lighting passes.",
            year = "2025",
            duration = "46m",
            rating = "9.0",
            category = VideoCategory.FREE_MOVIES,
            subCategory = "Animation",
            language = "Hindi / English",
            quality = "1080p HD",
            isTrending = true,
            tags = listOf("Animation", "Workshop", "Indie", "Free"),
            posterResId = R.drawable.img_animation_workshop,
            sources = sampleMp4Sources(
                "https://commondatastorage.googleapis.com/gtv-videos-bucket/sample/ElephantsDream.mp4",
                "Blender Open Movie"
            ),
            provider = "Open Animation Lab"
        ),
        VideoItem(
            id = "cricket_highlights_final",
            title = "Super Over Classics",
            subtitle = "Top 10 Thrilling Finishes",
            description = "Relive final-over sixes, yorker masterclasses, and unforgettable stadium roars from recent bilateral thrillers.",
            year = "2026",
            duration = "28m",
            rating = "9.2",
            category = VideoCategory.CRICKET,
            subCategory = "cricket_highlights",
            language = "Hindi / English",
            quality = "1080p HD",
            tags = listOf("Cricket", "Highlights", "Sixes", "India"),
            posterResId = R.drawable.img_cricket_hero,
            sources = sampleMp4Sources(
                "https://commondatastorage.googleapis.com/gtv-videos-bucket/sample/ForBiggerJoyrides.mp4",
                "Highlights Stream"
            ),
            provider = "CinePulse Sports"
        ),
        VideoItem(
            id = "tv_midnight_comedy",
            title = "Late Night Laugh Club",
            subtitle = "Season 4 • Episode 12",
            description = "Celebrity guests, rapid-fire improv games, and live studio musical jams every weekend night.",
            year = "2026",
            duration = "58m",
            rating = "8.5",
            category = VideoCategory.TV_SHOWS,
            subCategory = "comedy",
            language = "Hindi",
            quality = "1080p HD",
            isTrending = true,
            tags = listOf("TV Show", "Comedy", "Weekend", "Hindi"),
            posterResId = R.drawable.img_animation_workshop,
            sources = sampleMp4Sources(
                "https://commondatastorage.googleapis.com/gtv-videos-bucket/sample/ForBiggerMeltdowns.mp4",
                "Episode HD Stream",
                language = "Hindi"
            ),
            provider = "Stage One TV"
        ),
        VideoItem(
            id = "tv_pulse_house",
            title = "Pulse House Live",
            subtitle = "24x7 Reality Feed",
            description = "Continuous multi-camera reality house feed featuring daily tasks, nominations, and live viewer polls.",
            year = "2026",
            duration = "LIVE",
            rating = "8.1",
            category = VideoCategory.TV_SHOWS,
            subCategory = "live",
            language = "Hindi",
            quality = "720p HD",
            isLive = true,
            tags = listOf("Reality", "Live", "TV Shows", "Hindi"),
            posterResId = R.drawable.img_news_desk,
            sources = sampleMp4Sources(
                "https://commondatastorage.googleapis.com/gtv-videos-bucket/sample/ForBiggerEscapes.mp4",
                "House Cam A",
                language = "Hindi"
            ),
            provider = "Stage One TV",
            liveScoreBadge = "LIVE CAM"
        ),
        VideoItem(
            id = "study_dsa_sprint",
            title = "Coding & DSA Masterclass",
            subtitle = "Graphs, DP & System Design",
            description = "Structured visual walkthroughs for technical interviews, competitive programming, and mobile architecture.",
            year = "2026",
            duration = "1h 45m",
            rating = "9.3",
            category = VideoCategory.STUDY,
            subCategory = "coding",
            language = "English / Hindi",
            quality = "1080p HD",
            tags = listOf("Study", "Coding", "Interview", "Kotlin"),
            posterResId = R.drawable.img_hero_scifi,
            sources = sampleMp4Sources(
                "https://commondatastorage.googleapis.com/gtv-videos-bucket/sample/WeAreGoingOnBullrun.mp4",
                "Lecture HD"
            ),
            provider = "Open Academy"
        ),
        VideoItem(
            id = "study_upsc_brief",
            title = "Daily Current Affairs Brief",
            subtitle = "UPSC & Competitive Exams",
            description = "Concise editorial breakdown covering economy, international relations, science updates, and exam-ready notes.",
            year = "2026",
            duration = "42m",
            rating = "8.9",
            category = VideoCategory.STUDY,
            subCategory = "upsc",
            language = "Hindi / English",
            quality = "720p HD",
            tags = listOf("Study", "UPSC", "News", "Exams"),
            posterResId = R.drawable.img_news_desk,
            sources = sampleMp4Sources(
                "https://commondatastorage.googleapis.com/gtv-videos-bucket/sample/ForBiggerFun.mp4",
                "Study Feed HD"
            ),
            provider = "Open Academy"
        ),
        VideoItem(
            id = "songs_midnight_lo_fi",
            title = "Neon Rain — Live Acoustic",
            subtitle = "Studio Session & Visuals",
            description = "Late-night indie acoustic tracks and ambient synth sessions paired with moody rain-swept cinema visuals.",
            year = "2026",
            duration = "36m",
            rating = "9.0",
            category = VideoCategory.SONGS,
            subCategory = "Indie",
            language = "Hindi / English",
            quality = "Lossless Audio",
            isTrending = true,
            tags = listOf("Songs", "Music", "Acoustic", "Chill"),
            posterResId = R.drawable.img_cosmos_nebula,
            sources = sampleMp4Sources(
                "https://commondatastorage.googleapis.com/gtv-videos-bucket/sample/Sintel.mp4",
                "Music Session HD"
            ),
            provider = "Pulse Music"
        ),
        VideoItem(
            id = "world_tv_global",
            title = "World Explorer HD",
            subtitle = "International Documentary Feed",
            description = "Live curated cultural stories, aviation journeys, and architecture showcases broadcasting worldwide.",
            year = "2026",
            duration = "LIVE",
            rating = "8.4",
            category = VideoCategory.WORLD_TV,
            subCategory = "all",
            language = "English",
            quality = "1080p HD",
            isLive = true,
            tags = listOf("World TV", "Live", "Travel", "Global"),
            posterResId = R.drawable.img_ocean_expedition,
            sources = sampleMp4Sources(
                "https://commondatastorage.googleapis.com/gtv-videos-bucket/sample/SubaruOutbackOnStreetAndDirt.mp4",
                "World Feed HD"
            ),
            provider = "Global Broadcast",
            liveScoreBadge = "LIVE"
        ),
        VideoItem(
            id = "news_markets_live",
            title = "Market Pulse & Tech Desk",
            subtitle = "Business & Startups Live",
            description = "Track indices, quarterly earnings, AI hardware launches, and consumer tech trends with sharp analyst commentary.",
            year = "2026",
            duration = "LIVE",
            rating = "8.5",
            category = VideoCategory.NEWS,
            subCategory = "news_business",
            language = "English",
            quality = "1080p HD",
            isLive = true,
            tags = listOf("Business", "Markets", "Tech", "News"),
            posterResId = R.drawable.img_hero_scifi,
            sources = sampleMp4Sources(
                "https://commondatastorage.googleapis.com/gtv-videos-bucket/sample/ForBiggerBlazes.mp4",
                "Business Live HD"
            ),
            provider = "CinePulse News",
            liveScoreBadge = "LIVE"
        ),
        VideoItem(
            id = "archive_blender_open",
            title = "Tears of Steel — Remastered",
            subtitle = "Open Sci-Fi Short Film",
            description = "Set in a futuristic Amsterdam, a group of warriors and scientists gather at the Oude Kerk in a last stand.",
            year = "2024",
            duration = "12m",
            rating = "8.8",
            category = VideoCategory.ARCHIVE,
            subCategory = "Sci-Fi",
            language = "English",
            quality = "1080p HD",
            tags = listOf("Archive", "Open Movie", "Sci-Fi", "Free"),
            posterResId = R.drawable.img_hero_scifi,
            sources = sampleMp4Sources(
                "https://commondatastorage.googleapis.com/gtv-videos-bucket/sample/TearsOfSteel.mp4",
                "Archive Remaster"
            ),
            provider = "Blender Open Archive"
        )
    )

    val portals: List<DirectoryPortal> = listOf(
        DirectoryPortal(
            id = "dir_net27",
            name = "Net27 Watch",
            category = "Hindi & Global HD",
            description = "Primary backup catalog synced with TMDB movie & series mirrors.",
            url = "https://net27.watch/hi/",
            badge = "BACKUP"
        ),
        DirectoryPortal(
            id = "dir_redflix",
            name = "RedFlix HD",
            category = "Movies & Series",
            description = "High-speed HD movie & web series backup streaming portal.",
            url = "https://redflix.biz/movies-hd",
            badge = "BACKUP"
        ),
        DirectoryPortal(
            id = "dir_hdplay4u",
            name = "HDPlay4u",
            category = "Hindi Dub HD",
            description = "Direct IMDb-keyed multi-audio & Hindi dubbed backup server.",
            url = "https://hdplay4u.tv/",
            badge = "HINDI"
        ),
        DirectoryPortal(
            id = "dir_framextv",
            name = "FrameXTV",
            category = "Mirror Engine",
            description = "Fast TMDB/IMDb iframe mirror backup with clean playback.",
            url = "https://framextv.app/",
            badge = "MIRROR"
        ),
        DirectoryPortal(
            id = "dir_arrowtv",
            name = "ArrowTV",
            category = "Mirror Engine",
            description = "Backup /watch/ movie & series player router.",
            url = "https://arrowtv.net/",
            badge = "MIRROR"
        ),
        DirectoryPortal(
            id = "dir_vidprime",
            name = "VidPrime",
            category = "Mirror Engine",
            description = "Primary fast embed mirror for new 2026 releases.",
            url = "https://vidprime.top/",
            badge = "HD"
        ),
        DirectoryPortal(
            id = "dir_vidsrc_to",
            name = "VidSrc.to",
            category = "Mirror Engine",
            description = "Multi-server HD movie & series embed fallback.",
            url = "https://vidsrc.to/",
            badge = "HD"
        ),
        DirectoryPortal(
            id = "dir_vidcore",
            name = "VidCore",
            category = "Mirror Engine",
            description = "Low-latency backup server for international cinema.",
            url = "https://vidcore.net/",
            badge = "FAST"
        ),
        DirectoryPortal(
            id = "dir_vidjoy",
            name = "VidJoy",
            category = "Mirror Engine",
            description = "Reliable adaptive HD backup stream mirror.",
            url = "https://vidjoy.pro/",
            badge = "HD"
        ),
        DirectoryPortal(
            id = "dir_tbcpl",
            name = "TBCPL Directory",
            category = "All Sites Hub",
            description = "Curated global hub for movies, anime, and live sports.",
            url = "https://tbcpl.lol/",
            badge = "HUB"
        ),
        DirectoryPortal(
            id = "dir_archive",
            name = "Internet Archive",
            category = "Public Domain",
            description = "Classic cinema, documentaries, and open media archives.",
            url = "https://archive.org/details/movies",
            badge = "FREE"
        ),
        DirectoryPortal(
            id = "dir_blender",
            name = "Blender Open Movies",
            category = "4K Animation",
            description = "Studio-grade open-source animated & sci-fi shorts.",
            url = "https://studio.blender.org/films/",
            badge = "HD"
        ),
        DirectoryPortal(
            id = "dir_nasa",
            name = "NASA+ Space TV",
            category = "Science & Cosmos",
            description = "Live orbital views, rocket launches, and space docs.",
            url = "https://plus.nasa.gov/",
            badge = "LIVE"
        ),
        DirectoryPortal(
            id = "dir_nptel",
            name = "Open Academy Hub",
            category = "Study & Courses",
            description = "Curated CS, engineering, and exam preparation series.",
            url = "https://ocw.mit.edu/",
            badge = "EDU"
        )
    )

    fun buildShelves(catalog: List<VideoItem>): List<CinemaShelf> {
        val trending = catalog.filter { it.isTrending }
        val liveNow = catalog.filter { it.isLive }
        val movies = catalog.filter { it.category == VideoCategory.MOVIES || it.category == VideoCategory.FREE_MOVIES || it.category == VideoCategory.ARCHIVE }
        val cricket = catalog.filter { it.category == VideoCategory.CRICKET }
        val showsAndMusic = catalog.filter { it.category == VideoCategory.TV_SHOWS || it.category == VideoCategory.SONGS }
        val studyAndWorld = catalog.filter { it.category == VideoCategory.STUDY || it.category == VideoCategory.WORLD_TV || it.category == VideoCategory.NEWS }

        return listOf(
            CinemaShelf("shelf_live", "Live Cricket, News & TV", "LIVE", liveNow),
            CinemaShelf("shelf_trending", "Trending on CinePulse", "TOP", trending),
            CinemaShelf("shelf_movies", "Cinema & Open Archive", "HD", movies),
            CinemaShelf("shelf_cricket", "Cricket Stadium & Highlights", "SPORTS", cricket),
            CinemaShelf("shelf_shows", "TV Shows & Music Sessions", "NEW", showsAndMusic),
            CinemaShelf("shelf_study", "Study, News & World TV", "HUB", studyAndWorld)
        ).filter { it.items.isNotEmpty() }
    }
}
