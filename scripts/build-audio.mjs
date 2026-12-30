#!/usr/bin/env node
/**
 * Build-time Japanese Neural TTS Audio Pack Generator (`scripts/build-audio.mjs`).
 *
 * Synthesizes crisp static MP3 clips for all 72 Elementary Kanji curriculum items
 * (Reading full, Reading masked prefix/suffix, and Writing dictation) using
 * Google Cloud Text-to-Speech (`ja-JP-Neural2-B` default, or `Chirp 3 HD`) with
 * explicit SSML `<phoneme alphabet="yomigana">` readings derived directly from
 * our `{漢字|ふりがな}` curriculum tokens so kanji are NEVER mispronounced.
 *
 * Usage:
 *   node scripts/build-audio.mjs --dry-run
 *   GOOGLE_CLOUD_TTS_API_KEY=... node scripts/build-audio.mjs
 *   GOOGLE_CLOUD_TTS_API_KEY=... node scripts/build-audio.mjs --voice=ja-JP-Neural2-B
 */

import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { CURRICULUM_ITEMS } from '../src/data/curriculumItems.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT_DIR = path.resolve(__dirname, '..');
const AUDIO_DIR = path.join(ROOT_DIR, 'public', 'audio');
const MANIFEST_PATH = path.join(AUDIO_DIR, 'manifest.json');

const TOKEN_RE = /(\[\[\{[^|{}]+\|[^{}]+\}\]\]|\{[^|{}]+\|[^{}]+\})/g;

function escapeXml(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

/**
 * Converts a curriculum sentence annotated with `{漢字|ふりがな}` and `[[{target|よみ}]]`
 * into valid Google Cloud Japanese SSML using `<phoneme alphabet="yomigana">`.
 */
export function annotatedSentenceToSsml(rawSentence) {
  let out = '';
  let lastIdx = 0;
  let match;
  TOKEN_RE.lastIndex = 0;

  while ((match = TOKEN_RE.exec(rawSentence)) !== null) {
    if (match.index > lastIdx) {
      out += escapeXml(rawSentence.slice(lastIdx, match.index));
    }
    const raw = match[0];
    const inner = raw.startsWith('[[') ? raw.slice(3, -3) : raw.slice(1, -1);
    const sep = inner.indexOf('|');
    if (sep === -1) {
      out += escapeXml(inner);
    } else {
      const surface = inner.slice(0, sep);
      const reading = inner.slice(sep + 1);
      out += `<phoneme alphabet="yomigana" ph="${escapeXml(reading)}">${escapeXml(surface)}</phoneme>`;
    }
    lastIdx = match.index + raw.length;
  }

  if (lastIdx < rawSentence.length) {
    out += escapeXml(rawSentence.slice(lastIdx));
  }

  return `<speak>${out}</speak>`;
}

export function buildClipJobs(items = CURRICULUM_ITEMS) {
  const jobs = [];
  for (const item of items) {
    jobs.push({
      key: `${item.id}-reading-full`,
      filename: `${item.id}-reading-full.mp3`,
      ssml: annotatedSentenceToSsml(item.readingSentence),
    });

    const targetMatch = item.readingSentence.match(/\[\[\{[^|{}]+\|[^{}]+\}\]\]/);
    if (targetMatch) {
      const preRaw = item.readingSentence.slice(0, targetMatch.index).trim();
      const postRaw = item.readingSentence.slice(targetMatch.index + targetMatch[0].length).trim();
      if (preRaw) {
        jobs.push({
          key: `${item.id}-reading-pre`,
          filename: `${item.id}-reading-pre.mp3`,
          ssml: annotatedSentenceToSsml(preRaw),
        });
      }
      if (postRaw) {
        jobs.push({
          key: `${item.id}-reading-post`,
          filename: `${item.id}-reading-post.mp3`,
          ssml: annotatedSentenceToSsml(postRaw),
        });
      }
    }

    jobs.push({
      key: `${item.id}-writing`,
      filename: `${item.id}-writing.mp3`,
      ssml: annotatedSentenceToSsml(item.writingSentence),
    });
  }
  return jobs;
}

function resolveGoogleAuth() {
  if (process.env.GOOGLE_CLOUD_TTS_API_KEY) {
    return { type: 'apiKey', value: process.env.GOOGLE_CLOUD_TTS_API_KEY.trim() };
  }
  if (process.env.GOOGLE_CLOUD_TTS_ACCESS_TOKEN) {
    return { type: 'bearer', value: process.env.GOOGLE_CLOUD_TTS_ACCESS_TOKEN.trim() };
  }
  try {
    const token = execFileSync('gcloud', ['auth', 'print-access-token'], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    }).trim();
    if (token) return { type: 'bearer', value: token };
  } catch {
    // gcloud not authenticated
  }
  return null;
}

async function synthesizeGoogleCloudTts({ ssml, voiceName, speakingRate, auth }) {
  const endpoint =
    auth.type === 'apiKey'
      ? `https://texttospeech.googleapis.com/v1/text:synthesize?key=${encodeURIComponent(auth.value)}`
      : 'https://texttospeech.googleapis.com/v1/text:synthesize';

  const headers = { 'Content-Type': 'application/json; charset=utf-8' };
  if (auth.type === 'bearer') {
    headers.Authorization = `Bearer ${auth.value}`;
  }

  const res = await fetch(endpoint, {
    method: 'POST',
    headers,
    body: JSON.stringify({
      input: { ssml },
      voice: {
        languageCode: 'ja-JP',
        name: voiceName,
      },
      audioConfig: {
        audioEncoding: 'MP3',
        speakingRate,
      },
    }),
  });

  if (!res.ok) {
    const errText = await res.text();
    throw new Error(`Google Cloud TTS HTTP ${res.status}: ${errText.slice(0, 260)}`);
  }
  const data = await res.json();
  if (!data?.audioContent) {
    throw new Error('Google Cloud TTS returned empty audioContent');
  }
  return Buffer.from(data.audioContent, 'base64');
}

async function main() {
  const args = process.argv.slice(2);
  const dryRun = args.includes('--dry-run');
  const force = args.includes('--force');
  const voiceArg = args.find((a) => a.startsWith('--voice='));
  const voiceName = voiceArg ? voiceArg.split('=')[1] : 'ja-JP-Neural2-B';
  const speakingRate = 0.92;

  const jobs = buildClipJobs(CURRICULUM_ITEMS);
  console.log(`Prepared ${jobs.length} Japanese TTS clip jobs for ${CURRICULUM_ITEMS.length} curriculum items (voice: ${voiceName}).`);

  if (dryRun) {
    console.log('Sample SSML (first 3 clips):');
    for (const j of jobs.slice(0, 3)) {
      console.log(`  [${j.key}] ${j.ssml}`);
    }
    return;
  }

  const auth = resolveGoogleAuth();
  if (!auth) {
    console.error(
      'Missing Google Cloud TTS credentials. Set GOOGLE_CLOUD_TTS_API_KEY or authenticate `gcloud auth login` and re-run.'
    );
    process.exit(1);
  }

  fs.mkdirSync(AUDIO_DIR, { recursive: true });
  const manifest = {
    engine: 'google-cloud-tts',
    voice: voiceName,
    speakingRate,
    generatedAt: new Date().toISOString(),
    clips: {},
  };

  let generated = 0;
  let skipped = 0;
  for (const job of jobs) {
    const outPath = path.join(AUDIO_DIR, job.filename);
    if (!force && fs.existsSync(outPath) && fs.statSync(outPath).size > 200) {
      manifest.clips[job.key] = `/audio/${job.filename}`;
      skipped += 1;
      continue;
    }
    const mp3 = await synthesizeGoogleCloudTts({
      ssml: job.ssml,
      voiceName,
      speakingRate,
      auth,
    });
    fs.writeFileSync(outPath, mp3);
    manifest.clips[job.key] = `/audio/${job.filename}`;
    generated += 1;
    if (generated % 20 === 0) {
      console.log(`Synthesized ${generated}/${jobs.length} clips…`);
    }
  }

  fs.writeFileSync(MANIFEST_PATH, `${JSON.stringify(manifest, null, 2)}\n`, 'utf8');
  console.log(`Done! Generated ${generated} new MP3s (${skipped} cached). Manifest written to ${MANIFEST_PATH}.`);
}

const isDirect = process.argv[1] && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url));
if (isDirect) {
  main().catch((err) => {
    console.error(err);
    process.exit(1);
  });
}
