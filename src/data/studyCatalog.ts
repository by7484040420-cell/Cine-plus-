import type { VideoItem } from '../types/video.ts';

function makeStudyDm(
  id: string,
  dmId: string,
  title: string,
  description: string,
  duration: string,
  year: string,
  gradient: string,
  isLive = false
): VideoItem {
  return {
    id,
    title,
    year: isLive ? '24x7' : year,
    category: 'Study & Live',
    duration: isLive ? 'LIVE' : duration,
    channel: 'CinePulse Study',
    servers: [
      {
        id: `srv-dm-hls-${dmId}`,
        label: isLive ? 'Live Direct Stream · HD' : 'Direct Stream · No Block',
        embedUrl: `/api/stream/dm-hls/${dmId}.m3u8`,
        sourceUrl: `https://www.dailymotion.com/video/${dmId}`,
        sourceHost: 'openframe-direct',
        kind: 'video',
        quality: isLive ? 'LIVE' : 'HD',
      },
      {
        id: `srv-dm-embed-${dmId}`,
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

export const STUDY_STARTER_CATALOG: VideoItem[] = [
  makeStudyDm(
    'study-dm-upsc-affairs',
    'xaz0ytm',
    'UPSC & SSC Daily Current Affairs · Hindi Revision Session',
    'Daily UPSC CSE, SSC, and Banking Hindi current affairs lecture with clear exam notes.',
    '06:18',
    '2026',
    'from-indigo-950/70 via-zinc-900 to-zinc-950'
  ),
  makeStudyDm(
    'study-dm-upsc-daily-2',
    'xbh6wse',
    'UPSC & PCS Current Affairs Analysis · Exam Revision Class',
    'Comprehensive editorial and national current affairs analysis for UPSC, PCS, and SSC exams.',
    '05:27',
    '2026',
    'from-sky-950/70 via-zinc-900 to-zinc-950'
  ),
  makeStudyDm(
    'study-dm-railway-ssc',
    'xavzkse',
    'SSC, UPSC & Railway GK Current Affairs Marathon',
    'Focused exam revision on national, science, and economic updates in Hindi.',
    '08:54',
    '2026',
    'from-emerald-950/70 via-zinc-900 to-zinc-950'
  ),
  makeStudyDm(
    'study-dm-jee-gravitation',
    'x5xr6us',
    'IIT JEE Physics · Gravitation Full Concept Lecture in Hindi',
    'Complete chapter revision for JEE Main & Advanced with numerical derivations.',
    '41:22',
    '2026',
    'from-rose-950/70 via-zinc-900 to-zinc-950'
  ),
  makeStudyDm(
    'study-dm-jee-work-power',
    'x7djujh',
    'JEE Main & Advanced Physics · Work, Power & Energy Lecture',
    'High-yield physics lecture covering Work, Power & Energy concepts for JEE.',
    '09:34',
    '2026',
    'from-amber-950/70 via-zinc-900 to-zinc-950'
  ),
  makeStudyDm(
    'study-dm-python-lists',
    'x7tww5v',
    'Python Programming for Beginners · Data Structures & Lists',
    'Complete beginner-to-pro Python programming tutorial with hands-on examples.',
    '17:45',
    '2026',
    'from-blue-950/70 via-zinc-900 to-zinc-950'
  ),
  makeStudyDm(
    'study-dm-python-setup',
    'x3w82yo',
    'Complete Python Coding Tutorial · Setup & Fundamentals',
    'Structured coding lessons covering Python setup, variables, and programming workflow.',
    '04:29',
    '2025',
    'from-cyan-950/70 via-zinc-900 to-zinc-950'
  ),
  makeStudyDm(
    'study-dm-class10-sci',
    'x7ts0ci',
    'Class 10 Science NCERT Chapter 1 · Board Exam Prep',
    'Full Class 10 board exam science chapter revision with important questions.',
    '05:40',
    '2026',
    'from-purple-950/70 via-zinc-900 to-zinc-950'
  ),
  makeStudyDm(
    'study-dm-class10-life',
    'x9wvptw',
    'Class 10 Science Biology · Life Processes Full Revision',
    'Board exam focused science lecture covering key Life Processes concepts.',
    '07:17',
    '2026',
    'from-teal-950/70 via-zinc-900 to-zinc-950'
  ),
  makeStudyDm(
    'study-dm-spoken-eng',
    'x8cdaew',
    'Spoken English Daily Practice Course · Fluency & Grammar',
    'Intensive spoken English lessons, vocabulary, and everyday conversation skills.',
    '02:43',
    '2026',
    'from-orange-950/70 via-zinc-900 to-zinc-950'
  ),
];
