/**
 * Single-responsibility client module: Japanese TTS & Web Audio Chime Player.
 *
 * Dual-tier Japanese audio engine optimized for iPadOS Safari & Chrome:
 *  1. Pre-generated neural MP3 pack (`public/audio/manifest.json`, built via
 *     `scripts/build-audio.mjs` using Google Cloud Neural2 / Chirp 3 SSML yomigana).
 *  2. Instant zero-setup browser Web Speech API (`ja-JP`, preferring Apple's Kyoko/Otoya
 *     voices, speaking pure kana readings so kanji are never mispronounced, and guarding
 *     against WebKit's utterance GC bug).
 *
 * Supports Reading Mode masked dictation (`prefix` -> spoken 「まるまる」 -> `suffix`)
 * before answering so kids can hear the full sentence context without spoiling the target kanji.
 */

const SOUND_PREF_KEY = 'jyouyou_kanji_learner.soundEnabled.v1';
export const READING_MASK_SPOKEN_JA = 'まるまる';

/**
 * Builds a single natural Japanese TTS string for Reading Mode before the learner answers,
 * replacing the hidden target kanji slot with spoken 「まるまる」 so leading, middle, and
 * trailing target positions are all immediately clear to elementary learners.
 */
export function buildMaskedReadingSpeechText(prefixKana = '', suffixKana = '') {
  const pre = String(prefixKana || '').trim();
  const post = String(suffixKana || '').trim();
  if (pre && post) return `${pre}、${READING_MASK_SPOKEN_JA}、${post}`;
  if (pre) return `${pre}、${READING_MASK_SPOKEN_JA}`;
  if (post) return `${READING_MASK_SPOKEN_JA}、${post}`;
  return READING_MASK_SPOKEN_JA;
}

function escapeSafeStorage(storage) {
  if (!storage || typeof storage.getItem !== 'function') return null;
  return storage;
}

export function createKanjiAudioPlayer({ storage = null, manifestUrl = '/audio/manifest.json', onFallbackTts = null } = {}) {
  const safeStorage = escapeSafeStorage(storage);
  let soundEnabled = true;
  if (safeStorage) {
    try {
      const saved = safeStorage.getItem(SOUND_PREF_KEY);
      if (saved === '0' || saved === 'false') soundEnabled = false;
    } catch {
      // ignore storage errors
    }
  }

  let audioCtx = null;
  let activeHtmlAudio = null;
  let activeUtterance = null; // Prevent iPadOS Safari WebKit garbage collection mid-speech
  let playSeqToken = 0;
  let isSpeaking = false;
  let listeners = new Set();
  let manifestPromise = null;
  let cachedManifest = null;
  let cachedVoices = [];

  function notify() {
    for (const fn of listeners) {
      try {
        fn({ soundEnabled, isSpeaking });
      } catch {
        // ignore listener errors
      }
    }
  }

  function refreshVoices() {
    try {
      if (typeof window !== 'undefined' && window.speechSynthesis) {
        const list = window.speechSynthesis.getVoices() || [];
        if (list.length > 0) cachedVoices = list;
      }
    } catch {
      // ignore
    }
  }

  try {
    if (typeof window !== 'undefined' && window.speechSynthesis) {
      refreshVoices();
      if (typeof window.speechSynthesis.addEventListener === 'function') {
        window.speechSynthesis.addEventListener('voiceschanged', refreshVoices);
      } else {
        window.speechSynthesis.onvoiceschanged = refreshVoices;
      }
    }
  } catch {
    // ignore
  }

  function pickJapaneseVoice() {
    refreshVoices();
    const jaVoices = cachedVoices.filter((v) => v && typeof v.lang === 'string' && v.lang.toLowerCase().startsWith('ja'));
    if (jaVoices.length === 0) return null;
    const preferredOrder = [/kyoko/i, /otoya/i, /o-ren/i, /nanami/i, /google.*日本語/i, /siri/i];
    for (const rx of preferredOrder) {
      const match = jaVoices.find((v) => rx.test(v.name || ''));
      if (match) return match;
    }
    return jaVoices.find((v) => v.localService) || jaVoices[0];
  }

  function ensureAudioContext() {
    if (typeof window === 'undefined') return null;
    const Ctx = window.AudioContext || window.webkitAudioContext;
    if (!Ctx) return null;
    try {
      if (!audioCtx) audioCtx = new Ctx();
      if (audioCtx.state === 'suspended') {
        void audioCtx.resume();
      }
      return audioCtx;
    } catch {
      return null;
    }
  }

  function scheduleTone(ctx, { freq, startOffset = 0, duration = 0.14, gain = 0.12, type = 'sine' }) {
    const now = ctx.currentTime + startOffset;
    const osc = ctx.createOscillator();
    const amp = ctx.createGain();
    osc.type = type;
    osc.frequency.setValueAtTime(freq, now);
    amp.gain.setValueAtTime(0.0001, now);
    amp.gain.exponentialRampToValueAtTime(gain, now + 0.015);
    amp.gain.exponentialRampToValueAtTime(0.0001, now + duration);
    osc.connect(amp);
    amp.connect(ctx.destination);
    osc.start(now);
    osc.stop(now + duration + 0.02);
  }

  async function playChime(kind = 'correct', { force = false } = {}) {
    if (!soundEnabled && !force) return;
    const ctx = ensureAudioContext();
    if (!ctx) return;
    if (ctx.state === 'suspended' && typeof ctx.resume === 'function') {
      try {
        await ctx.resume();
      } catch {
        // ignore resume errors
      }
    }

    try {
      if (kind === 'correct') {
        // Warm ascending hanamaru chime (C5 -> E5 -> G5 -> C6)
        scheduleTone(ctx, { freq: 523.25, startOffset: 0.0, duration: 0.13, gain: 0.11, type: 'triangle' });
        scheduleTone(ctx, { freq: 659.25, startOffset: 0.08, duration: 0.14, gain: 0.11, type: 'triangle' });
        scheduleTone(ctx, { freq: 783.99, startOffset: 0.16, duration: 0.15, gain: 0.12, type: 'triangle' });
        scheduleTone(ctx, { freq: 1046.5, startOffset: 0.24, duration: 0.28, gain: 0.13, type: 'sine' });
        return new Promise((r) => setTimeout(r, 380));
      }
      if (kind === 'complete') {
        // Festive fanfare triad
        scheduleTone(ctx, { freq: 523.25, startOffset: 0.0, duration: 0.12, gain: 0.12, type: 'triangle' });
        scheduleTone(ctx, { freq: 659.25, startOffset: 0.1, duration: 0.12, gain: 0.12, type: 'triangle' });
        scheduleTone(ctx, { freq: 783.99, startOffset: 0.2, duration: 0.14, gain: 0.12, type: 'triangle' });
        scheduleTone(ctx, { freq: 1046.5, startOffset: 0.32, duration: 0.42, gain: 0.14, type: 'sine' });
        return new Promise((r) => setTimeout(r, 520));
      }
      if (kind === 'mask' || kind === 'mask_leading') {
        // Clear, unmistakable bell chime masking target kanji in Reading Mode.
        // Leading-position kanji (`mask_leading`, no prefix speech) get a brief audio-wake
        // lead-in and a longer, brighter sustained tone so the chime is never clipped on iPad.
        const isLeading = kind === 'mask_leading';
        const lead = isLeading ? 0.06 : 0.01;
        if (isLeading) {
          scheduleTone(ctx, { freq: 783.99, startOffset: lead, duration: 0.2, gain: 0.14, type: 'sine' });
          scheduleTone(ctx, { freq: 1046.5, startOffset: lead + 0.14, duration: 0.34, gain: 0.14, type: 'sine' });
          return new Promise((r) => setTimeout(r, 640));
        }
        scheduleTone(ctx, { freq: 880, startOffset: lead, duration: 0.2, gain: 0.13, type: 'sine' });
        scheduleTone(ctx, { freq: 1174.66, startOffset: lead + 0.11, duration: 0.26, gain: 0.12, type: 'sine' });
        return new Promise((r) => setTimeout(r, 420));
      }
      if (kind === 'pet') {
        scheduleTone(ctx, { freq: 698.46, startOffset: 0.0, duration: 0.09, gain: 0.09, type: 'sine' });
        scheduleTone(ctx, { freq: 932.33, startOffset: 0.07, duration: 0.14, gain: 0.09, type: 'sine' });
        return new Promise((r) => setTimeout(r, 200));
      }
      if (kind === 'incorrect') {
        // Gentle non-harsh retry nudge (two soft warm notes)
        scheduleTone(ctx, { freq: 349.23, startOffset: 0.0, duration: 0.13, gain: 0.09, type: 'triangle' });
        scheduleTone(ctx, { freq: 293.66, startOffset: 0.11, duration: 0.18, gain: 0.09, type: 'triangle' });
        return new Promise((r) => setTimeout(r, 260));
      }
    } catch {
      // ignore Web Audio errors
    }
    return Promise.resolve();
  }

  async function loadManifest() {
    if (cachedManifest) return cachedManifest;
    if (!manifestPromise) {
      manifestPromise = (async () => {
        try {
          if (typeof fetch !== 'function') return { clips: {} };
          const res = await fetch(manifestUrl, { cache: 'no-cache' });
          if (!res.ok) return { clips: {} };
          const data = await res.json();
          cachedManifest = data && typeof data === 'object' ? data : { clips: {} };
          return cachedManifest;
        } catch {
          cachedManifest = { clips: {} };
          return cachedManifest;
        }
      })();
    }
    return manifestPromise;
  }

  function playHtmlAudioUrl(url, token) {
    return new Promise((resolve) => {
      if (token !== playSeqToken || typeof Audio === 'undefined') {
        resolve(false);
        return;
      }
      try {
        const audio = new Audio(url);
        activeHtmlAudio = audio;
        const finish = (ok) => {
          if (activeHtmlAudio === audio) activeHtmlAudio = null;
          resolve(ok);
        };
        audio.addEventListener('ended', () => finish(true), { once: true });
        audio.addEventListener('error', () => finish(false), { once: true });
        const playPromise = audio.play();
        if (playPromise && typeof playPromise.catch === 'function') {
          playPromise.catch(() => finish(false));
        }
      } catch {
        resolve(false);
      }
    });
  }

  function speakTextWebSpeech(text, token) {
    return new Promise((resolve) => {
      if (token !== playSeqToken) {
        resolve();
        return;
      }
      const clean = String(text || '').trim();
      if (!clean || typeof window === 'undefined' || !window.speechSynthesis || typeof SpeechSynthesisUtterance === 'undefined') {
        resolve();
        return;
      }
      try {
        window.speechSynthesis.cancel();
        const utter = new SpeechSynthesisUtterance(clean);
        utter.lang = 'ja-JP';
        utter.rate = 0.92;
        utter.pitch = 1.04;
        const voice = pickJapaneseVoice();
        if (voice) utter.voice = voice;
        activeUtterance = utter;

        let settled = false;
        const done = () => {
          if (settled) return;
          settled = true;
          if (activeUtterance === utter) activeUtterance = null;
          resolve();
        };
        utter.onend = done;
        utter.onerror = done;
        // Safety timeout in case headless browser never fires onend
        setTimeout(done, Math.min(8000, Math.max(1500, clean.length * 260)));
        window.speechSynthesis.speak(utter);
      } catch {
        resolve();
      }
    });
  }

  function stop() {
    playSeqToken += 1;
    if (activeHtmlAudio) {
      try {
        activeHtmlAudio.pause();
        activeHtmlAudio.currentTime = 0;
      } catch {
        // ignore
      }
      activeHtmlAudio = null;
    }
    activeUtterance = null;
    try {
      if (typeof window !== 'undefined' && window.speechSynthesis) {
        window.speechSynthesis.cancel();
      }
    } catch {
      // ignore
    }
    if (isSpeaking) {
      isSpeaking = false;
      notify();
    }
  }

  async function playClipOrSpeak(clipKey, clipUrl, fallbackText, token, manifest) {
    if (token !== playSeqToken) return;
    if (clipKey && clipUrl && manifest?.clips?.[clipKey]) {
      const played = await playHtmlAudioUrl(clipUrl, token);
      if (played || token !== playSeqToken) return;
      if (typeof onFallbackTts === 'function') {
        try {
          onFallbackTts();
        } catch {
          // ignore telemetry callback errors
        }
      }
    }
    await speakTextWebSpeech(fallbackText, token);
  }

  async function speakCardAudio(audioSpec, { force = false } = {}) {
    if (!audioSpec) return;
    if (!soundEnabled && !force) return;
    // Unlock Web Audio synchronously inside the user gesture before any async fetch
    ensureAudioContext();
    stop();
    const token = playSeqToken;
    isSpeaking = true;
    notify();

    try {
      const manifest = await loadManifest();
      if (token !== playSeqToken) return;

      if (audioSpec.masked) {
        const preKey = `${audioSpec.itemId}-reading-pre`;
        const postKey = `${audioSpec.itemId}-reading-post`;
        const hasPreClip = Boolean(audioSpec.clipUrls?.prefix && manifest?.clips?.[preKey]);
        const hasPostClip = Boolean(audioSpec.clipUrls?.suffix && manifest?.clips?.[postKey]);
        const hasPrefix = Boolean(String(audioSpec.readingPrefixKana || '').trim());
        const hasSuffix = Boolean(String(audioSpec.readingSuffixKana || '').trim());

        if (hasPreClip || hasPostClip) {
          if (hasPrefix) {
            await playClipOrSpeak(preKey, audioSpec.clipUrls?.prefix, audioSpec.readingPrefixKana, token, manifest);
          }
          if (token !== playSeqToken) return;
          await speakTextWebSpeech(READING_MASK_SPOKEN_JA, token);
          if (token !== playSeqToken) return;
          if (hasSuffix) {
            await playClipOrSpeak(postKey, audioSpec.clipUrls?.suffix, audioSpec.readingSuffixKana, token, manifest);
          }
        } else {
          const maskedText = buildMaskedReadingSpeechText(
            audioSpec.readingPrefixKana,
            audioSpec.readingSuffixKana
          );
          await speakTextWebSpeech(maskedText, token);
        }
      } else {
        const fullKey =
          audioSpec.mode === 'writing'
            ? `${audioSpec.itemId}-writing`
            : `${audioSpec.itemId}-reading-full`;
        await playClipOrSpeak(fullKey, audioSpec.clipUrls?.full, audioSpec.fullSentenceKana, token, manifest);
      }
    } finally {
      if (token === playSeqToken) {
        isSpeaking = false;
        notify();
      }
    }
  }

  function setSoundEnabled(enabled) {
    soundEnabled = Boolean(enabled);
    if (!soundEnabled) stop();
    if (safeStorage) {
      try {
        safeStorage.setItem(SOUND_PREF_KEY, soundEnabled ? '1' : '0');
      } catch {
        // ignore
      }
    }
    notify();
    return soundEnabled;
  }

  return {
    isSoundEnabled: () => soundEnabled,
    isSpeaking: () => isSpeaking,
    setSoundEnabled,
    toggleSound: () => setSoundEnabled(!soundEnabled),
    playChime,
    speakCardAudio,
    stop,
    subscribe: (fn) => {
      listeners.add(fn);
      return () => listeners.delete(fn);
    },
  };
}
