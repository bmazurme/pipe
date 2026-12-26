import { log } from './log.js';

// Where a credential given to `login*` comes from: the argument, or — when it is `-` or missing — one line of
// standard input (nothing left in `ps` or shell history). A secret passed directly on the command line still works
// but earns a warning. A blank value is an error, so nothing is stored.
export async function readSecretArg(
  arg: string | undefined,
  readStdin: () => Promise<string>,
  warn: (message: string) => void = (message) => log.warn(message),
): Promise<string> {
  const argument = arg?.trim();

  if (argument === undefined || argument === '' || argument === '-') {
    const value = (await readStdin()).split(/\r?\n/, 1)[0].trim();

    if (!value) {
      throw new Error('No secret given: the value read from stdin is blank.');
    }

    return value;
  }

  warn(
    'Warning: the secret was passed as a command-line argument, so it is now in your shell history and visible in `ps`. ' +
      'Pass "-" instead and pipe it in (echo … | sync-cli <command> -), or omit it to be prompted.',
  );

  return argument;
}

// One line from stdin. On a terminal: a prompt on stderr and no echo while typing.
export async function readStdinLine(): Promise<string> {
  const stdin = process.stdin;

  if (stdin.isTTY) {
    process.stderr.write('Secret (input hidden): ');

    return new Promise<string>((resolve, reject) => {
      let value = '';
      const finish = (error?: Error): void => {
        stdin.setRawMode(false);
        stdin.pause();
        stdin.off('data', onData);
        process.stderr.write('\n');
        if (error) reject(error);
        else resolve(value);
      };
      const onData = (chunk: Buffer): void => {
        for (const char of chunk.toString('utf8')) {
          if (char === '\r' || char === '\n' || char === '\u0004') return finish();
          if (char === '\u0003') return finish(new Error('Cancelled.'));
          if (char === '\u007f' || char === '\b') value = value.slice(0, -1);
          else value += char;
        }
      };

      stdin.setRawMode(true);
      stdin.resume();
      stdin.on('data', onData);
    });
  }

  const chunks: Buffer[] = [];

  for await (const chunk of stdin) {
    chunks.push(Buffer.from(chunk));
    if (chunk.includes(10)) break;
  }

  return Buffer.concat(chunks).toString('utf8');
}
