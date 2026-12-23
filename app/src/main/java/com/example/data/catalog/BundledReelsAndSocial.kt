package com.example.data.catalog

import com.example.R
import com.example.data.model.ChatMessage
import com.example.data.model.ReelItem
import com.example.data.model.SocialFriend
import com.example.data.model.VideoCategory

object BundledReelsAndSocial {

    val initialReels: List<ReelItem> = listOf(
        ReelItem(
            id = "reel_1",
            videoId = "feat_horizon_echo",
            title = "Horizon Echo: 2049",
            caption = "When the orbital beacon wakes up after 40 years of silence. Full feature streaming now.",
            creator = "@cinepulse_originals",
            category = VideoCategory.MOVIES,
            likesCount = 14820,
            commentsCount = 642,
            sharesCount = 1920,
            audioTag = "Original Score • Neon Signal",
            posterResId = R.drawable.img_hero_scifi,
            streamUrl = "https://commondatastorage.googleapis.com/gtv-videos-bucket/sample/ForBiggerBlazes.mp4"
        ),
        ReelItem(
            id = "reel_2",
            videoId = "cricket_ind_aus_live",
            title = "Final Over Thriller",
            caption = "18 needed off 6 balls under the Mumbai floodlights. Tap to join live match party!",
            creator = "@pulse_cricket",
            category = VideoCategory.CRICKET,
            likesCount = 29400,
            commentsCount = 1380,
            sharesCount = 5420,
            audioTag = "Stadium Crowd Audio • Live",
            posterResId = R.drawable.img_cricket_hero,
            streamUrl = "https://commondatastorage.googleapis.com/gtv-videos-bucket/sample/ForBiggerJoyrides.mp4"
        ),
        ReelItem(
            id = "reel_3",
            videoId = "movie_cosmos_drift",
            title = "Inside the Nebula Core",
            caption = "Deep-space timelapse rendered in 4K UHD. Put on headphones for the spatial soundtrack.",
            creator = "@cosmic_lens",
            category = VideoCategory.MOVIES,
            likesCount = 9180,
            commentsCount = 310,
            sharesCount = 875,
            audioTag = "Ambient Drift • Cosmos OST",
            posterResId = R.drawable.img_cosmos_nebula,
            streamUrl = "https://commondatastorage.googleapis.com/gtv-videos-bucket/sample/ForBiggerEscapes.mp4"
        ),
        ReelItem(
            id = "reel_4",
            videoId = "movie_emerald_canopy",
            title = "Dawn Over Wild Canopy",
            caption = "First light breaking through untouched misty rainforest peaks.",
            creator = "@earth_archive",
            category = VideoCategory.FREE_MOVIES,
            likesCount = 11250,
            commentsCount = 415,
            sharesCount = 1105,
            audioTag = "Rainforest Soundscape • Dolby",
            posterResId = R.drawable.img_nature_forest,
            streamUrl = "https://commondatastorage.googleapis.com/gtv-videos-bucket/sample/ForBiggerFun.mp4"
        ),
        ReelItem(
            id = "reel_5",
            videoId = "movie_studio_craft",
            title = "Stop-Motion Lighting Rig",
            caption = "How indie animators paint moody cinema shadows using desk lamps and glass filters.",
            creator = "@open_anim_lab",
            category = VideoCategory.FREE_MOVIES,
            likesCount = 7490,
            commentsCount = 228,
            sharesCount = 630,
            audioTag = "Studio Lo-Fi • Workshop Mix",
            posterResId = R.drawable.img_animation_workshop,
            streamUrl = "https://commondatastorage.googleapis.com/gtv-videos-bucket/sample/ForBiggerMeltdowns.mp4"
        )
    )

    val initialFriends: List<SocialFriend> = listOf(
        SocialFriend(
            id = "fr_aarav",
            name = "Aarav Sharma",
            handle = "@aarav.s",
            statusText = "Watching IND vs AUS Live",
            isOnline = true,
            initials = "AS",
            accentHex = 0xFFE11D48,
            currentlyWatching = "India vs Australia — 3rd T20I"
        ),
        SocialFriend(
            id = "fr_meera",
            name = "Meera Nair",
            handle = "@meera.n",
            statusText = "Free for Watch Party",
            isOnline = true,
            initials = "MN",
            accentHex = 0xFF10B981,
            currentlyWatching = "Horizon Echo: 2049"
        ),
        SocialFriend(
            id = "fr_rohan",
            name = "Rohan Verma",
            handle = "@rohan.v",
            statusText = "Online • Audio Call Ready",
            isOnline = true,
            initials = "RV",
            accentHex = 0xFFF59E0B,
            currentlyWatching = "Nebula Drift"
        ),
        SocialFriend(
            id = "fr_priya",
            name = "Priya Kapoor",
            handle = "@priya.k",
            statusText = "Last seen 18m ago",
            isOnline = false,
            initials = "PK",
            accentHex = 0xFF38BDF8
        ),
        SocialFriend(
            id = "fr_kabir",
            name = "Kabir Mehta",
            handle = "@kabir.m",
            statusText = "Last seen 2h ago",
            isOnline = false,
            initials = "KM",
            accentHex = 0xFF8B5CF6
        )
    )

    val initialMessages: List<ChatMessage> = listOf(
        ChatMessage(
            id = "msg_1",
            friendId = "fr_aarav",
            senderName = "Aarav Sharma",
            text = "Match is getting intense! Jump into room CP-4821?",
            timestampLabel = "8:41 PM",
            isMine = false
        ),
        ChatMessage(
            id = "msg_2",
            friendId = "fr_aarav",
            senderName = "You",
            text = "Joining right now, opening the live feed.",
            timestampLabel = "8:42 PM",
            isMine = true
        ),
        ChatMessage(
            id = "msg_3",
            friendId = "fr_meera",
            senderName = "Meera Nair",
            text = "Horizon Echo looks amazing in 4K. Let's watch together tonight!",
            timestampLabel = "7:55 PM",
            isMine = false
        ),
        ChatMessage(
            id = "msg_4",
            friendId = "fr_rohan",
            senderName = "Rohan Verma",
            text = "Saved Nebula Drift offline for the flight tomorrow.",
            timestampLabel = "6:20 PM",
            isMine = false
        )
    )

    val initialPartyMessages: List<ChatMessage> = listOf(
        ChatMessage(
            id = "pmsg_1",
            friendId = "party",
            senderName = "CinePulse",
            text = "Room CP-4821 synced with 3 viewers.",
            timestampLabel = "Now",
            isMine = false,
            isSystem = true
        ),
        ChatMessage(
            id = "pmsg_2",
            friendId = "party",
            senderName = "Aarav",
            text = "Audio and timeline locked on my screen.",
            timestampLabel = "8:42 PM",
            isMine = false
        ),
        ChatMessage(
            id = "pmsg_3",
            friendId = "party",
            senderName = "Meera",
            text = "That visual transition was unreal!",
            timestampLabel = "8:43 PM",
            isMine = false
        )
    )
}
