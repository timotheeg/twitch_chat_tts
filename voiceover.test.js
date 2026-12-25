import assert from 'node:assert/strict';
import { mkdtemp, readdir, rm, access } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { createVoiceover } from './voiceover.js';

function waitFor(fn, timeoutMs = 1000) {
  const start = Date.now();
  return new Promise((resolve, reject) => {
    function check() {
      if (fn()) return resolve();
      if (Date.now() - start > timeoutMs) {
        return reject(new Error('Timed out waiting for condition'));
      }
      setTimeout(check, 5);
    }
    check();
  });
}

function deferred() {
  let resolve;
  let reject;
  const promise = new Promise((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

test('plays synthesized audio in strict FIFO order and deletes temp files', async () => {
  const tmpDir = await mkdtemp(path.join(os.tmpdir(), 'twitch-tts-test-'));
  const pending = [];
  const played = [];

  try {
    const speak = createVoiceover(
      {
        chat_voice: {
          provider: 'google',
          twitch_mappings: { google: { alice: 'en-GB-Neural2-B' } },
        },
      },
      {
        tmpDir,
        pauseMs: 0,
        ttsClient: {
          synthesizeSpeech(req) {
            const d = deferred();
            pending.push({ text: req.input.text, voice: req.voice.name, ...d });
            return d.promise;
          },
        },
        async playFile(filepath) {
          await access(filepath);
          played.push(filepath);
        },
      }
    );

    speak({ username: 'alice', display_name: 'Alice', message: 'first' });
    speak({ username: 'alice', display_name: 'Alice', message: 'second' });

    assert.equal(pending.length, 2);
    assert.equal(pending[0].voice, 'en-GB-Neural2-B');

    // Finish #2 before #1 to verify playback still stays FIFO
    pending[1].resolve([{ audioContent: Buffer.from('two') }]);
    await new Promise(r => setTimeout(r, 15));
    assert.equal(played.length, 0);

    pending[0].resolve([{ audioContent: Buffer.from('one') }]);
    await waitFor(() => played.length === 2);

    assert.ok(played[0].startsWith(tmpDir));
    assert.ok(played[0].endsWith('.mp3'));
    assert.match(played[0], /-\d+\.mp3$/);
    const seq0 = Number(played[0].match(/-(\d+)\.mp3$/)[1]);
    const seq1 = Number(played[1].match(/-(\d+)\.mp3$/)[1]);
    assert.equal(seq1, seq0 + 1);

    const remaining = await readdir(tmpDir);
    assert.deepEqual(remaining, []);
  } finally {
    await rm(tmpDir, { recursive: true, force: true });
  }
});

test('skips playback cleanly on synthesis failure and continues the queue', async () => {
  const tmpDir = await mkdtemp(path.join(os.tmpdir(), 'twitch-tts-err-'));
  const played = [];
  const origError = console.error;
  console.error = () => {};

  try {
    let call = 0;
    const speak = createVoiceover(
      {
        chat_voice: {
          provider: 'google',
          twitch_mappings: { google: { alice: 'en-GB-Neural2-B' } },
        },
      },
      {
        tmpDir,
        pauseMs: 0,
        ttsClient: {
          async synthesizeSpeech() {
            if (++call === 1) throw new Error('quota exceeded');
            return [{ audioContent: Buffer.from('ok') }];
          },
        },
        async playFile(filepath) {
          played.push(filepath);
        },
      }
    );

    speak({ username: 'alice', display_name: 'Alice', message: 'boom' });
    speak({ username: 'alice', display_name: 'Alice', message: 'recover' });

    await waitFor(() => played.length === 1);
    assert.equal(await readdir(tmpDir).then(f => f.length), 0);
  } finally {
    console.error = origError;
    await rm(tmpDir, { recursive: true, force: true });
  }
});

test('filters bots and commands, replaces URLs, truncates text, and introduces new users once', async () => {
  const tmpDir = await mkdtemp(path.join(os.tmpdir(), 'twitch-tts-filter-'));
  const requests = [];
  const played = [];

  try {
    const speak = createVoiceover(
      {
        chat_voice: {
          provider: 'google',
          max_message_length: 40,
          max_queue_size: 4,
          ignored_users: ['custombot'],
          twitch_mappings: {},
          google_voices: ['en-US-Neural2-C'],
        },
      },
      {
        tmpDir,
        pauseMs: 0,
        ttsClient: {
          async synthesizeSpeech(req) {
            requests.push(req);
            return [{ audioContent: Buffer.from('audio') }];
          },
        },
        async playFile(filepath) {
          played.push(filepath);
        },
      }
    );

    speak({ username: 'Nightbot', display_name: 'Nightbot', message: 'ignored' });
    speak({ username: 'custombot', display_name: 'Bot', message: 'ignored' });
    speak({ username: 'bob', display_name: 'Bob', message: '!stats' });
    assert.equal(requests.length, 0);

    speak({
      username: 'bob',
      display_name: 'Bob',
      message: 'visit https://example.com/ and https://a.b?x=1! extra words',
    });
    speak({ username: 'bob', display_name: 'Bob', message: 'second msg' });
    speak({ username: 'bob', display_name: 'Bob', message: 'x'.repeat(60) });

    await waitFor(() => played.length === 4);

    assert.equal(
      requests[0].input.text,
      'Bob is now chatting with this voice.'
    );
    assert.equal(requests[1].input.text, 'visit a link and a link extra words');
    assert.equal(requests[2].input.text, 'second msg');
    assert.equal(requests[3].input.text.length, 40);
    assert.equal(requests[0].audioConfig.audioEncoding, 'MP3');
  } finally {
    await rm(tmpDir, { recursive: true, force: true });
  }
});

test('drops incoming messages once max_queue_size is reached', async () => {
  const tmpDir = await mkdtemp(path.join(os.tmpdir(), 'twitch-tts-cap-'));
  const pending = [];

  try {
    const speak = createVoiceover(
      {
        chat_voice: {
          provider: 'google',
          max_queue_size: 2,
          twitch_mappings: { google: { alice: 'en-GB-Neural2-B' } },
        },
      },
      {
        tmpDir,
        pauseMs: 0,
        ttsClient: {
          synthesizeSpeech(req) {
            const d = deferred();
            pending.push({ text: req.input.text, ...d });
            return d.promise;
          },
        },
        async playFile() {},
      }
    );

    speak({ username: 'alice', display_name: 'Alice', message: '1' });
    speak({ username: 'alice', display_name: 'Alice', message: '2' });
    speak({ username: 'alice', display_name: 'Alice', message: '3' });
    speak({ username: 'alice', display_name: 'Alice', message: '4' });

    assert.equal(pending.length, 3);
    assert.deepEqual(
      pending.map(p => p.text),
      ['1', '2', '3']
    );

    pending.forEach(p => p.resolve([{ audioContent: Buffer.from('ok') }]));
    await new Promise(r => setTimeout(r, 20));
  } finally {
    await rm(tmpDir, { recursive: true, force: true });
  }
});
