import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { Provider } from 'react-redux';
import { MemoryRouter } from 'react-router-dom';
import { ThemeProvider } from '@gravity-ui/uikit';
import { generateKeyPair, encryptBuffer } from '@pipe/protocol/encryption';

import { WorkerPage } from './WorkerPage';
import { store } from '../../store';
import { storageApi, vpnApi, workerApi } from '../../store/api';
import { uploadWithProgress } from '../StoragePage/uploadWithProgress';

vi.mock('../StoragePage/uploadWithProgress', () => ({
  uploadWithProgress: vi.fn(),
}));

const JOBS = [
  {
    id: 1,
    sourceFileId: 10,
    resultFileId: null,
    model: 'gpt',
    status: 'running',
    logs: 'starting up\n',
    errorMessage: null,
    workerName: 'worker-host-1',
    claimedAt: '2026-09-30T10:00:00.000Z',
    startedAt: '2026-09-30T10:00:05.000Z',
    finishedAt: null,
    createdAt: '2026-09-30T09:59:00.000Z',
    updatedAt: '2026-09-30T10:00:05.000Z',
  },
  {
    id: 2,
    sourceFileId: 11,
    resultFileId: 20,
    model: 'sonnet',
    status: 'succeeded',
    logs: 'done\n',
    errorMessage: null,
    workerName: 'worker-host-1',
    claimedAt: '2026-09-30T08:00:00.000Z',
    startedAt: '2026-09-30T08:00:05.000Z',
    finishedAt: '2026-09-30T08:05:00.000Z',
    createdAt: '2026-09-30T07:59:00.000Z',
    updatedAt: '2026-09-30T08:05:00.000Z',
  },
];

const FILES = [
  { id: 10, originalName: '402-6.subscription.zip', mimeType: 'application/zip', size: 1024, createdAt: '2026-09-30T09:00:00.000Z' },
  { id: 11, originalName: '402-7.subscription.zip', mimeType: 'application/zip', size: 2048, createdAt: '2026-09-30T08:00:00.000Z' },
  { id: 12, originalName: '402-8.subscription.zip.enc', mimeType: 'application/zip', size: 4096, createdAt: '2026-09-30T07:00:00.000Z', channel: 'issue', taskKey: '402:8', direction: 'outbound' },
];

const VPN_CONNECTIONS = [
  { id: 1, name: 'primary', serverAddress: '203.0.113.5', isActive: true, createdAt: '2026-09-30T07:00:00.000Z' },
  { id: 2, name: 'backup', serverAddress: '203.0.113.6', isActive: false, createdAt: '2026-09-30T08:00:00.000Z' },
];

const CLAUDE_CREDENTIALS = [
  { id: 1, name: 'personal', createdAt: '2026-09-30T07:00:00.000Z' },
  { id: 2, name: 'work', createdAt: '2026-09-30T08:00:00.000Z' },
];

function renderPage(path = '/') {
  return render(
    <Provider store={store}>
      <ThemeProvider theme="light">
        <MemoryRouter initialEntries={[path]}>
          <WorkerPage />
        </MemoryRouter>
      </ThemeProvider>
    </Provider>,
  );
}

function jsonResponse(body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status: 200,
    headers: { 'content-type': 'application/json' },
  });
}

beforeEach(() => {
  // The form remembers the last chosen model in localStorage — without
  // clearing it, a test that picks a model would pre-select it for the next.
  try {
    localStorage.removeItem('worker.lastModel');
  } catch {
    // Storage unavailable — nothing was remembered either.
  }

  // RTK Query caches per store instance — without resetting it, a later
  // test mounting the same query (listFiles/listJobs) would just see
  // whatever an earlier test already cached instead of hitting its own
  // fresh mock.
  store.dispatch(storageApi.util.resetApiState());
  store.dispatch(workerApi.util.resetApiState());
  store.dispatch(vpnApi.util.resetApiState());

  vi.stubGlobal(
    'fetch',
    vi.fn(async (request: Request) => {
      const url = request.url;

      if (url.includes('/worker/jobs/1')) return jsonResponse(JOBS[0]);
      if (url.includes('/worker/jobs/2')) return jsonResponse(JOBS[1]);
      if (url.includes('/worker/jobs')) return jsonResponse(JOBS);
      if (url.endsWith('/worker/status')) return jsonResponse({ isUp: false, workers: [] });
      if (url.includes('/storage')) return jsonResponse(FILES);
      if (url.endsWith('/vpn/connections')) return jsonResponse(VPN_CONNECTIONS);

      return jsonResponse([]);
    }),
  );
});

describe('WorkerPage', () => {
  it('shows the active VPN connection and activates another one on selection', async () => {
    const user = userEvent.setup();
    let activatedId: number | undefined;

    vi.stubGlobal(
      'fetch',
      vi.fn(async (request: Request) => {
        const url = request.url;
        if (url.endsWith('/vpn/connections')) return jsonResponse(VPN_CONNECTIONS);
        if (url.endsWith('/vpn/connections/2/activate') && request.method === 'POST') {
          activatedId = 2;
          return new Response(null, { status: 204 });
        }
        if (url.includes('/worker/jobs')) return jsonResponse(JOBS);
        if (url.includes('/storage')) return jsonResponse(FILES);
        return jsonResponse([]);
      }),
    );

    renderPage('/?tab=keys');
    await screen.findByText('primary');

    expect(screen.getByText('primary')).toBeTruthy();

    await user.click(screen.getByText('primary'));
    await user.click(await screen.findByText('backup'));

    await waitFor(() => expect(activatedId).toBe(2));
  });

  it('stores a provider API key in bridge — no environment variable, no redeploy', async () => {
    const user = userEvent.setup();
    let createdBody: unknown;

    vi.stubGlobal(
      'fetch',
      vi.fn(async (request: Request) => {
        const url = request.url;
        if (url.endsWith('/worker/provider-credentials') && request.method === 'POST') {
          createdBody = JSON.parse(await request.clone().text());
          return jsonResponse({ id: 1, provider: 'deepseek', name: 'work', keyHint: '…1234', baseUrl: null, model: null, createdAt: '2026-10-14T00:00:00.000Z' });
        }
        if (url.endsWith('/vpn/connections')) return jsonResponse(VPN_CONNECTIONS);
        if (url.includes('/worker/jobs')) return jsonResponse(JOBS);
        return jsonResponse([]);
      }),
    );

    renderPage('/?tab=keys');

    await user.type(await screen.findByPlaceholderText('Название ключа (например, рабочий)'), 'work');
    await user.type(screen.getByPlaceholderText('API-ключ'), 'sk-proj-test-1234');
    await user.click(screen.getByRole('button', { name: 'Добавить ключ' }));

    await waitFor(() => expect(createdBody).toEqual({ provider: 'deepseek', name: 'work', apiKey: 'sk-proj-test-1234' }));
  });

  it('lists stored provider keys by a hint only, and deletes one', async () => {
    const user = userEvent.setup();
    let deletedId: number | undefined;

    vi.stubGlobal(
      'fetch',
      vi.fn(async (request: Request) => {
        const url = request.url;
        if (url.endsWith('/worker/provider-credentials')) {
          return jsonResponse([
            { id: 4, provider: 'deepseek', name: 'team', keyHint: '…9f2a', baseUrl: 'https://gw.example/v1', model: null, createdAt: '2026-10-14T00:00:00.000Z' },
          ]);
        }
        if (url.includes('/worker/provider-credentials/') && request.method === 'DELETE') {
          deletedId = Number(url.split('/').pop());
          return new Response(null, { status: 204 });
        }
        if (url.endsWith('/vpn/connections')) return jsonResponse(VPN_CONNECTIONS);
        if (url.includes('/worker/jobs')) return jsonResponse(JOBS);
        return jsonResponse([]);
      }),
    );

    renderPage('/?tab=keys');

    expect(await screen.findByText(/DeepSeek · team/)).toBeTruthy();
    expect(screen.getByText(/…9f2a/)).toBeTruthy();
    expect(screen.getByText(/gw\.example/)).toBeTruthy();

    await user.click(screen.getByLabelText('Удалить ключ: team'));
    await user.click(await screen.findByRole('button', { name: 'Удалить' }));

    await waitFor(() => expect(deletedId).toBe(4));
  });

  it('lists Claude credentials and deletes one', async () => {
    const user = userEvent.setup();
    let deletedId: number | undefined;

    vi.stubGlobal(
      'fetch',
      vi.fn(async (request: Request) => {
        const url = request.url;
        if (url.endsWith('/vpn/connections')) return jsonResponse(VPN_CONNECTIONS);
        if (url.endsWith('/worker/claude-credentials')) return jsonResponse(CLAUDE_CREDENTIALS);
        if (url.includes('/worker/claude-credentials/') && request.method === 'DELETE') {
          deletedId = Number(url.split('/').pop());
          return new Response(null, { status: 204 });
        }
        if (url.includes('/worker/jobs')) return jsonResponse(JOBS);
        if (url.includes('/storage')) return jsonResponse(FILES);
        return jsonResponse([]);
      }),
    );

    renderPage('/?tab=keys');
    await screen.findByText('personal');
    expect(screen.getByText('work')).toBeTruthy();

    await user.click(screen.getByLabelText('Удалить токен: personal'));
    await user.click(await screen.findByRole('button', { name: 'Удалить' }));

    await waitFor(() => expect(deletedId).toBe(1));
  });

  it('adds a Claude credential', async () => {
    const user = userEvent.setup();
    let createdBody: unknown;

    vi.stubGlobal(
      'fetch',
      vi.fn(async (request: Request) => {
        const url = request.url;
        if (url.endsWith('/vpn/connections')) return jsonResponse(VPN_CONNECTIONS);
        if (url.endsWith('/worker/claude-credentials') && request.method === 'POST') {
          createdBody = JSON.parse(await request.clone().text());
          return jsonResponse({ id: 3, name: createdBody && (createdBody as { name: string }).name, createdAt: '2026-10-03T00:00:00.000Z' });
        }
        if (url.endsWith('/worker/claude-credentials')) return jsonResponse([]);
        if (url.includes('/worker/jobs')) return jsonResponse(JOBS);
        if (url.includes('/storage')) return jsonResponse(FILES);
        return jsonResponse([]);
      }),
    );

    renderPage('/?tab=keys');

    await user.type(await screen.findByPlaceholderText('Название (например, личный)'), 'personal');
    await user.type(screen.getByPlaceholderText('claude token'), 'sk-ant-oat-test');
    await user.click(screen.getByText('Добавить'));

    await waitFor(() =>
      expect(createdBody).toEqual({ name: 'personal', token: 'sk-ant-oat-test' }),
    );
  });

  it('defaults to the first Claude credential and sends it when creating a Sonnet job', async () => {
    const user = userEvent.setup();
    let createJobBody: unknown;

    vi.stubGlobal(
      'fetch',
      vi.fn(async (request: Request) => {
        const url = request.url;
        const method = request.method;
        if (url.endsWith('/vpn/connections')) return jsonResponse(VPN_CONNECTIONS);
        if (url.endsWith('/worker/claude-credentials')) return jsonResponse(CLAUDE_CREDENTIALS);
        if (url.includes('/worker/jobs') && method === 'POST') {
          createJobBody = JSON.parse(await request.clone().text());
          return jsonResponse({ ...JOBS[1], id: 3 });
        }
        if (url.includes('/worker/jobs')) return jsonResponse(JOBS);
        if (url.includes('/storage')) return jsonResponse(FILES);
        return jsonResponse([]);
      }),
    );

    renderPage();
    await screen.findByText('Задача #1');

    await user.click(screen.getByText('Посылка'));
    await user.click(await screen.findByText('402-6.subscription.zip'));

    await user.click(screen.getByText('Модель'));
    await user.click(await screen.findByText('Claude Sonnet'));

    await user.click(screen.getByText('Запустить'));

    await waitFor(() =>
      expect(createJobBody).toEqual({ sourceFileId: 10, model: 'sonnet', claudeCredentialId: 1 }),
    );
  });

  describe('the worker summary strip', () => {
    const stubWorkers = (workers: unknown[]) =>
      vi.stubGlobal(
        'fetch',
        vi.fn(async (request: Request) => {
          const url = request.url;
          if (url.endsWith('/workers')) return jsonResponse(workers);
          if (url.includes('/worker/jobs')) return jsonResponse(JOBS);
          if (url.includes('/storage')) return jsonResponse(FILES);
          if (url.endsWith('/vpn/connections')) return jsonResponse(VPN_CONNECTIONS);
          return jsonResponse([]);
        }),
      );
    const fleetWorker = (over: Record<string, unknown>) => ({
      id: 1,
      name: 'green',
      kind: 'managed',
      state: 'idle',
      enabled: true,
      lastSeenAt: new Date().toISOString(),
      activeJobs: 0,
      hostname: 'box',
      version: '1.0.0',
      models: null,
      pollIntervalSec: 10,
      jobTimeoutSec: 1800,
      proxyUrl: null,
    proxyHasCredentials: false,
      chatEnabled: true,
      jobsEnabled: true,
      keyPrefix: 'brw_AAAAAAAA',
      enrollmentPending: false,
      enrollmentExpiresAt: null,
      createdAt: '2026-10-14T00:00:00.000Z',
      ...over,
    });

    it('says no worker has been added yet', async () => {
      stubWorkers([]);
      renderPage();

      expect(await screen.findByText('Не добавлены')).toBeTruthy();
    });

    it('counts the workers that are connected and how many are free', async () => {
      stubWorkers([
        fleetWorker({ id: 1, state: 'idle' }),
        fleetWorker({ id: 2, name: 'blue', state: 'busy', activeJobs: 1 }),
        fleetWorker({ id: 3, name: 'red', state: 'offline' }),
      ]);
      renderPage();

      expect(await screen.findByText('На связи: 2 из 3')).toBeTruthy();
      expect(screen.getByText(/свободно: 1/)).toBeTruthy();
      expect(screen.getByText(/заняты: 1/)).toBeTruthy();
    });

    it('shows them as not answering when none is connected', async () => {
      stubWorkers([fleetWorker({ state: 'offline' })]);
      renderPage();

      expect(await screen.findByText('Не отвечают')).toBeTruthy();
    });

    it('mentions paused workers and the ones waiting to be connected', async () => {
      stubWorkers([
        fleetWorker({ id: 1 }),
        fleetWorker({ id: 2, name: 'napper', state: 'paused', enabled: false }),
        fleetWorker({ id: 3, name: 'new', state: 'pending', lastSeenAt: null }),
      ]);
      renderPage();

      expect(await screen.findByText(/на паузе: 1/)).toBeTruthy();
      expect(screen.getByText(/ждут подключения: 1/)).toBeTruthy();
    });
  });

  it('shows the task state as idle when there are no jobs at all', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async (request: Request) => {
        const url = request.url;
        if (url.includes('/worker/jobs')) return jsonResponse([]);
        if (url.endsWith('/worker/status')) return jsonResponse({ isUp: false, workers: [] });
        if (url.includes('/storage')) return jsonResponse(FILES);
        if (url.endsWith('/vpn/connections')) return jsonResponse(VPN_CONNECTIONS);
        return jsonResponse([]);
      }),
    );

    renderPage();
    expect(await screen.findByText('Свободен')).toBeTruthy();
  });

  it('shows the task state as running when the most recent job is still active', async () => {
    const mostRecentFirst = [JOBS[0], JOBS[1]]; // running first — deriveTaskState reads jobs[0] as "most recent"
    vi.stubGlobal(
      'fetch',
      vi.fn(async (request: Request) => {
        const url = request.url;
        if (url.includes('/worker/jobs')) return jsonResponse(mostRecentFirst);
        if (url.endsWith('/worker/status')) return jsonResponse({ isUp: false, workers: [] });
        if (url.includes('/storage')) return jsonResponse(FILES);
        if (url.endsWith('/vpn/connections')) return jsonResponse(VPN_CONNECTIONS);
        return jsonResponse([]);
      }),
    );

    renderPage();
    expect(await screen.findByText('Выполняется задача')).toBeTruthy();
  });

  it('shows the task state as done when the most recent job succeeded', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async (request: Request) => {
        const url = request.url;
        if (url.includes('/worker/jobs')) return jsonResponse([JOBS[1]]);
        if (url.endsWith('/worker/status')) return jsonResponse({ isUp: false, workers: [] });
        if (url.includes('/storage')) return jsonResponse(FILES);
        if (url.endsWith('/vpn/connections')) return jsonResponse(VPN_CONNECTIONS);
        return jsonResponse([]);
      }),
    );

    renderPage();
    expect(await screen.findByText('Выполнено')).toBeTruthy();
  });

  it('shows the task state as error when the most recent job failed', async () => {
    const failedJob = { ...JOBS[1], id: 3, status: 'failed', errorMessage: 'boom' };
    vi.stubGlobal(
      'fetch',
      vi.fn(async (request: Request) => {
        const url = request.url;
        if (url.includes('/worker/jobs')) return jsonResponse([failedJob]);
        if (url.endsWith('/worker/status')) return jsonResponse({ isUp: false, workers: [] });
        if (url.includes('/storage')) return jsonResponse(FILES);
        if (url.endsWith('/vpn/connections')) return jsonResponse(VPN_CONNECTIONS);
        return jsonResponse([]);
      }),
    );

    renderPage();
    await screen.findByText('Задача #3');
    // Anchored for the same reason as the "lists jobs" test above — the job
    // row's own Label text is "Ошибка" too, so this just confirms the status
    // card's badge (not the job row) renders, via getAllByText's count.
    expect(screen.getAllByText('Ошибка')).toHaveLength(2);
  });

  it('lists jobs with their model and status', async () => {
    renderPage();

    await screen.findByText('Задача #1');
    expect(screen.getByText('Задача #2')).toBeTruthy();
    // The status card's own "Выполняется задача" badge also matches a loose
    // /Выполняется/ regex — anchored to the job row's own "…"-suffixed text
    // (see isActive's '…' append) so this only matches job #1's own label.
    expect(screen.getByText(/^Выполняется…$/)).toBeTruthy();
    expect(screen.getByText('Готово')).toBeTruthy();
  });

  it('offers encrypted parcels in the picker, marked as locked', async () => {
    const user = userEvent.setup();
    renderPage();

    await screen.findByText('Задача #1');

    await user.click(screen.getByText('Посылка'));
    expect(await screen.findByText(/🔒 402-8\.subscription\.zip\.enc/)).toBeTruthy();
  });

  it('shows the empty-storage message only when there are no files at all', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async (request: Request) => {
        const url = request.url;
        if (url.includes('/worker/jobs')) return jsonResponse([]);
        if (url.includes('/storage')) return jsonResponse([]);
        return jsonResponse([]);
      }),
    );

    renderPage();

    expect(await screen.findByText(/В Storage нет посылок/)).toBeTruthy();
  });

  it('requires a decrypt key before an encrypted parcel can be submitted', async () => {
    const user = userEvent.setup();
    renderPage();

    await screen.findByText('Задача #1');

    await user.click(screen.getByText('Посылка'));
    await user.click(await screen.findByText(/🔒 402-8\.subscription\.zip\.enc/));

    expect(await screen.findByPlaceholderText('-----BEGIN PRIVATE KEY-----')).toBeTruthy();
    expect(screen.getByText('Запустить').closest('button')).toBeDisabled();
  });

  // RSA-4096 keygen + a real Web Crypto RSA-OAEP decrypt genuinely takes a
  // few seconds — this is the one test actually exercising that, not a
  // hang. 15s was enough locally but timed out on a slower CI runner; 30s
  // gives real headroom without masking an actual hang.
  it('decrypts an encrypted parcel client-side, re-uploads it, and creates the job against the new file', { timeout: 30000 }, async () => {
    const user = userEvent.setup();
    const { publicKey, privateKey } = generateKeyPair();
    const plaintext = Buffer.from('decrypted parcel bytes', 'utf-8');
    const envelope = encryptBuffer(plaintext, publicKey);

    vi.mocked(uploadWithProgress).mockResolvedValue({
      id: 99,
      originalName: '402-8.subscription.zip',
      mimeType: 'application/zip',
      size: plaintext.length,
      createdAt: '2026-09-30T07:00:00.000Z',
    });

    let createJobBody: unknown;

    vi.stubGlobal(
      'fetch',
      vi.fn(async (request: Request) => {
        const url = request.url;
        const method = request.method;

        if (url.includes('/worker/jobs') && method === 'POST') {
          createJobBody = JSON.parse(await request.clone().text());
          return jsonResponse({ ...JOBS[0], id: 3, sourceFileId: 99 });
        }
        if (url.includes('/worker/jobs')) return jsonResponse(JOBS);
        if (url.endsWith('/storage/12/peek')) {
          return new Response(new Uint8Array(envelope), { status: 200 });
        }
        if (url.includes('/storage')) return jsonResponse(FILES);

        return jsonResponse([]);
      }),
    );

    renderPage();
    await screen.findByText('Задача #1');

    await user.click(screen.getByText('Посылка'));
    await user.click(await screen.findByText(/🔒 402-8\.subscription\.zip\.enc/));

    await user.click(await screen.findByPlaceholderText('-----BEGIN PRIVATE KEY-----'));
    await user.paste(privateKey);

    await user.click(screen.getByText('Модель'));
    await user.click(await screen.findByText('GPT'));

    await user.click(screen.getByText('Запустить'));

    await waitFor(() => expect(uploadWithProgress).toHaveBeenCalledTimes(1));
    const [uploadedBlob, uploadedName] = vi.mocked(uploadWithProgress).mock.calls[0];
    expect(uploadedName).toBe('402-8.subscription.zip');
    expect(Buffer.from(await (uploadedBlob as Blob).arrayBuffer())).toEqual(plaintext);

    // The re-upload keeps the parcel's task address, or the result could not be found by reports / sync afterwards.
    expect(vi.mocked(uploadWithProgress).mock.calls[0][4]).toEqual({ channel: 'issue', taskKey: '402:8', direction: 'outbound' });

    // The result is to come back encrypted for the same key pair: the public half derived from the pasted private key.
    await waitFor(() => expect(createJobBody).toEqual({ sourceFileId: 99, model: 'gpt', resultPublicKey: expect.any(String) }));
    expect((createJobBody as { resultPublicKey: string }).resultPublicKey.trim()).toBe(publicKey.trim());
  });

  it('leaves the result unencrypted when "Зашифровать результат" is switched off', { timeout: 30000 }, async () => {
    const user = userEvent.setup();
    const { publicKey, privateKey } = generateKeyPair();
    vi.mocked(uploadWithProgress).mockResolvedValue({
      id: 99,
      originalName: '402-8.subscription.zip',
      mimeType: 'application/zip',
      size: 3,
      createdAt: '2026-09-30T07:00:00.000Z',
    });

    let createJobBody: unknown;

    vi.stubGlobal(
      'fetch',
      vi.fn(async (request: Request) => {
        const url = request.url;
        if (url.includes('/worker/jobs') && request.method === 'POST') {
          createJobBody = JSON.parse(await request.clone().text());
          return jsonResponse({ ...JOBS[0], id: 3, sourceFileId: 99 });
        }
        if (url.includes('/worker/jobs')) return jsonResponse(JOBS);
        if (url.endsWith('/storage/12/peek')) return new Response(new Uint8Array(encryptBuffer(Buffer.from('abc'), publicKey)), { status: 200 });
        if (url.includes('/storage')) return jsonResponse(FILES);

        return jsonResponse([]);
      }),
    );

    renderPage();
    await screen.findByText('Задача #1');
    await user.click(screen.getByText('Посылка'));
    await user.click(await screen.findByText(/🔒 402-8\.subscription\.zip\.enc/));
    await user.click(await screen.findByPlaceholderText('-----BEGIN PRIVATE KEY-----'));
    await user.paste(privateKey);
    await user.click(screen.getByLabelText(/Зашифровать результат для отправки обратно/));
    await user.click(screen.getByText('Модель'));
    await user.click(await screen.findByText('GPT'));
    await user.click(screen.getByText('Запустить'));

    await waitFor(() => expect(createJobBody).toEqual({ sourceFileId: 99, model: 'gpt' }));
  });

  it('opens a job detail dialog with its logs on click', async () => {
    const user = userEvent.setup();
    renderPage();

    await user.click(await screen.findByText('Задача #1'));

    expect(await screen.findByText('starting up')).toBeTruthy();
    // Named in the stage line and in the worker field of the summary.
    expect(within(screen.getByRole('dialog')).getAllByText(/worker-host-1/).length).toBeGreaterThan(0);
  });

  it('offers a download action for a succeeded job but not a running one', async () => {
    const user = userEvent.setup();
    renderPage();

    await user.click(await screen.findByText('Задача #1'));
    await screen.findByText('starting up');
    expect(screen.queryByRole('button', { name: /Скачать результат/ })).toBeNull();

    await user.click(screen.getByText('Закрыть'));
    await waitFor(() => expect(screen.queryByText('starting up')).toBeNull());

    await user.click(screen.getByText('Задача #2'));
    expect(await screen.findByRole('button', { name: /Скачать результат/ })).toBeTruthy();
  });

  it('does not offer delete while a job is running, but does once it has succeeded', async () => {
    const user = userEvent.setup();
    renderPage();

    await user.click(await screen.findByText('Задача #1'));
    await screen.findByText('starting up');
    expect(screen.queryByRole('button', { name: /Удалить/ })).toBeNull();

    await user.click(screen.getByText('Закрыть'));
    await waitFor(() => expect(screen.queryByText('starting up')).toBeNull());

    await user.click(screen.getByText('Задача #2'));
    expect(await screen.findByRole('button', { name: /Удалить/ })).toBeTruthy();
  });
});

describe('WorkerPage — remembered model', () => {
  // The test below stubs localStorage globally — undo it so later tests see the real one.
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('pre-selects the model chosen for the previous job', async () => {
    vi.stubGlobal('localStorage', {
      getItem: (key: string) => (key === 'worker.lastModel' ? 'qwen' : null),
      setItem: () => {},
      removeItem: () => {},
    });
    renderPage();

    await screen.findByText('Задача #1');

    expect(screen.getAllByText('Qwen').length).toBeGreaterThan(0);
  });
});

describe('WorkerPage — long job history and form hints', () => {
  it('shows the 8 newest jobs and reveals the rest on demand', async () => {
    const user = userEvent.setup();
    const many = Array.from({ length: 11 }, (_, i) => ({
      ...JOBS[0],
      id: 100 - i,
      status: 'succeeded',
    }));

    vi.stubGlobal(
      'fetch',
      vi.fn(async (request: Request) => {
        const url = request.url;
        if (url.endsWith('/worker/status')) return jsonResponse({ isUp: true, workers: [] });
        if (url.includes('/worker/jobs')) return jsonResponse(many);
        return jsonResponse([]);
      }),
    );
    renderPage();

    await screen.findByText('Задача #100');
    expect(screen.getAllByText(/^Задача #\d+$/)).toHaveLength(8);
    expect(screen.queryByText('Задача #90')).toBeNull();

    await user.click(screen.getByRole('button', { name: 'Показать ещё 3' }));

    expect(screen.getAllByText(/^Задача #\d+$/)).toHaveLength(11);
    expect(screen.queryByRole('button', { name: /Показать ещё/ })).toBeNull();
  });

  it('tells the user what is still missing before a job can be started', async () => {
    renderPage();

    await screen.findByText('Задача #1');

    expect(screen.getByText('Выберите посылку и модель, чтобы запустить задачу.')).toBeTruthy();
  });

  it('summarises active jobs in the status strip', async () => {
    renderPage();

    expect(await screen.findByText('в работе: 1')).toBeTruthy();
  });
});

describe('WorkerPage — stopping a job', () => {
  function stubJobs(jobs: unknown[], onCancel?: (body: unknown) => void) {
    vi.stubGlobal(
      'fetch',
      vi.fn(async (request: Request) => {
        const url = request.url;
        if (url.endsWith('/worker/jobs/1/cancel') && request.method === 'POST') {
          onCancel?.(await request.json());
          return jsonResponse({ ...JOBS[0], cancelRequestedAt: new Date().toISOString() });
        }
        if (url.endsWith('/worker/status')) return jsonResponse({ isUp: true, workers: [] });
        if (url.includes('/worker/jobs')) return jsonResponse(jobs);
        return jsonResponse([]);
      }),
    );
  }

  it('asks for confirmation, then sends the stop request for a running job', async () => {
    const user = userEvent.setup();
    let body: unknown;
    stubJobs([JOBS[0]], (sent) => {
      body = sent;
    });
    renderPage();

    await screen.findByText('Задача #1');
    await user.click(screen.getByRole('button', { name: 'Остановить: задача #1' }));

    expect(await screen.findByText('Остановить задачу #1?')).toBeTruthy();
    expect(body).toBeUndefined(); // nothing sent before confirming

    await user.click(screen.getByRole('button', { name: 'Остановить' }));

    await waitFor(() => expect(body).toEqual({ force: false }));
  });

  it('does not stop anything when the confirmation is declined', async () => {
    const user = userEvent.setup();
    let body: unknown;
    stubJobs([JOBS[0]], (sent) => {
      body = sent;
    });
    renderPage();

    await screen.findByText('Задача #1');
    await user.click(screen.getByRole('button', { name: 'Остановить: задача #1' }));
    await user.click(await screen.findByRole('button', { name: 'Не останавливать' }));

    expect(body).toBeUndefined();
  });

  it('shows "stopping" for a requested stop and withholds force for the first 30 seconds', async () => {
    stubJobs([{ ...JOBS[0], cancelRequestedAt: new Date().toISOString() }]);
    renderPage();

    expect(await screen.findByText('Останавливается…')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Останавливается…: задача #1' })).toBeDisabled();
  });

  it('offers a forced stop once the worker has not confirmed for over 30 seconds', async () => {
    stubJobs([{ ...JOBS[0], cancelRequestedAt: new Date(Date.now() - 60_000).toISOString() }]);
    renderPage();

    const button = await screen.findByRole('button', { name: 'Остановить принудительно: задача #1' });

    expect(button).toBeEnabled();
  });

  it('offers no stop button for a finished job and labels a cancelled one', async () => {
    stubJobs([{ ...JOBS[0], status: 'cancelled', finishedAt: '2026-09-30T10:05:00.000Z' }]);
    renderPage();

    expect(await screen.findByText('Остановлена')).toBeTruthy();
    expect(screen.queryByRole('button', { name: /Остановить/ })).toBeNull();
    // A stopped job leaves the worker free.
    expect(screen.getByText('Свободен')).toBeTruthy();
  });
});

describe('WorkerPage — polling a running job’s logs', () => {
  it('fetches only the new log output on the next poll and shows both chunks', async () => {
    const jobRequests: string[] = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (request: Request) => {
        const url = request.url;
        if (url.includes('/worker/jobs/1')) {
          jobRequests.push(url);
          // 'starting up\n' is 12 characters long.
          if (url.includes('logsFrom=12')) return jsonResponse({ ...JOBS[0], logs: 'second chunk\n', logsLength: 25 });
          if (url.includes('logsFrom=')) return jsonResponse({ ...JOBS[0], logs: '', logsLength: 25 });
          return jsonResponse(JOBS[0]);
        }
        if (url.endsWith('/worker/status')) return jsonResponse({ isUp: true, workers: [] });
        if (url.includes('/worker/jobs')) return jsonResponse(JOBS);
        return jsonResponse([]);
      }),
    );
    const user = userEvent.setup();
    renderPage();

    await user.click(await screen.findByText('Задача #1'));
    await screen.findByText('starting up');

    // The next poll comes JOB_POLL_INTERVAL_MS (3 s) later.
    const logs = await screen.findByText(/second chunk/, {}, { timeout: 5000 });

    expect(logs.textContent).toBe('starting up\nsecond chunk\n');
    expect(jobRequests[0]).not.toContain('logsFrom');
    expect(jobRequests[1]).toContain('logsFrom=12');
    // The whole log was fetched once — every later poll asked only for what was new.
    expect(jobRequests.filter((url) => !url.includes('logsFrom='))).toHaveLength(1);
  }, 10_000);
});

