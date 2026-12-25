import { writeFile, unlink } from 'node:fs/promises';
import { spawn } from 'node:child_process';
import os from 'node:os';
import path from 'node:path';
import TTS from '@google-cloud/text-to-speech';

const URL_RE = /\bhttps?:\/\/\S+/g;
const DEFAULT_MAX_MESSAGE_LENGTH = 300;
const DEFAULT_MAX_QUEUE_SIZE = 20;
const DEFAULT_IGNORED_USERS = [
  'classictetrisbot',
  'nightbot',
  'streamelements',
  'moobot',
  'fossabot',
  'streamlabs',
];

export const DEFAULT_VOICES = {
  osx: [
    'Alex',
    'Fred',
    'Moira',
    'Samantha',
    'Tessa',
    'Veena',
    'Victoria',
    'Karen',
    'Daniel',
  ],
  google: [
    'en-AU-Neural2-A',
    'en-AU-Neural2-B',
    'en-AU-Neural2-C',
    'en-AU-Neural2-D',

    'en-GB-Neural2-A',
    'en-GB-Neural2-B',
    'en-GB-Neural2-C',
    'en-GB-Neural2-D',
    'en-GB-Neural2-F',

    'en-IN-Neural2-A',
    'en-IN-Neural2-B',
    'en-IN-Neural2-C',
    'en-IN-Neural2-D',

    'en-US-Neural2-A',
    'en-US-Neural2-C',
    'en-US-Neural2-D',
    'en-US-Neural2-E',
    'en-US-Neural2-F',
    'en-US-Neural2-H',
    'en-US-Neural2-I',
    'en-US-Neural2-J',
  ],
};

function shuffle(items) {
  const result = [...items];
  for (let i = result.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [result[i], result[j]] = [result[j], result[i]];
  }
  return result;
}

function log(...args) {
  console.log('voice', ...args);
}

function runCommand(cmd, args, { logStderr = false } = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(cmd, args, { stdio: ['ignore', 'ignore', 'pipe'] });
    let stderr = '';

    child.stderr.on('data', chunk => {
      const text = chunk.toString();
      stderr += text;
      if (logStderr && text.trim()) {
        console.error(text.trim());
      }
    });

    child.on('error', reject);
    child.on('close', code => {
      if (code === 0) {
        resolve();
      } else {
        const detail = stderr.trim();
        reject(
          new Error(
            `${cmd} exited with code ${code}${detail ? `: ${detail}` : ''}`
          )
        );
      }
    });
  });
}

function defaultPlayFile(filename, customPlayer) {
  if (customPlayer) {
    return runCommand(customPlayer, [filename]);
  }
  if (process.platform === 'darwin') {
    return runCommand('afplay', [filename]);
  }
  return runCommand('ffplay', [
    '-nodisp',
    '-autoexit',
    '-loglevel',
    'error',
    filename,
  ]);
}

function defaultSayOSX(voice, text) {
  return runCommand('say', ['-v', voice, text], { logStderr: true });
}

function sleep(ms) {
  return new Promise(resolve => setTimeout(resolve, ms));
}

export function createVoiceover(
  config = {},
  {
    ttsClient,
    playFile = defaultPlayFile,
    sayOSX = defaultSayOSX,
    pauseMs = 1500,
    tmpDir = os.tmpdir(),
  } = {}
) {
  const voiceConfig = config.chat_voice || {};
  const provider = voiceConfig.provider === 'osx' ? 'osx' : 'google';
  const customPlayer = voiceConfig.player || null;
  const maxMessageLength =
    voiceConfig.max_message_length ?? DEFAULT_MAX_MESSAGE_LENGTH;
  const maxQueueSize = voiceConfig.max_queue_size ?? DEFAULT_MAX_QUEUE_SIZE;

  const ignoredUsers = new Set(DEFAULT_IGNORED_USERS);
  for (const user of voiceConfig.ignored_users || []) {
    if (user) ignoredUsers.add(user.toLowerCase());
  }

  const client =
    provider === 'google'
      ? ttsClient || new TTS.TextToSpeechClient()
      : null;

  const mappings = voiceConfig.twitch_mappings || {};
  const providerMappings = new Map();
  const voiceMap = new Map();

  for (const [username, voice] of Object.entries(mappings[provider] || {})) {
    const key = username.toLowerCase();
    providerMappings.set(key, voice);
    voiceMap.set(key, voice);
  }

  const baseVoices =
    provider === 'google' &&
    Array.isArray(voiceConfig.google_voices) &&
    voiceConfig.google_voices.length > 0
      ? voiceConfig.google_voices
      : DEFAULT_VOICES[provider];

  const mappedVoiceSet = new Set(providerMappings.values());
  const unmappedVoices = baseVoices.filter(v => !mappedVoiceSet.has(v));
  // Place explicitly mapped voices last so random chatters avoid taking them early
  const orderedVoices = [...shuffle(unmappedVoices), ...mappedVoiceSet];

  const sayQueue = [];
  let voiceIndex = -1;
  let messageIndex = 0;
  let draining = false;

  function getVoice(username) {
    const key = username.toLowerCase();
    let introduced = true;

    if (!voiceMap.has(key)) {
      introduced = false;
      let voice = providerMappings.get(key);
      if (!voice) {
        voiceIndex = (voiceIndex + 1) % orderedVoices.length;
        voice = orderedVoices[voiceIndex];
      }
      voiceMap.set(key, voice);
    }

    return [introduced, voiceMap.get(key)];
  }

  async function drainOSXQueue() {
    if (draining) return;
    draining = true;

    try {
      while (sayQueue.length > 0) {
        const entry = sayQueue.shift();
        try {
          await sayOSX(entry.voice, entry.message);
          console.log(`[${entry.username}] said [${entry.message}]`);
        } catch (err) {
          console.error('OSX say failed:', err?.message || err);
        }
        if (pauseMs > 0) {
          await sleep(pauseMs);
        }
      }
    } finally {
      draining = false;
    }
  }

  async function drainGoogleQueue() {
    if (draining) return;
    draining = true;

    try {
      while (sayQueue.length > 0) {
        const synthPromise = sayQueue.shift();
        const filepath = await synthPromise;

        if (!filepath) continue;

        try {
          log('playing', filepath);
          await playFile(filepath, customPlayer);
        } catch (err) {
          console.error('Audio playback failed:', err?.message || err);
        } finally {
          await unlink(filepath).catch(() => {});
        }

        if (pauseMs > 0) {
          await sleep(pauseMs);
        }
      }
    } finally {
      draining = false;
    }
  }

  function sayGoogle(chatter, voice) {
    const filepath = path.join(
      tmpDir,
      `twitch-tts-${process.pid}-${++messageIndex}.mp3`
    );
    const request = {
      input: { text: chatter.message },
      voice: {
        languageCode: voice.split('-').slice(0, 2).join('-'),
        name: voice,
      },
      audioConfig: { audioEncoding: 'MP3' },
    };

    log('synthesizeSpeech', filepath, request);

    const synthPromise = client
      .synthesizeSpeech(request)
      .then(async ([response]) => {
        await writeFile(filepath, response.audioContent, 'binary');
        return filepath;
      })
      .catch(err => {
        console.error('TTS synthesis failed:', err?.message || err);
        return null;
      });

    sayQueue.push(synthPromise);
    drainGoogleQueue();
  }

  function sayOSXQueued(chatter, voice) {
    sayQueue.push({
      username: chatter.username,
      voice,
      message: chatter.message,
    });
    drainOSXQueue();
  }

  const enqueue = provider === 'osx' ? sayOSXQueued : sayGoogle;

  return function speak(chatter) {
    if (!chatter || !chatter.username) return;

    const username = chatter.username.toLowerCase();
    if (ignoredUsers.has(username)) return;

    const rawMessage = (chatter.message || '').trim();
    if (!rawMessage || rawMessage.startsWith('!')) return;

    if (sayQueue.length >= maxQueueSize) {
      log(`queue full (${maxQueueSize}), dropping message from ${chatter.username}`);
      return;
    }

    const cleaned = rawMessage
      .replace(URL_RE, 'a link')
      .slice(0, maxMessageLength);

    const [introduced, voice] = getVoice(chatter.username);

    if (!introduced && sayQueue.length < maxQueueSize) {
      enqueue(
        {
          ...chatter,
          message: `${chatter.display_name || chatter.username} is now chatting with this voice.`,
        },
        voice
      );
    }

    if (sayQueue.length < maxQueueSize) {
      enqueue({ ...chatter, message: cleaned }, voice);
    }
  };
}
