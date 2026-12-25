import { parseArgs } from 'node:util';
import TTS from '@google-cloud/text-to-speech';

const HELP = `Usage: node listVoices.js [list-voices] [options]

Options:
  --lang <prefix>      Filter by language code prefix (e.g. en, en-GB)
  --filter <text>      Filter by voice name substring (e.g. Neural2, Chirp3-HD)
  --help               Show this help message

Docs: https://cloud.google.com/text-to-speech/docs/voices`;

async function listVoices({ lang, filter }) {
  const client = new TTS.TextToSpeechClient();
  const [result] = await client.listVoices({});
  const langLower = lang?.toLowerCase();
  const filterLower = filter?.toLowerCase();

  const voices = (result.voices || []).filter(voice => {
    if (
      langLower &&
      !(voice.languageCodes || []).some(code =>
        code.toLowerCase().startsWith(langLower)
      )
    ) {
      return false;
    }
    if (filterLower && !voice.name.toLowerCase().includes(filterLower)) {
      return false;
    }
    return true;
  });

  for (const voice of voices) {
    console.log(
      `${voice.name} (${voice.ssmlGender}, ${voice.naturalSampleRateHertz}Hz) [${(voice.languageCodes || []).join(', ')}]`
    );
  }
  console.log(`\n${voices.length} voice(s) matched.`);
}

async function main() {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      lang: { type: 'string' },
      filter: { type: 'string' },
      help: { type: 'boolean', short: 'h' },
    },
  });

  if (values.help || (positionals.length > 0 && positionals[0] !== 'list-voices')) {
    console.log(HELP);
    return;
  }

  await listVoices({ lang: values.lang, filter: values.filter });
}

main().catch(err => {
  console.error(err.message || err);
  process.exit(1);
});
