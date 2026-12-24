import type { Request, Response } from 'express';
import type { SettingsBundleType } from '@reports/shared';

import { getSettings } from './props';
import { buildSettingsBundle, applySettingsBundle } from './bundle';
import { bridgeErrorMessage, bridgeFetch } from '../utils/bridge-fetch';
import { MIN_PASSPHRASE_LENGTH, isSealedBundle, openBundle, sealBundle } from './bundle-crypto';
import { withStream } from '../utils/stream';

interface BridgeBackupResponse {
  updatedAt: string;
  payload: string;
}

export async function handlePushSettingsToBridge(req: Request, res: Response) {
  await withStream(res, 'Push settings to bridge', async () => {
    const { bridgeApiUrl, bridgeApiKey } = getSettings();

    if (!bridgeApiUrl || !bridgeApiKey) {
      throw new Error('Интеграция с bridge не настроена: укажите адрес и ключ на странице Settings');
    }

    const passphrase = (req.body as { passphrase?: unknown } | undefined)?.passphrase;

    if (typeof passphrase !== 'string' || passphrase.length < MIN_PASSPHRASE_LENGTH) {
      throw new Error(`Парольная фраза обязательна (не короче ${MIN_PASSPHRASE_LENGTH} символов)`);
    }

    const payload = sealBundle(JSON.stringify(buildSettingsBundle()), passphrase);

    const response = await bridgeFetch('/api/v1/reports-settings', {
      method: 'PUT',
      apiKey: bridgeApiKey,
      bridgeUrl: bridgeApiUrl,
      json: { payload },
    });

    if (!response.ok) {
      throw new Error(await bridgeErrorMessage(response));
    }

    const data = (await response.json()) as { updatedAt: string };

    return data;
  });
}

export async function handlePullSettingsFromBridge(req: Request, res: Response) {
  await withStream(res, 'Pull settings from bridge', async () => {
    const body = req.body as { bridgeApiUrl?: string; bridgeApiKey?: string; passphrase?: string };
    const stored = getSettings();
    const bridgeApiUrl = body?.bridgeApiUrl || stored.bridgeApiUrl;
    const bridgeApiKey = body?.bridgeApiKey || stored.bridgeApiKey;

    if (!bridgeApiUrl || !bridgeApiKey) {
      throw new Error('Укажите адрес и API-ключ bridge');
    }

    const response = await bridgeFetch('/api/v1/reports-settings/payload', { apiKey: bridgeApiKey, bridgeUrl: bridgeApiUrl });

    if (response.status === 404) {
      throw new Error('На bridge ещё нет сохранённых настроек');
    }

    if (!response.ok) {
      throw new Error(await bridgeErrorMessage(response));
    }

    const { payload } = (await response.json()) as BridgeBackupResponse;
    let parsed: unknown;

    try {
      parsed = JSON.parse(payload);
    } catch {
      throw new Error('Повреждённые данные бэкапа');
    }

    let bundle: SettingsBundleType;
    let warning: string | undefined;

    if (isSealedBundle(parsed)) {
      if (!body?.passphrase) {
        throw new Error('Укажите парольную фразу бэкапа');
      }

      bundle = JSON.parse(openBundle(payload, body.passphrase)) as SettingsBundleType;
    } else if (parsed && typeof parsed === 'object' && 'version' in parsed && 'settings' in parsed) {
      bundle = parsed as SettingsBundleType;
      warning = 'Бэкап на bridge хранится в открытом виде — отправьте настройки на bridge заново, чтобы зашифровать их';
    } else {
      throw new Error('Данные на bridge не похожи на бэкап настроек reports');
    }

    const { skippedYears } = applySettingsBundle(bundle);

    return warning ? { skippedYears, warning } : { skippedYears };
  });
}
