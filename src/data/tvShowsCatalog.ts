import type { VideoItem } from '../types/video.ts';

function dmHlsTvShow(
  id: string,
  dmId: string,
  title: string,
  duration: string,
  year: string,
  description: string,
  gradient = 'from-rose-950/60 via-zinc-900 to-zinc-950'
): VideoItem {
  return {
    id,
    title,
    year,
    category: 'TV Shows',
    duration,
    channel: 'OpenFrame TV',
    servers: [
      {
        id: `srv-${id}-hls`,
        label: 'Direct Stream · No Block',
        embedUrl: `/api/stream/dm-hls/${dmId}.m3u8`,
        sourceUrl: `https://www.dailymotion.com/video/${dmId}`,
        sourceHost: 'openframe-direct',
        kind: 'video',
        quality: duration === 'LIVE' ? 'LIVE' : 'HD',
      },
      {
        id: `srv-${id}-embed`,
        label: 'Backup Server · Mirror HD',
        embedUrl: `https://www.dailymotion.com/embed/video/${dmId}?autoplay=0&ui-logo=0&queue-enable=false&sharing-enable=false&ui-start-screen-info=false`,
        sourceUrl: `https://www.dailymotion.com/video/${dmId}`,
        sourceHost: 'stream-hd',
        kind: 'iframe',
        quality: 'HD',
      },
    ],
    downloads: [],
    posterUrl: `https://www.dailymotion.com/thumbnail/video/${dmId}`,
    fallbackGradient: gradient,
    description,
    addedAt: '2026-12-17',
    published: true,
  };
}

export const TV_SHOWS_CATALOG: VideoItem[] = [
  // Kapil Comedy 24x7 Direct HLS Streams
  dmHlsTvShow(
    'tv-kapil-live-1',
    'x9582gi',
    'Kapil Sharma Comedy Live · Rajesh Arora & Comedy Circus Nonstop',
    'LIVE',
    '24x7',
    '24x7 live comedy broadcast featuring Kapil Sharma, Rajesh Arora, and classic comedy sketches in clean ad-free playback.',
    'from-amber-950/70 via-zinc-900 to-zinc-950'
  ),
  dmHlsTvShow(
    'tv-kapil-live-2',
    'xalw9a6',
    'Kiku Sharda & Baccha Yadav Comedy Live Broadcast',
    'LIVE',
    '24x7',
    'Nonstop live stand-up & family comedy stream with Baccha Yadav and Bumper inside CinePulse TV.',
    'from-amber-950/70 via-zinc-900 to-zinc-950'
  ),
  dmHlsTvShow(
    'tv-kapil-live-3',
    'xal6qa2',
    'Krushna Abhishek & Sapna Beauty Parlour Live Comedy',
    'LIVE',
    '24x7',
    '24x7 live Hindi comedy marathon featuring Sapna, Nakli Bachchan, and Jaggu Dada.',
    'from-amber-950/70 via-zinc-900 to-zinc-950'
  ),
  dmHlsTvShow(
    'tv-kapil-live-4',
    'x88zj05',
    'Dr. Mashoor Gulati & Kapil Comedy Dose Live Stream',
    'LIVE',
    '24x7',
    'Live non-stop Dr. Mashoor Gulati and Kapil comedy special broadcast.',
    'from-amber-950/70 via-zinc-900 to-zinc-950'
  ),

  // Bigg Boss Full Episodes (Direct HLS Server 1)
  dmHlsTvShow(
    'tv-bb-s18-today',
    'x9fzfl6',
    'Bigg Boss · Season 18 Special Full Episode · House Drama & Task',
    '22:44',
    '2026',
    'Direct unblocked Bigg Boss full episode featuring heated house tasks, alliances, and nominations inside CinePulse TV.',
    'from-rose-950/70 via-zinc-900 to-zinc-950'
  ),
  dmHlsTvShow(
    'tv-bb-s18-nom',
    'x98ij52',
    'Bigg Boss · Nominations Special Full Episode · Salman Khan',
    '22:00',
    '2026',
    'High-voltage nominations special full episode streaming directly via CinePulse HLS without regional blocks.',
    'from-rose-950/70 via-zinc-900 to-zinc-950'
  ),
  dmHlsTvShow(
    'tv-bb-s14-salman',
    'x7y05z0',
    'Bigg Boss · Salman Khan Reality Show Full Episode Special',
    '20:41',
    'HD',
    'Extended Salman Khan Bigg Boss special episode with direct unblocked HLS stream inside CinePulse TV.',
    'from-rose-950/70 via-zinc-900 to-zinc-950'
  ),
  dmHlsTvShow(
    'tv-bb-s13-ep',
    'xbsg0di',
    'Bigg Boss · Season 13 Classic Full Episode · Task Showdown',
    '18:18',
    'HD',
    'Fan-favourite Bigg Boss Season 13 drama episode streaming smoothly in Direct HD player.',
    'from-rose-950/70 via-zinc-900 to-zinc-950'
  ),
  dmHlsTvShow(
    'tv-bb-s14-ep8',
    'x7wtrcy',
    'Bigg Boss · Season 14 House Task Episode 8 Full',
    '12:57',
    'HD',
    'Bigg Boss Season 14 high-voltage task showdown episode in Direct HLS playback.',
    'from-rose-950/70 via-zinc-900 to-zinc-950'
  ),
  dmHlsTvShow(
    'tv-bb-s13-ep1',
    'xbsfyyi',
    'Bigg Boss · Season 13 Episode 1 Premiere Drama',
    '09:57',
    'HD',
    'Bigg Boss Season 13 Episode 1 inside CinePulse Direct HLS Player.',
    'from-rose-950/70 via-zinc-900 to-zinc-950'
  ),

  // The Kapil Sharma Show Full Episodes (Direct HLS)
  dmHlsTvShow(
    'tv-kapil-ep852',
    'xalw9a6',
    'The Kapil Sharma Show · Full Episode 852 · Celebrity Comedy Night',
    '1:06:12',
    '2026',
    'Full-length celebrity comedy special episode streaming directly via CinePulse Direct Player.',
    'from-indigo-950/70 via-zinc-900 to-zinc-950'
  ),
  dmHlsTvShow(
    'tv-kapil-ep829',
    'xal6qa2',
    'The Kapil Sharma Show · Full Episode 829 · Maha Comedy Show',
    '1:12:04',
    '2026',
    'Unblocked full comedy episode with Kapil Sharma, Krushna, and Archana.',
    'from-indigo-950/70 via-zinc-900 to-zinc-950'
  ),
  dmHlsTvShow(
    'tv-kapil-funny',
    'x9582gi',
    'Kapil Sharma Comedy Blast · 1 Hour Nonstop Laughter Special',
    '1:03:18',
    '2026',
    '1 hour nonstop Kapil Sharma comedy marathon with direct unblocked HLS playback.',
    'from-indigo-950/70 via-zinc-900 to-zinc-950'
  ),
  dmHlsTvShow(
    'tv-kapil-gulati-4k',
    'x88zj05',
    'Dr. Mashoor Gulati Comedy Blast · Full Special',
    '58:48',
    '2026',
    'Best Dr. Gulati clinic comedy special episode in crisp HD.',
    'from-indigo-950/70 via-zinc-900 to-zinc-950'
  ),

  // CID & Crime Patrol Full Episodes (Direct HLS)
  dmHlsTvShow(
    'tv-cid-dm-92',
    'x9to5uy',
    'CID · Episode 92 · High-Tension Investigation Full Episode',
    '14:20',
    '2026',
    'ACP Pradyuman, Daya, and Abhijeet solve a suspenseful mystery in Direct HD playback.',
    'from-sky-950/70 via-zinc-900 to-zinc-950'
  ),
  dmHlsTvShow(
    'tv-cid-returns-62',
    'x9nf1uw',
    'CID Returns · Full Episode 62 · Mystery Investigation',
    '43:00',
    '2025',
    'Full-length CID Returns Hindi investigation episode in Direct HLS playback.',
    'from-sky-950/70 via-zinc-900 to-zinc-950'
  ),
  dmHlsTvShow(
    'tv-cid-new-x98tq5g',
    'x98tq5g',
    'CID · New Special Investigation Episode (Hindi)',
    '10:00',
    '2025',
    'Hindi CID crime investigation episode with direct playback.',
    'from-blue-950/70 via-zinc-900 to-zinc-950'
  ),
  dmHlsTvShow(
    'tv-cid-acp-daya',
    'x97i298',
    'CID · ACP Pradyuman, Daya & Abhijeet Special Episode',
    '07:32',
    '2024',
    'Classic CID team investigation featuring ACP Pradyuman, Daya, and Abhijeet in Hindi.',
    'from-indigo-950/70 via-zinc-900 to-zinc-950'
  ),
  dmHlsTvShow(
    'tv-cp-dm-safe',
    'x9mpur6',
    'Crime Patrol · Suspense Investigation Special Full Episode',
    '37:15',
    '2026',
    'Real-life inspired police detective thriller full episode in Direct HLS playback.',
    'from-zinc-900 via-rose-950/50 to-zinc-950'
  ),

  // Taarak Mehta, Khatron Ke Khiladi & Hindi TV Serials (Direct HLS)
  dmHlsTvShow(
    'tv-tmkoc-dm-42',
    'xa0ysii',
    'Taarak Mehta Ka Ooltah Chashmah · Gokuldham Comedy Special',
    '10:15',
    '2026',
    'Direct unblocked Gokuldham society family comedy stream inside CinePulse TV.',
    'from-emerald-950/60 via-zinc-900 to-zinc-950'
  ),
  dmHlsTvShow(
    'tv-kkk-s15-e3',
    'xbpuj62',
    'Khatron Ke Khiladi · Season 15 Stunt Showdown Full Episode',
    '1:10:12',
    '2026',
    'Extreme stunt reality show full episode streaming directly without geo-restrictions.',
    'from-orange-950/60 via-zinc-900 to-zinc-950'
  ),
  dmHlsTvShow(
    'tv-kkk-s9-e15',
    'xawjw6q',
    'Khatron Ke Khiladi · Daredevil Finale Stunt Full Episode',
    '1:18:05',
    'HD',
    'Full reality stunt showdown episode with daring challenges and elimination twists.',
    'from-orange-950/60 via-zinc-900 to-zinc-950'
  ),
  dmHlsTvShow(
    'tv-serial-guddi',
    'x9kjncq',
    'Guddi · Hindi Family TV Drama Full Episode 59',
    '37:43',
    '2026',
    'Emotional Hindi family television drama full episode in direct HLS playback.',
    'from-purple-950/60 via-zinc-900 to-zinc-950'
  ),
  dmHlsTvShow(
    'tv-serial-drama-3',
    'x92lkuu',
    'Hindi Family Drama Serial · Special Full Episode',
    '37:20',
    '2026',
    'Full-length Hindi television drama episode with direct unblocked HLS stream.',
    'from-purple-950/60 via-zinc-900 to-zinc-950'
  ),
];
