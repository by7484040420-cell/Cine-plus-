import type { VideoItem } from '../types/video.ts';

function ytTvShow(
  id: string,
  videoId: string,
  title: string,
  duration: string,
  year: string,
  description: string,
  gradient = 'from-rose-950/60 via-zinc-900 to-zinc-950',
  directDmBackupId?: string
): VideoItem {
  const isLive = duration === 'LIVE';
  const servers: VideoItem['servers'] = [
    {
      id: `srv-${id}`,
      label: isLive ? 'Live Feed 1 · HD' : 'Server 1 · HD Stream',
      embedUrl: `https://www.youtube-nocookie.com/embed/${videoId}?rel=0&modestbranding=1&iv_load_policy=3&playsinline=1`,
      sourceUrl: `https://www.youtube.com/watch?v=${videoId}`,
      sourceHost: 'stream-hd',
      kind: 'iframe',
      quality: isLive ? 'LIVE' : 'HD',
    },
  ];
  if (directDmBackupId) {
    servers.push({
      id: `srv-${id}-hls`,
      label: 'Direct Stream · Unblocked',
      embedUrl: `/api/stream/dm-hls/${directDmBackupId}.m3u8`,
      sourceUrl: `https://www.dailymotion.com/video/${directDmBackupId}`,
      sourceHost: 'openframe-direct',
      kind: 'video',
      quality: 'HD',
    });
  }

  return {
    id,
    title,
    year,
    category: 'TV Shows',
    duration,
    channel: 'OpenFrame TV',
    servers,
    downloads: [],
    posterUrl: `https://i.ytimg.com/vi/${videoId}/hqdefault.jpg`,
    fallbackGradient: gradient,
    description,
    addedAt: '2026-12-09',
    published: true,
  };
}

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
        quality: 'HD',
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
    addedAt: '2026-12-09',
    published: true,
  };
}

export const TV_SHOWS_CATALOG: VideoItem[] = [
  // Kapil Comedy 24x7 Live Streams + Direct Backup Mirrors
  ytTvShow(
    'tv-kapil-live-1',
    'areVUxqmhmw',
    'Kapil Sharma Comedy Live · Rajesh Arora & Comedy Circus Nonstop',
    'LIVE',
    '24x7',
    '24x7 live comedy broadcast featuring Kapil Sharma, Rajesh Arora, and classic comedy sketches in clean ad-free playback.',
    'from-amber-950/70 via-zinc-900 to-zinc-950',
    'x9582gi'
  ),
  ytTvShow(
    'tv-kapil-live-2',
    '288ZG2gn_C4',
    'Kiku Sharda & Baccha Yadav Comedy Live Broadcast',
    'LIVE',
    '24x7',
    'Nonstop live stand-up & family comedy stream with Baccha Yadav and Bumper inside OpenFrame TV.',
    'from-amber-950/70 via-zinc-900 to-zinc-950',
    'xalw9a6'
  ),
  ytTvShow(
    'tv-kapil-live-3',
    '6oi0uVLCmuo',
    'Krushna Abhishek & Sapna Beauty Parlour Live Comedy',
    'LIVE',
    '24x7',
    '24x7 live Hindi comedy marathon featuring Sapna, Nakli Bachchan, and Jaggu Dada.',
    'from-amber-950/70 via-zinc-900 to-zinc-950',
    'xal6qa2'
  ),
  ytTvShow(
    'tv-kapil-live-4',
    'T3tUIiuIU8g',
    'Dr. Mashoor Gulati & Kapil Comedy Dose Live Stream',
    'LIVE',
    '24x7',
    'Live non-stop Dr. Mashoor Gulati and Kapil comedy special broadcast.',
    'from-amber-950/70 via-zinc-900 to-zinc-950',
    'x88zj05'
  ),

  // Bigg Boss Full Episodes (Direct HLS Server 1 — Zero YouTube India Geo-Block!)
  dmHlsTvShow(
    'tv-bb-s18-today',
    'x9fzfl6',
    'Bigg Boss · Season 18 Special Full Episode · House Drama & Task',
    '22:44',
    '2026',
    'Direct unblocked Bigg Boss full episode featuring heated house tasks, alliances, and nominations inside OpenFrame TV.',
    'from-rose-950/70 via-zinc-900 to-zinc-950'
  ),
  dmHlsTvShow(
    'tv-bb-s18-nom',
    'x98ij52',
    'Bigg Boss · Nominations Special Full Episode · Salman Khan',
    '22:00',
    '2026',
    'High-voltage nominations special full episode streaming directly via OpenFrame HLS without regional blocks.',
    'from-rose-950/70 via-zinc-900 to-zinc-950'
  ),
  dmHlsTvShow(
    'tv-bb-s14-salman',
    'x7y05z0',
    'Bigg Boss · Salman Khan Reality Show Full Episode Special',
    '20:41',
    'HD',
    'Extended Salman Khan Bigg Boss special episode with direct unblocked HLS stream inside OpenFrame TV.',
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
    'Bigg Boss Season 13 Episode 1 inside OpenFrame Direct HLS Player.',
    'from-rose-950/70 via-zinc-900 to-zinc-950'
  ),

  // The Kapil Sharma Show Full Episodes (Both Direct HLS & YouTube Verified)
  dmHlsTvShow(
    'tv-kapil-ep852',
    'xalw9a6',
    'The Kapil Sharma Show · Full Episode 852 · Celebrity Comedy Night',
    '1:06:12',
    '2026',
    'Full-length celebrity comedy special episode streaming directly via OpenFrame Direct Player.',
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
    '1 hour nonstop Kapil Sharma comedy marathon with zero YouTube branding or blocks.',
    'from-indigo-950/70 via-zinc-900 to-zinc-950'
  ),
  ytTvShow(
    'tv-kapil-salman',
    'PnVFwkRdyLU',
    'The Kapil Sharma Show · Salman Khan Special Full Episode',
    '1:03:27',
    '2026',
    'Blockbuster celebrity comedy episode with Salman Khan, Chitrangda Singh, and hilarious family skits.',
    'from-indigo-950/70 via-zinc-900 to-zinc-950',
    'xalw9a6'
  ),
  ytTvShow(
    'tv-kapil-gulati-1',
    '0MBzQgRUI78',
    'The Kapil Sharma Show · Kapil & Sunil Grover Maha Comedy Full Show',
    '1:54:09',
    'HD',
    'Nearly 2 hours of non-stop classic comedy featuring Kapil Sharma and Sunil Grover.',
    'from-indigo-950/70 via-zinc-900 to-zinc-950',
    'x9582gi'
  ),
  ytTvShow(
    'tv-kapil-rrr',
    'R-AaPXZyKKY',
    'The Kapil Sharma Show · RRR Mega Star Special Ep 218 Full',
    '53:21',
    'HD',
    'Full star-studded comedy episode with RRR cast, music, dance, and Sapna comedy.',
    'from-indigo-950/70 via-zinc-900 to-zinc-950',
    'xal6qa2'
  ),
  ytTvShow(
    'tv-kapil-sapna',
    'J_nqcsZTpPc',
    'The Kapil Sharma Show · Sapna Musical Parlour Full Comedy',
    '52:26',
    'HD',
    'Extended Kapil Sharma comedy episode filled with musical parodies and laugh-out-loud punches.',
    'from-indigo-950/70 via-zinc-900 to-zinc-950',
    'x88zj05'
  ),
  ytTvShow(
    'tv-kapil-gulati-4k',
    'M69hf4qcgJ0',
    'Dr. Mashoor Gulati Comedy Blast · Full Special',
    '58:48',
    '2026',
    'Best Dr. Gulati clinic comedy special episode in crisp HD inside OpenFrame.',
    'from-indigo-950/70 via-zinc-900 to-zinc-950',
    'x9582gi'
  ),

  // CID & Crime Patrol Full Episodes (Direct HLS + Verified Streams)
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
    'tv-cp-dm-safe',
    'x9mpur6',
    'Crime Patrol · Suspense Investigation Special Full Episode',
    '37:15',
    '2026',
    'Real-life inspired police detective thriller full episode in Direct HLS playback.',
    'from-zinc-900 via-rose-950/50 to-zinc-950'
  ),
  ytTvShow(
    'tv-cid-s2-ep67',
    'lwhRi8lfBJg',
    'CID Season 2 · Ep 67 · Mystery Accident Investigation Full Episode',
    '46:13',
    '2026',
    'ACP Pradyuman, Daya, and Abhijeet untangle a mysterious accident case in CID Season 2.',
    'from-sky-950/70 via-zinc-900 to-zinc-950',
    'x9to5uy'
  ),
  ytTvShow(
    'tv-cid-ep969',
    'psMg8wYP754',
    'CID · Ep 969 · A Shocking Case Full Episode',
    '42:59',
    'HD',
    'Classic thrilling CID investigation episode packed with forensic clues by Dr. Salunkhe.',
    'from-sky-950/70 via-zinc-900 to-zinc-950',
    'x9to5uy'
  ),
  ytTvShow(
    'tv-cid-amnesia',
    'Fbp0SR56Ryk',
    'CID · Jungle Amnesia Mystery Full Episode',
    '43:56',
    'HD',
    'CID team rescues an amnesia patient in the monsoon forest and uncovers a deep conspiracy.',
    'from-sky-950/70 via-zinc-900 to-zinc-950',
    'x9to5uy'
  ),
  ytTvShow(
    'tv-crimepatrol-ep10',
    'T4uRP5ZAwEU',
    'Crime Patrol · Ep 10 · Ek Anjaani Talash Full Episode',
    '49:20',
    '2026',
    'Suspenseful real-life inspired police investigation drama full episode.',
    'from-zinc-900 via-rose-950/50 to-zinc-950',
    'x9mpur6'
  ),

  // Taarak Mehta, Khatron Ke Khiladi & Hindi TV Serials (Direct HLS + Verified)
  dmHlsTvShow(
    'tv-tmkoc-dm-42',
    'xa0ysii',
    'Taarak Mehta Ka Ooltah Chashmah · Gokuldham Comedy Special',
    '10:15',
    '2026',
    'Direct unblocked Gokuldham society family comedy stream inside OpenFrame TV.',
    'from-emerald-950/60 via-zinc-900 to-zinc-950'
  ),
  ytTvShow(
    'tv-tmkoc-4888',
    'RkHTS3tLYSo',
    'Taarak Mehta Ka Ooltah Chashmah · Ep 4888 · Popatlal Full Episode',
    '20:25',
    '2026',
    'Gokuldham society full family comedy episode featuring Jethalal, Bhide, and Popatlal.',
    'from-emerald-950/60 via-zinc-900 to-zinc-950',
    'xa0ysii'
  ),
  ytTvShow(
    'tv-tmkoc-bhide',
    'g6xmzXtI2CE',
    'Taarak Mehta Ka Ooltah Chashmah · Bhide Cylinder Comedy Full',
    '54:05',
    'HD',
    'Extended comedy movie-length episode from Gokuldham society.',
    'from-emerald-950/60 via-zinc-900 to-zinc-950',
    'xa0ysii'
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
  ytTvShow(
    'tv-serial-milke',
    'XkyJoG0YPx0',
    'Milke Bhi Hum Na Mile · Hindi Family TV Serial Full Ep 01',
    '24:39',
    '2026',
    'Emotional Hindi family television drama full premiere episode.',
    'from-purple-950/60 via-zinc-900 to-zinc-950'
  ),
];
