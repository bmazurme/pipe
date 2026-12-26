import { saveRefreshToken } from '../credentials.js';
import { log } from '../log.js';
import { readSecretArg, readStdinLine } from '../secretInput.js';

export async function loginCommand(refreshToken?: string): Promise<void> {
  saveRefreshToken(await readSecretArg(refreshToken, readStdinLine));
  log.info('Saved. sync-cli will keep rotating this token on its own after each command.');
}
