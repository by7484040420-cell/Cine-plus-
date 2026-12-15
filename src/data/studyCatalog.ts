import type { VideoItem } from '../types/video.ts';

function makeStudyYt(
  id: string,
  videoId: string,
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
    channel: 'OpenFrame Study',
    servers: [
      {
        id: `srv-yt-${videoId}`,
        label: isLive ? 'Live Feed 1 · HD' : 'Server 1 · HD Stream',
        embedUrl: `https://www.youtube-nocookie.com/embed/${videoId}?rel=0&modestbranding=1&iv_load_policy=3&playsinline=1`,
        sourceUrl: `https://www.youtube.com/watch?v=${videoId}`,
        sourceHost: 'stream-hd',
        kind: 'iframe',
        quality: isLive ? 'LIVE' : 'HD',
      },
    ],
    downloads: [],
    posterUrl: `https://i.ytimg.com/vi/${videoId}/hqdefault.jpg`,
    fallbackGradient: gradient,
    description,
    addedAt: '2026-12-10',
    published: true,
  };
}

export const STUDY_STARTER_CATALOG: VideoItem[] = [
  makeStudyYt(
    'yt-study-live-upsc',
    'SMrdv-fd1Po',
    'UPSC Current Affairs Live Q&A Class in Hindi · Complete Doubts Session',
    'Interactive UPSC CSE Hindi live study lecture covering current affairs, prelims, and mains.',
    'LIVE',
    '24x7',
    'from-indigo-950/70 via-zinc-900 to-zinc-950',
    true
  ),
  makeStudyYt(
    'yt-study-live-pomodoro',
    'PcC6CVHVnoQ',
    'Live 12+ Hour Study With Me · Deep Focus Pomodoro 50-10 Room',
    '24x7 silent live study room with Pomodoro 50/10 focus timer for students.',
    'LIVE',
    '24x7',
    'from-emerald-950/70 via-zinc-900 to-zinc-950',
    true
  ),
  makeStudyYt(
    'yt-study-upsc-hindu',
    'RA0b6W1xE3o',
    'Daily The Hindu News Analysis in Hindi · UPSC & SSC Current Affairs',
    'Daily editorial and national current affairs analysis for UPSC, PCS, and SSC exams.',
    '54:18',
    '2026',
    'from-sky-950/70 via-zinc-900 to-zinc-950'
  ),
  makeStudyYt(
    'yt-study-jee-physics',
    'qww4gra4ewQ',
    'JEE Main & Advanced Physics One Shot · Laws of Motion & PYQs',
    'Complete chapter revision for JEE Main & Advanced with solved previous year questions.',
    '5:18:40',
    '2026',
    'from-rose-950/70 via-zinc-900 to-zinc-950'
  ),
  makeStudyYt(
    'yt-study-jee-chem',
    '_YN0Jk9UZ8M',
    'Chemistry One Shot · Mole Concept & Basic Concepts for JEE / NEET',
    'High-yield physical chemistry lecture covering mole concept and numericals for JEE & NEET.',
    '4:45:10',
    '2026',
    'from-amber-950/70 via-zinc-900 to-zinc-950'
  ),
  makeStudyYt(
    'yt-study-python-full',
    'Wghz6w0btxI',
    'Python Programming Full Course for Beginners · Step-by-Step Coding',
    'Complete beginner-to-pro Python programming tutorial with hands-on projects.',
    '4:12:00',
    '2025',
    'from-blue-950/70 via-zinc-900 to-zinc-950'
  ),
  makeStudyYt(
    'yt-study-coding-course',
    '_obGTgbrsjQ',
    'Complete Python & Software Coding Tutorial · Full Developer Course',
    'Structured coding lessons covering variables, functions, OOP, and real apps.',
    '3:30:15',
    '2025',
    'from-cyan-950/70 via-zinc-900 to-zinc-950'
  ),
  makeStudyYt(
    'yt-study-class10-sci',
    '-MjeJPkVRXQ',
    'Class 10 Science NCERT Chapter 1 One Shot · Hindi Medium Board Prep',
    'Full Class 10 board exam chapter revision with notes and important questions.',
    '1:48:20',
    '2026',
    'from-purple-950/70 via-zinc-900 to-zinc-950'
  ),
  makeStudyYt(
    'yt-study-class10-chem',
    'PPjE6OxCXAk',
    'Class 10 Chemistry · Carbon and Its Compounds CBSE Board Revision',
    'Board exam focused science lecture covering key reactions and concepts.',
    '1:12:45',
    '2026',
    'from-teal-950/70 via-zinc-900 to-zinc-950'
  ),
  makeStudyYt(
    'yt-study-spoken-eng',
    'c0bj4kqviwI',
    'Spoken English Daily Practice Course in Hindi · Fluency & Grammar',
    'Learn everyday spoken English sentences, vocabulary, and conversation skills in Hindi.',
    '28:40',
    '2026',
    'from-orange-950/70 via-zinc-900 to-zinc-950'
  ),
  makeStudyYt(
    'yt-study-eng-conv',
    'PCJ3KY2RU8o',
    'Daily English Conversation Practice for Beginners · Interview & Fluency',
    'Practical daily English speaking practice for interviews and everyday confidence.',
    '24:15',
    '2026',
    'from-lime-950/70 via-zinc-900 to-zinc-950'
  ),
  makeStudyYt(
    'yt-study-focus-5h',
    'hSW0i79Db1o',
    '5-Hour Study With Me · Calm Lofi Focus & 50/10 Pomodoro Session',
    'Long uninterrupted study companion session for late-night exam preparation.',
    '5:00:00',
    '2026',
    'from-violet-950/70 via-zinc-900 to-zinc-950'
  ),
];
