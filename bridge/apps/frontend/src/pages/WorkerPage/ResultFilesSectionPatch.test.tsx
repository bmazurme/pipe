import { cleanup, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { Provider } from 'react-redux';
import { ThemeProvider } from '@gravity-ui/uikit';
import { strToU8, zipSync } from 'fflate';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { store } from '../../store';
import { ResultFilesSection } from './ResultFilesSection';

const download = vi.hoisted(() => vi.fn());

vi.mock('../../shared/lib/parcelCrypto', () => ({ triggerBlobDownload: download }));

const resultZip = () => zipSync({ 'edit.txt': strToU8('a\nnew\nb\n') });
const sourceZip = () => zipSync({ 'edit.txt': strToU8('a\nold\nb\n') });

const renderSection = (sourceFileId: number | null) =>
  render(
    <Provider store={store}>
      <ThemeProvider theme="light">
        <ResultFilesSection jobId={12} sourceFileId={sourceFileId} />
      </ThemeProvider>
    </Provider>,
  );

beforeEach(() => {
  download.mockReset();
  vi.stubGlobal(
    'fetch',
    vi.fn(async (request: Request) =>
      new URL(request.url).pathname.includes('/storage/') ? new Response(sourceZip()) : new Response(resultZip()),
    ),
  );
});

afterEach(cleanup);

describe('ResultFilesSection .patch download', () => {
  it('downloads job-<id>.patch with the modified file hunk', async () => {
    const user = userEvent.setup();
    renderSection(7);

    await user.click(screen.getByText('Файлы результата'));
    await user.click(await screen.findByText('Скачать .patch'));

    expect(download).toHaveBeenCalledTimes(1);

    const [blob, name] = download.mock.calls[0] as [Blob, string];

    expect(name).toBe('job-12.patch');
    expect(blob.type).toBe('text/x-diff');
    expect(await blob.text()).toContain('@@ -1,3 +1,3 @@\n a\n-old\n+new\n b\n');
  });

  it('has no button without a source parcel', async () => {
    const user = userEvent.setup();
    renderSection(null);

    await user.click(screen.getByText('Файлы результата'));
    expect(await screen.findByText(/edit\.txt/)).toBeTruthy();
    expect(screen.queryByText('Скачать .patch')).toBeNull();
  });
});
