import { saveApiKey } from '../credentials.js';
import { log } from '../log.js';
import { readSecretArg, readStdinLine } from '../secretInput.js';

export async function loginApiKeyCommand(apiKey?: string): Promise<void> {
  saveApiKey(await readSecretArg(apiKey, readStdinLine));
  log.info(
    'Saved. sync-cli will use this API key directly instead of the refresh-token dance ' +
      '(mint one from bridge\'s Profile page → API keys).',
  );
}
