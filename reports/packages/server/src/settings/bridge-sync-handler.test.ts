import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Request, Response } from 'express';

import { handlePullSettingsFromBridge, handlePushSettingsToBridge } from './bridge-sync-handler';
import { sealBundle } from './bundle-crypto';
import { applySettingsBundle } from './bundle';

const bundle = {
  version: 1,
  exportedAt: 'now',
  settings: { privateToken: 'glpat-real', bridgeApiUrl: 'https://bridge.example', bridgeApiKey: 'k' },
  subscriptionConfig: { dictionary: { 'Real Corp': 'ALPHA' }, encryption: { privateKey: '-----BEGIN PRIVATE KEY-----' } },
};

vi.mock('./props', () => ({
  getSettings: vi.fn(() => ({ bridgeApiUrl: 'https://bridge.example', bridgeApiKey: 'k' })),
}));
vi.mock('./bundle', () => ({
  buildSettingsBundle: vi.fn(() => bundle),
  applySettingsBundle: vi.fn(() => ({ skippedYears: [] })),
}));

const fakeRes = () => {
  const chunks: string[] = [];
  const res = { setHeader: vi.fn(), write: vi.fn((c: string) => chunks.push(c)), end: vi.fn() };

  return { res: res as unknown as Response, output: () => JSON.parse(chunks.join('').trim()) };
};

const pass = 'a long enough passphrase';

describe('bridge settings sync encryption', () => {
  beforeEach(() => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    vi.mocked(applySettingsBundle).mockClear();
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('pushes a payload without secrets', async () => {
    const fetchMock = vi.fn(async () => new Response(JSON.stringify({ updatedAt: 'now' }), { status: 200 }));
    vi.stubGlobal('fetch', fetchMock);
    const { res, output } = fakeRes();

    await handlePushSettingsToBridge({ body: { passphrase: pass } } as Request, res);

    expect(output().type).toBe('message');
    const sent = JSON.parse(String((fetchMock.mock.calls[0] as unknown as [string, RequestInit])[1].body)).payload as string;

    for (const secret of ['glpat-real', 'Real Corp', 'PRIVATE KEY']) {
      expect(sent).not.toContain(secret);
    }
  });

  it('requires a long enough passphrase', async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);
    const { res, output } = fakeRes();

    await handlePushSettingsToBridge({ body: { passphrase: 'short' } } as Request, res);

    expect(output().type).toBe('error');
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('pulls a sealed payload, and writes nothing on a wrong passphrase', async () => {
    const payload = sealBundle(JSON.stringify(bundle), pass);
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ updatedAt: 'n', payload }), { status: 200 })));

    const bad = fakeRes();
    await handlePullSettingsFromBridge({ body: { passphrase: 'wrong passphrase!!' } } as Request, bad.res);
    expect(bad.output()).toEqual({ type: 'error', data: 'неверная парольная фраза' });
    expect(applySettingsBundle).not.toHaveBeenCalled();

    const good = fakeRes();
    await handlePullSettingsFromBridge({ body: { passphrase: pass } } as Request, good.res);
    expect(good.output().type).toBe('message');
    expect(applySettingsBundle).toHaveBeenCalledWith(bundle);
  });

  it('still pulls a legacy plaintext payload, with a warning', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ updatedAt: 'n', payload: JSON.stringify(bundle) }), { status: 200 })));
    const { res, output } = fakeRes();

    await handlePullSettingsFromBridge({ body: {} } as Request, res);

    expect(output().data.warning).toContain('заново');
    expect(applySettingsBundle).toHaveBeenCalledWith(bundle);
  });
});
