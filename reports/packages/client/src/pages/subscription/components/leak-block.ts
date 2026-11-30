import { LEAK_ABORT_MARKER } from '@reports/shared';

/**
 * What the leak check stopped a push for, taken out of the server's error: «source:line — what (preview)», or '' when the message
 * names none (the broad check says only how many). null when the error is not the leak check's — then it is an ordinary failure.
 */
export function leakBlockDetails(message: string): string | null {
  if (!message.startsWith(LEAK_ABORT_MARKER)) return null;

  const named = /push aborted: (.*?)\.\s+If it is a false alarm/s.exec(message);

  return named ? named[1] : '';
}
