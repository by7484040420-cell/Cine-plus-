# CinePulse (Android)

Native Android rewrite of CinePulse built with **Kotlin**, **Jetpack Compose**, and **Material 3**.

## Features Ported
- **Browse & Spotlight**: Obsidian cinema canvas with bundled Outfit, Plus Jakarta Sans, and JetBrains Mono typography, animated intro splash, offline connectivity indicator, fuzzy search, category & sub-category filter rails, hero spotlight, continue watching rail, horizontal cinema shelves, and open directory hub.
- **Theater Player & Mini Player**: In-app `VideoView` playback with graceful preview fallback, seek/speed controls, Smart Brain source ranking and diagnostics, watchlist bookmark, share intent, offline quality picker, Watch Party launch, and dockable floating mini player.
- **Reels Feed**: Vertical snapping reel viewer with double-tap like animation, action rail (like, comments, save, share), mute toggle, and Watch Full Title launch.
- **Social Hub & Calls**: Friends list with online presence, direct chat threads, add friend dialog, and voice/video call overlay with timer and controls.
- **Watch Party**: Synced room preview, emoji reaction bursts, room code sharing/joining, quick stream switcher, and room chat.
- **Library & Studio**: Watchlist, offline downloads manager with storage meter, on-device Live Dub preview via Android `TextToSpeech`, streaming/data-saver settings, custom video/stream adder (MP4/HLS/Archive URL parser), and Smart Brain source diagnostics.

## Architecture & Persistence
- Single-activity Compose UI (`MainActivity`) with MVVM (`CinePulseViewModel` + `StateFlow`)
- Local persistence via Jetpack DataStore Preferences (`CinePulseStorage`)
- Bundled local artwork & adaptive launcher icon in `app/src/main/res/`

## Known Limitations / TODOs
- Live backend/WebSocket sync, external API feeds (TMDB/OMDB), and AdMob/VAST ad integrations are omitted pending backend origin and API key configuration in `.env.example` / AI Studio Secrets.
- Voice/video calls and Watch Party sync run locally in-app as interactive rooms; real WebRTC signaling can be wired to your backend origin.
