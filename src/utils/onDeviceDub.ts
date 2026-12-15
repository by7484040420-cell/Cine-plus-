import { apiUrl } from './appRuntime.ts';

export type DubSpeakerRole = 'female' | 'male' | 'narrator';

export interface SubtitleCue {
  startSec: number;
  endSec: number;
  originalText: string;
  spokenText: string;
  speaker?: DubSpeakerRole;
}

export const WATCH_LANGUAGES = [
  { code: 'en', label: 'Original' },
  { code: 'hi', label: 'Hindi (हिन्दी)' },
  { code: 'ta', label: 'Tamil (தமிழ்)' },
  { code: 'te', label: 'Telugu (తెలుగు)' },
  { code: 'bn', label: 'Bengali (বাংলা)' },
  { code: 'mr', label: 'Marathi (मराठी)' },
  { code: 'es', label: 'Spanish (Español)' },
];

const LANG_BCP47: Record<string, string> = {
  en: 'en-US',
  hi: 'hi-IN',
  ta: 'ta-IN',
  te: 'te-IN',
  bn: 'bn-IN',
  mr: 'mr-IN',
  es: 'es-ES',
};

export function getBcp47ForLang(code: string): string {
  return LANG_BCP47[code] ?? 'hi-IN';
}

export function pickDeviceVoice(langCode: string, speaker?: DubSpeakerRole): SpeechSynthesisVoice | null {
  if (typeof window === 'undefined' || !('speechSynthesis' in window)) return null;
  const voices = window.speechSynthesis.getVoices();
  if (voices.length === 0) return null;

  const targetBcp = getBcp47ForLang(langCode).toLowerCase();
  const prefix = langCode.toLowerCase();
  const matches = voices.filter(
    (v) => v.lang.toLowerCase() === targetBcp || v.lang.toLowerCase().startsWith(prefix)
  );
  if (matches.length === 0) return null;

  if (speaker === 'female') {
    const fem = matches.find((v) => /female|woman|lekha|heera|kalpana|swara|aria/i.test(v.name));
    if (fem) return fem;
  } else if (speaker === 'male') {
    const male = matches.find((v) => /male|man|madhur|hemant|rishi|prabhat|david/i.test(v.name));
    if (male) return male;
  }

  return matches.find((v) => v.lang.toLowerCase() === targetBcp) ?? matches[0];
}

export function getVoicePitchForSpeaker(speaker?: DubSpeakerRole): number {
  if (speaker === 'female') return 1.12;
  if (speaker === 'male') return 0.86;
  return 1.0;
}

/**
 * Estimates natural spoken duration for the translated phrase and adjusts speech rate
 * so the voiceover finishes tightly inside the actor's lip-movement window [startSec, endSec].
 */
export function computeLipSyncRate(
  spokenText: string,
  startSec: number,
  endSec: number,
  userBaseRate = 1.0
): number {
  const windowSec = Math.max(0.95, endSec - startSec);
  const cleanChars = spokenText.replace(/[\s,.!?।]/g, '').length;
  const isIndic = /[\u0900-\u0DFF]/.test(spokenText);
  const baselineCharsPerSec = isIndic ? 13.0 : 15.0;
  const estimatedNaturalSec = Math.max(0.7, cleanChars / baselineCharsPerSec);
  const targetFitSec = Math.max(0.85, windowSec * 0.92);
  const rawFitRatio = estimatedNaturalSec / targetFitSec;
  const computed = Math.max(0.88, Math.min(1.55, rawFitRatio * userBaseRate));
  return Number(computed.toFixed(2));
}

function parseTimestampToSec(raw: string): number {
  const cleaned = raw.trim().replace(',', '.');
  const parts = cleaned.split(':').map(Number);
  if (parts.some((n) => Number.isNaN(n))) return 0;
  if (parts.length === 3) {
    return parts[0] * 3600 + parts[1] * 60 + parts[2];
  }
  if (parts.length === 2) {
    return parts[0] * 60 + parts[1];
  }
  return parts[0] ?? 0;
}

export function parseSrtOrVtt(rawText: string): SubtitleCue[] {
  const normalized = rawText.replace(/\r\n/g, '\n').replace(/\r/g, '\n').trim();
  const blocks = normalized.split(/\n{2,}/);
  const cues: SubtitleCue[] = [];

  for (const block of blocks) {
    const lines = block
      .split('\n')
      .map((l) => l.trim())
      .filter(Boolean);
    if (lines.length === 0 || lines[0].startsWith('WEBVTT')) continue;

    const timeLineIdx = lines.findIndex((l) => l.includes('-->'));
    if (timeLineIdx === -1) continue;

    const [startRaw, endRaw] = lines[timeLineIdx].split('-->').map((s) => s.trim().split(' ')[0]);
    const startSec = parseTimestampToSec(startRaw);
    const endSec = Math.max(startSec + 1.1, parseTimestampToSec(endRaw));

    const textLines = lines
      .slice(timeLineIdx + 1)
      .join(' ')
      .replace(/<[^>]+>/g, '')
      .replace(/\s+/g, ' ')
      .trim();

    if (!textLines) continue;
    const speaker: DubSpeakerRole = cues.length % 2 === 0 ? 'male' : 'female';
    cues.push({
      startSec,
      endSec,
      originalText: textLines,
      spokenText: textLines,
      speaker,
    });
  }

  return cues;
}

export async function translateSubtitleCues(
  cues: SubtitleCue[],
  targetLang: string
): Promise<SubtitleCue[]> {
  if (targetLang === 'en' || cues.length === 0) return cues;

  // Translate up to first 45 dialogue cues cleanly to cover opening scenes without long waits
  const batch = cues.slice(0, 45);
  try {
    const res = await fetch(apiUrl('/api/dub/translate-cues'), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        targetLang,
        cues: batch.map((c) => ({
          text: c.originalText,
          durationSec: Math.max(1, c.endSec - c.startSec),
        })),
      }),
    });
    const raw = await res.text();
    const parsed = JSON.parse(raw) as { translations?: string[] };
    if (res.ok && Array.isArray(parsed.translations) && parsed.translations.length === batch.length) {
      return cues.map((cue, idx) => ({
        ...cue,
        spokenText: parsed.translations![idx] || cue.originalText,
      }));
    }
  } catch {
    // Fall back to direct GET MyMemory translation if POST proxy is blocked by iframe sandbox
  }

  const translated = await Promise.all(
    batch.map(async (cue) => {
      try {
        const res = await fetch(
          `https://api.mymemory.translated.net/get?q=${encodeURIComponent(
            cue.originalText.slice(0, 400)
          )}&langpair=en|${encodeURIComponent(targetLang)}`
        );
        if (!res.ok) return cue.originalText;
        const data = (await res.json()) as { responseData?: { translatedText?: string } };
        return data.responseData?.translatedText || cue.originalText;
      } catch {
        return cue.originalText;
      }
    })
  );

  return cues.map((cue, idx) => ({
    ...cue,
    spokenText: idx < translated.length ? translated[idx] : cue.originalText,
  }));
}

// Time-aligned cues for the 52s Sintel English trailer
export const DEMO_SINTEL_CUES: Record<string, SubtitleCue[]> = {
  hi: [
    {
      startSec: 1.5,
      endSec: 6.0,
      speaker: 'male',
      originalText: 'What brings you to the land of the gatekeepers?',
      spokenText: 'द्वारपालों की इस धरती पर तुम्हें क्या खींच लाया है?',
    },
    {
      startSec: 7.0,
      endSec: 11.5,
      speaker: 'female',
      originalText: 'I am searching for someone very dear to me.',
      spokenText: 'मैं किसी बहुत अपने की तलाश में निकली हूँ।',
    },
    {
      startSec: 14.0,
      endSec: 20.0,
      speaker: 'male',
      originalText: 'This journey across the mountains will test everything you have.',
      spokenText: 'इन पहाड़ों का सफ़र तुम्हारी हर हिम्मत की परीक्षा लेगा।',
    },
    {
      startSec: 23.0,
      endSec: 29.0,
      speaker: 'narrator',
      originalText: 'Never lose hope, even when the sky turns dark.',
      spokenText: 'आसमान कितना भी अंधेरा हो, कभी उम्मीद मत हारना।',
    },
    {
      startSec: 32.0,
      endSec: 39.0,
      speaker: 'male',
      originalText: 'Stand your ground. The storm is approaching fast.',
      spokenText: 'डटे रहो, तूफ़ान बहुत तेज़ी से करीब आ रहा है।',
    },
    {
      startSec: 41.0,
      endSec: 49.0,
      speaker: 'female',
      originalText: 'Some bonds are worth fighting for until the very end.',
      spokenText: 'कुछ रिश्तों के लिए आख़िरी साँस तक लड़ा जाता है।',
    },
  ],
  ta: [
    {
      startSec: 1.5,
      endSec: 6.0,
      speaker: 'male',
      originalText: 'What brings you to the land of the gatekeepers?',
      spokenText: 'காவலர்களின் இந்த நிலத்திற்கு உன்னை அழைத்து வந்தது எது?',
    },
    {
      startSec: 7.0,
      endSec: 11.5,
      speaker: 'female',
      originalText: 'I am searching for someone very dear to me.',
      spokenText: 'எனக்கு மிகவும் நெருக்கமான ஒருவரைத் தேடி வந்திருக்கிறேன்.',
    },
    {
      startSec: 14.0,
      endSec: 20.0,
      speaker: 'male',
      originalText: 'This journey across the mountains will test everything you have.',
      spokenText: 'மலைகளைத் தாண்டும் இந்தப் பயணம் உன் வலிமையை சோதிக்கும்.',
    },
    {
      startSec: 23.0,
      endSec: 29.0,
      speaker: 'narrator',
      originalText: 'Never lose hope, even when the sky turns dark.',
      spokenText: 'வானம் இருண்டாலும் நம்பிக்கையை இழக்காதே.',
    },
    {
      startSec: 32.0,
      endSec: 39.0,
      speaker: 'male',
      originalText: 'Stand your ground. The storm is approaching fast.',
      spokenText: 'உறுதியாக நில், புயல் வேகமாக நெருங்குகிறது.',
    },
    {
      startSec: 41.0,
      endSec: 49.0,
      speaker: 'female',
      originalText: 'Some bonds are worth fighting for until the very end.',
      spokenText: 'சில உறவுகளுக்காக இறுதி வரை போராடுவது அவசியம்.',
    },
  ],
  te: [
    {
      startSec: 1.5,
      endSec: 6.0,
      speaker: 'male',
      originalText: 'What brings you to the land of the gatekeepers?',
      spokenText: 'ద్వారపాలకుల ఈ భూమికి నిన్ను ఏమి తీసుకువచ్చింది?',
    },
    {
      startSec: 7.0,
      endSec: 11.5,
      speaker: 'female',
      originalText: 'I am searching for someone very dear to me.',
      spokenText: 'నాకు ఎంతో ఇష్టమైన వారిని వెతుకుతూ వచ్చాను.',
    },
    {
      startSec: 14.0,
      endSec: 20.0,
      speaker: 'male',
      originalText: 'This journey across the mountains will test everything you have.',
      spokenText: 'ఈ పర్వతాల ప్రయాణం నీ ధైర్యాన్ని పరీక్షిస్తుంది.',
    },
    {
      startSec: 23.0,
      endSec: 29.0,
      speaker: 'narrator',
      originalText: 'Never lose hope, even when the sky turns dark.',
      spokenText: 'ఆకాశం చీకటిగా మారినా ఆశను కోల్పోవద్దు.',
    },
    {
      startSec: 32.0,
      endSec: 39.0,
      speaker: 'male',
      originalText: 'Stand your ground. The storm is approaching fast.',
      spokenText: 'ధైర్యంగా నిలబడు, తుఫాను వేగంగా దగ్గరపడుతోంది.',
    },
    {
      startSec: 41.0,
      endSec: 49.0,
      speaker: 'female',
      originalText: 'Some bonds are worth fighting for until the very end.',
      spokenText: 'కొన్ని బంధాల కోసం చివరి వరకు పోరాడాల్సిందే.',
    },
  ],
  bn: [
    {
      startSec: 1.5,
      endSec: 6.0,
      speaker: 'male',
      originalText: 'What brings you to the land of the gatekeepers?',
      spokenText: 'দ্বাররক্ষীদের এই দেশে তোমাকে কী নিয়ে এলো?',
    },
    {
      startSec: 7.0,
      endSec: 11.5,
      speaker: 'female',
      originalText: 'I am searching for someone very dear to me.',
      spokenText: 'আমি আমার খুব প্রিয় একজনকে খুঁজছি।',
    },
    {
      startSec: 14.0,
      endSec: 20.0,
      speaker: 'male',
      originalText: 'This journey across the mountains will test everything you have.',
      spokenText: 'পাহাড় পেরিয়ে এই যাত্রা তোমার শক্তির পরীক্ষা নেবে।',
    },
    {
      startSec: 23.0,
      endSec: 29.0,
      speaker: 'narrator',
      originalText: 'Never lose hope, even when the sky turns dark.',
      spokenText: 'আকাশ অন্ধকার হলেও কখনো আশা হারিও না।',
    },
    {
      startSec: 32.0,
      endSec: 39.0,
      speaker: 'male',
      originalText: 'Stand your ground. The storm is approaching fast.',
      spokenText: 'শক্ত হয়ে দাঁড়াও, ঝড় দ্রুত এগিয়ে আসছে।',
    },
    {
      startSec: 41.0,
      endSec: 49.0,
      speaker: 'female',
      originalText: 'Some bonds are worth fighting for until the very end.',
      spokenText: 'কিছু সম্পর্কের জন্য শেষ পর্যন্ত লড়তে হয়।',
    },
  ],
  mr: [
    {
      startSec: 1.5,
      endSec: 6.0,
      speaker: 'male',
      originalText: 'What brings you to the land of the gatekeepers?',
      spokenText: 'द्वारपालांच्या या भूमीवर तुला कशामुळे यावे लागले?',
    },
    {
      startSec: 7.0,
      endSec: 11.5,
      speaker: 'female',
      originalText: 'I am searching for someone very dear to me.',
      spokenText: 'मी एका खूप जवळच्या व्यक्तीच्या शोधात आले आहे.',
    },
    {
      startSec: 14.0,
      endSec: 20.0,
      speaker: 'male',
      originalText: 'This journey across the mountains will test everything you have.',
      spokenText: 'डोंगरांमधला हा प्रवास तुझ्या धैर्याची परीक्षा घेईल.',
    },
    {
      startSec: 23.0,
      endSec: 29.0,
      speaker: 'narrator',
      originalText: 'Never lose hope, even when the sky turns dark.',
      spokenText: 'आकाश काळोखले तरी आशा कधीच सोडू नकोस.',
    },
    {
      startSec: 32.0,
      endSec: 39.0,
      speaker: 'male',
      originalText: 'Stand your ground. The storm is approaching fast.',
      spokenText: 'ठाम उभे राहा, वादळ वेगाने जवळ येत आहे.',
    },
    {
      startSec: 41.0,
      endSec: 49.0,
      speaker: 'female',
      originalText: 'Some bonds are worth fighting for until the very end.',
      spokenText: 'काही नात्यांसाठी शेवटपर्यंत लढणे महत्त्वाचे असते.',
    },
  ],
  es: [
    {
      startSec: 1.5,
      endSec: 6.0,
      speaker: 'male',
      originalText: 'What brings you to the land of the gatekeepers?',
      spokenText: '¿Qué te trae a la tierra de los guardianes?',
    },
    {
      startSec: 7.0,
      endSec: 11.5,
      speaker: 'female',
      originalText: 'I am searching for someone very dear to me.',
      spokenText: 'Estoy buscando a alguien muy importante para mí.',
    },
    {
      startSec: 14.0,
      endSec: 20.0,
      speaker: 'male',
      originalText: 'This journey across the mountains will test everything you have.',
      spokenText: 'Este viaje por las montañas pondrá a prueba tu fuerza.',
    },
    {
      startSec: 23.0,
      endSec: 29.0,
      speaker: 'narrator',
      originalText: 'Never lose hope, even when the sky turns dark.',
      spokenText: 'Nunca pierdas la esperanza cuando el cielo oscurezca.',
    },
    {
      startSec: 32.0,
      endSec: 39.0,
      speaker: 'male',
      originalText: 'Stand your ground. The storm is approaching fast.',
      spokenText: 'Mantente firme, la tormenta se acerca rápido.',
    },
    {
      startSec: 41.0,
      endSec: 49.0,
      speaker: 'female',
      originalText: 'Some bonds are worth fighting for until the very end.',
      spokenText: 'Hay lazos por los que vale luchar hasta el final.',
    },
  ],
};

// Opening scene lip-timed English dialogue tracks for starter catalog direct MP4 movies
export const STARTER_BASE_ENGLISH_CUES: Record<string, SubtitleCue[]> = {
  'open-tears-of-steel': [
    {
      startSec: 4.5,
      endSec: 8.5,
      speaker: 'male',
      originalText: 'Celia, wait! Give me a second.',
      spokenText: 'Celia, wait! Give me a second.',
    },
    {
      startSec: 9.2,
      endSec: 13.5,
      speaker: 'female',
      originalText: 'You think you can change everything with a single machine?',
      spokenText: 'You think you can change everything with a single machine?',
    },
    {
      startSec: 15.0,
      endSec: 20.0,
      speaker: 'male',
      originalText: 'Forty years later, our choices still echo through this city.',
      spokenText: 'Forty years later, our choices still echo through this city.',
    },
    {
      startSec: 22.0,
      endSec: 28.0,
      speaker: 'female',
      originalText: 'The robots are closing in on the dome. Hold the perimeter.',
      spokenText: 'The robots are closing in on the dome. Hold the perimeter.',
    },
    {
      startSec: 31.0,
      endSec: 37.5,
      speaker: 'male',
      originalText: 'We have one shot to upload the override before they breach.',
      spokenText: 'We have one shot to upload the override before they breach.',
    },
  ],
  'open-cosmos-laundromat': [
    {
      startSec: 8.0,
      endSec: 13.0,
      speaker: 'male',
      originalText: 'Nothing ever changes on this lonely island.',
      spokenText: 'Nothing ever changes on this lonely island.',
    },
    {
      startSec: 16.0,
      endSec: 22.0,
      speaker: 'narrator',
      originalText: 'Wait—would you trade this life for any other in the universe?',
      spokenText: 'Wait—would you trade this life for any other in the universe?',
    },
    {
      startSec: 25.0,
      endSec: 31.0,
      speaker: 'male',
      originalText: 'Just step inside the machine and choose a whole new world.',
      spokenText: 'Just step inside the machine and choose a whole new world.',
    },
  ],
  'open-big-buck-bunny': [
    {
      startSec: 12.0,
      endSec: 18.0,
      speaker: 'narrator',
      originalText: 'On a quiet spring morning, a gentle giant wakes to greet the forest.',
      spokenText: 'On a quiet spring morning, a gentle giant wakes to greet the forest.',
    },
    {
      startSec: 24.0,
      endSec: 30.0,
      speaker: 'male',
      originalText: 'Three tiny troublemakers are about to ruin his peaceful day.',
      spokenText: 'Three tiny troublemakers are about to ruin his peaceful day.',
    },
  ],
};
