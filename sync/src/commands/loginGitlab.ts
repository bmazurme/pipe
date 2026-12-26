import { saveGitlabToken } from '../credentials.js';
import { log } from '../log.js';
import { readSecretArg, readStdinLine } from '../secretInput.js';

export async function loginGitlabCommand(token?: string): Promise<void> {
  saveGitlabToken(await readSecretArg(token, readStdinLine));
  log.info('Saved GitLab personal access token, used by push-issue to read issue title/description.');
}
