# twitch_chat_tts

CLI client that reads Twitch chat aloud using Google Cloud Text-to-Speech (or macOS `say`).

## Prerequisites

- Node.js 22+
- `ffplay` on Linux (part of `ffmpeg`), or built-in `afplay` on macOS

## Setup

1. Install dependencies:

   ```bash
   npm install
   ```

2. Copy `config.example.json` to `config.json` and set `twitch.channels`. Twitch chat connects anonymously read-only, so no Twitch client ID or OAuth token is needed.

3. Set up Google Cloud Text-to-Speech credentials (not needed if `chat_voice.provider` is `"osx"`):

   - Local development with Application Default Credentials:

     ```bash
     gcloud auth application-default login
     gcloud auth application-default set-quota-project YOUR_PROJECT_ID
     ```

   - Service account key file:

     ```bash
     export GOOGLE_APPLICATION_CREDENTIALS=./google_voice.json
     ```

## Usage

Start reading chat:

```bash
npm start
```

List available Google voices:

```bash
node listVoices.js --lang en --filter Neural2
node listVoices.js --lang en-US --filter Chirp3-HD
```

## Optional config keys

Under `chat_voice` in `config.json`:

- `google_voices`: array of voice names to override the default Neural2 pool (for example, Chirp 3: HD voices).
- `player`: custom audio player binary path.
- `max_message_length`: truncate spoken messages after this many characters (default `300`).
- `max_queue_size`: drop incoming messages when the queue hits this size (default `20`).
- `ignored_users`: extra lowercase Twitch usernames to skip in addition to common bots.
