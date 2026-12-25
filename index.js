import { readFile } from 'node:fs/promises';
import { ChatClient } from '@twurple/chat';
import { createVoiceover } from './voiceover.js';

function isSpam(msg) {
  if (/bigfollows\s*\.\s*com/i.test(msg)) return true;

  return /become famous/i.test(msg) && /buy/i.test(msg);
}

function normalizeChannel(channel) {
  return (channel || '').replace(/^#/, '').toLowerCase();
}

async function loadConfig() {
  const configUrl = new URL('./config.json', import.meta.url);
  try {
    return JSON.parse(await readFile(configUrl, 'utf8'));
  } catch (err) {
    if (err?.code === 'ENOENT') {
      throw new Error(
        'Missing config.json. Copy config.example.json to config.json and set twitch.channels.'
      );
    }
    throw err;
  }
}

async function twitch() {
  const config = await loadConfig();
  const channels = config.twitch?.channels;

  if (!Array.isArray(channels) || channels.length === 0) {
    throw new Error('config.json must define a non-empty twitch.channels array.');
  }

  const speak = createVoiceover(config);

  console.log('TWITCH: connecting anonymously to', channels);

  const chatClient = new ChatClient({ channels });
  const pendingCommunityGifts = new Map();

  chatClient.onConnect(() => {
    console.log('TWITCH: connected');
  });

  chatClient.onDisconnect((manually, reason) => {
    if (!manually) {
      console.warn('TWITCH: disconnected:', reason?.message || reason);
    }
  });

  chatClient.onJoinFailure((channel, reason) => {
    console.warn(`TWITCH: failed to join ${channel}: ${reason}`);
  });

  chatClient.onMessage((channel, user, message, msg) => {
    console.log('TWITCH', channel, user, message);

    if (isSpam(message)) return;

    speak({
      user,
      username: user,
      display_name: msg?.userInfo?.displayName || user,
      message: message || '',
    });
  });

  chatClient.onAction((channel, user, message, msg) => {
    console.log('TWITCH ACTION', channel, user, message);

    if (isSpam(message)) return;

    speak({
      user,
      username: user,
      display_name: msg?.userInfo?.displayName || user,
      message: message || '',
    });
  });

  chatClient.onSub((channel, user, subInfo) => {
    const ch = normalizeChannel(channel);
    const subscriber = subInfo?.displayName || user;

    speak({
      user: ch,
      username: ch,
      display_name: ch,
      message: `Thanks to ${subscriber} for subscribing to the channel!`,
    });
  });

  chatClient.onResub((channel, user, subInfo) => {
    const ch = normalizeChannel(channel);
    const subscriber = subInfo?.displayName || user;
    const months = subInfo?.months || 1;
    const noun = months === 1 ? 'month' : 'months';

    speak({
      user: ch,
      username: ch,
      display_name: ch,
      message: `Thanks to ${subscriber} for subscribing to the channel for a total of ${months} ${noun}!`,
    });
  });

  chatClient.onCommunitySub((channel, _user, subInfo) => {
    const ch = normalizeChannel(channel);
    const gifterKey = `${ch}:${(subInfo?.gifter || 'anonymous').toLowerCase()}`;
    const gifter = subInfo?.gifterDisplayName || 'An anonymous gifter';
    const count = subInfo?.count || 1;
    const noun = count === 1 ? 'sub' : 'subs';

    // Suppress the per-recipient onSubGift events that immediately follow a gift bomb
    pendingCommunityGifts.set(
      gifterKey,
      (pendingCommunityGifts.get(gifterKey) || 0) + count
    );

    speak({
      user: ch,
      username: ch,
      display_name: ch,
      message: `${gifter} gifted ${count} ${noun} to the community!`,
    });
  });

  chatClient.onSubGift((channel, user, subInfo) => {
    const ch = normalizeChannel(channel);
    const gifterKey = `${ch}:${(subInfo?.gifter || 'anonymous').toLowerCase()}`;
    const remaining = pendingCommunityGifts.get(gifterKey) || 0;

    if (remaining > 0) {
      if (remaining === 1) {
        pendingCommunityGifts.delete(gifterKey);
      } else {
        pendingCommunityGifts.set(gifterKey, remaining - 1);
      }
      return;
    }

    const gifter = subInfo?.gifterDisplayName || subInfo?.gifter || 'Someone';
    const recipient = subInfo?.displayName || user;

    speak({
      user: ch,
      username: ch,
      display_name: ch,
      message: `Thanks to ${gifter} for gifting a subscription to ${recipient}!`,
    });
  });

  chatClient.onRaid((channel, _user, raidInfo) => {
    const ch = normalizeChannel(channel);

    speak({
      user: ch,
      username: ch,
      display_name: raidInfo.displayName,
      message: `Woohoo! ${raidInfo.displayName} is raiding with a party of ${raidInfo.viewerCount}. Thanks for the raid ${raidInfo.displayName}!`,
    });
  });

  await chatClient.connect();
}

twitch().catch(err => {
  console.error(err.message || err);
  process.exit(1);
});
