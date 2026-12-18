import { describe, expect, it } from 'vitest';

import type { DashboardBoardMetrics, DashboardChannels, DashboardCloud, DashboardDeploy, DashboardNas, DashboardRehearsal, DashboardRestoreDrill, DashboardRouter, DashboardUps, RotationView } from '../../store/api';
import { type AttentionInput, buildAttention, summarize } from './dashboardAttention';

const calm: AttentionInput = { vpnDown: false, vpnListError: false, nodesError: false, nodesDown: [], backupIssue: false, boards: [], nas: [], ups: [], router: [], lastDeploy: null };

const board = (host: string, status: DashboardBoardMetrics['status'], reasons: string[] = []): DashboardBoardMetrics => ({ host, at: '2026-10-30T12:00:00Z', status, reasons, data: {}, series: [] });
const nas = (status: DashboardNas['status'], reasons: string[] = []): DashboardNas => ({ host: 'MyCloudEX2Ultra', reportedAt: '2026-10-30T12:00:00Z', status, reasons, data: { uptimeSec: 1, backup: { snapshots: 1, bytes: 1 }, raid: { summary: '', degraded: false, syncing: false }, volume: { totalBytes: 1, usedBytes: 1 }, disks: [] } });
const cloud = (status: DashboardCloud['status'], reasons: string[] = []): DashboardCloud => ({ host: 'yc-vm', reportedAt: '2026-11-11T12:00:00Z', status, reasons, data: { uptimeSec: 1, cpus: 2, load5: 0.1, memory: { totalMb: 1, availableMb: 1, swapTotalMb: 1, swapUsedMb: 0 }, disk: { totalBytes: 1, usedBytes: 1 }, services: [], probes: [] } });
const ups = (status: DashboardUps['status'], reasons: string[] = []): DashboardUps => ({ host: 'ubuntu-blue', reportedAt: '2026-11-02T12:00:00Z', status, reasons, onBattery: status === 'bad', data: { status: 'OL CHRG', chargePct: 100 } });
const router = (status: DashboardRouter['status'], reasons: string[] = []): DashboardRouter => ({ host: 'asus', reportedAt: '2026-11-03T12:00:00Z', status, reasons, data: { reachable: true, sshOk: true }, reboot: null });
const deploy = (result: DashboardDeploy['result'], prNumbers: number[] = []): DashboardDeploy => ({ sha: '9781a0d'.padEnd(40, 'a'), previousSha: null, result, site: 'pi', detail: null, prNumbers, at: '2026-10-30T12:00:00Z' });

const drill = (status: DashboardRestoreDrill['status'], reasons: string[] = []): DashboardRestoreDrill => ({ status, reasons, lastAt: null, lastOkAt: null, backupAgeHours: null, restoreSeconds: null, nextDueAt: null, counts: {}, recent: [] });

const rehearsal = (status: DashboardRehearsal['status'], reasons: string[] = []): DashboardRehearsal => ({ status, reasons, lastAt: null, lastOkAt: null, direction: null, failed: [], nextDueAt: null, recent: [] });

const rotation = (...items: [string, 'ok' | 'warn' | 'bad', string[]][]): RotationView => ({
  status: 'warn',
  items: items.map(([key, status, reasons]) => ({ key: key as RotationView['items'][number]['key'], label: key.toUpperCase(), effect: '', intervalDays: 365, lastRotatedAt: null, dueAt: null, daysLeft: null, status, reasons })),
  keyCopies: { verified: 0, status: 'ok', reasons: [], copies: [] },
});

describe('a source other than the main dump', () => {
  it('is its own item, named, with its own level', () => {
    const items = buildAttention({
      ...calm,
      restoreDrill: { ...drill('ok'), sources: [{ source: 'vm', status: 'bad', reasons: ['Восстановление не проверялось 40 дн', 'ещё'], lastAt: null, lastOkAt: null, backupAgeHours: null, restoreSeconds: null, nextDueAt: null }] },
    });

    expect(items).toEqual([{ id: 'restore-drill:vm', level: 'bad', text: 'Восстановление «vm»: Восстановление не проверялось 40 дн (и ещё 1)' }]);
  });
});

describe('buildAttention', () => {
  it('names a rehearsal of the move that was refused or is late, and stays quiet when it is fine', () => {
    expect(buildAttention({ ...calm, rehearsal: rehearsal('ok') })).toEqual([]);
    expect(buildAttention({ ...calm, rehearsal: null })).toEqual([]);
    expect(buildAttention({ ...calm, rehearsal: rehearsal('bad', ['плановый переезд: REFUSED: x', 'второе']) })).toEqual([
      { id: 'rehearsal', level: 'bad', text: 'Репетиция переезда: плановый переезд: REFUSED: x (и ещё 1)' },
    ]);
    expect(buildAttention({ ...calm, rehearsal: rehearsal('warn', ['Репетиция опаздывает']) })).toEqual([{ id: 'rehearsal', level: 'warn', text: 'Репетиция переезда: Репетиция опаздывает' }]);
  });

  it('names each key that is late or unverified, and stays quiet about the ones that are fine', () => {
    expect(buildAttention({ ...calm, rotation: rotation(['jwt', 'ok', [] ]) })).toEqual([]);
    expect(buildAttention({ ...calm, rotation: null })).toEqual([]);
    expect(buildAttention({ ...calm, rotation: rotation(['jwt', 'ok', []], ['enc-key', 'bad', ['Смена просрочена на 5 дн', 'второе']], ['age-key', 'warn', ['Проверенных копий ключа 1']]) }).map((item) => [item.id, item.level, item.text])).toEqual([
      ['rotation:enc-key', 'bad', 'Ключи: ENC-KEY — Смена просрочена на 5 дн (и ещё 1)'],
      ['rotation:age-key', 'warn', 'Ключи: AGE-KEY — Проверенных копий ключа 1'],
    ]);
  });

  it('names a restore drill that is late or failed, and stays quiet when it is fine', () => {
    expect(buildAttention({ ...calm, restoreDrill: drill('ok') })).toEqual([]);
    expect(buildAttention({ ...calm, restoreDrill: { ...drill('ok'), sources: [{ source: 'nas', status: 'ok', reasons: [], lastAt: null, lastOkAt: null, backupAgeHours: null, restoreSeconds: null, nextDueAt: null }] } })).toEqual([]);
    expect(buildAttention({ ...calm, restoreDrill: null })).toEqual([]);
    expect(buildAttention({ ...calm, restoreDrill: drill('bad', ['Восстановление не проверялось 36 дн', 'второе']) })).toEqual([
      { id: 'restore-drill', level: 'bad', text: 'Восстановление бэкапа: Восстановление не проверялось 36 дн (и ещё 1)' },
    ]);
  });

  it('is empty when everything is fine', () => {
    expect(buildAttention({ ...calm, boards: [board('ubuntu-red', 'ok')], nas: [nas('ok')], ups: [ups('ok')], router: [router('ok')], lastDeploy: deploy('deployed') })).toEqual([]);
  });

  it('names what is wrong in each tile, the worst first', () => {
    const items = buildAttention({
      ...calm,
      vpnDown: true,
      nodesDown: ['red'],
      backupIssue: true,
      boards: [board('ubuntu-blue', 'warn', ['Процессор 66 °C']), board('ubuntu-green', 'bad', ['Нет данных 12 мин — плата выключена', 'второе'])],
      nas: [nas('warn', ['Копия бэкапа устарела: 27 ч'])],
      ups: [ups('bad', ['Питание пропало, ИБП работает от батареи', 'Батарея почти разряжена'])],
      router: [router('warn', ['Задержка до внешнего адреса 240 мс'])],
      lastDeploy: deploy('rolled_back', [41, 42]),
    });

    expect(items.map((item) => [item.level, item.text])).toEqual([
      ['bad', 'VPN: нет связи с активным подключением'],
      ['bad', 'Узлы не в строю: red'],
      ['bad', 'Бэкап: нет свежей копии базы'],
      ['bad', 'Плата green: Нет данных 12 мин — плата выключена (и ещё 1)'],
      ['bad', 'ИБП: Питание пропало, ИБП работает от батареи (и ещё 1)'],
      ['bad', 'Релиз 9781a0d (#41, #42) откатился — автоматика на паузе'],
      ['warn', 'Плата blue: Процессор 66 °C'],
      ['warn', 'NAS: Копия бэкапа устарела: 27 ч'],
      ['warn', 'Роутер: Задержка до внешнего адреса 240 мс'],
    ]);
  });

  it('names the cloud VM, with its worst reason first and how many more there are', () => {
    const items = buildAttention({ ...calm, cloud: [cloud('bad', ['Порт 5432 открыт в интернет', 'Swarm'])] });

    expect(items).toEqual([{ id: 'cloud:yc-vm', level: 'bad', text: 'Облако yc-vm: Порт 5432 открыт в интернет (и ещё 1)' }]);
    expect(buildAttention({ ...calm, cloud: [cloud('ok')] })).toEqual([]);
    expect(buildAttention({ ...calm })).toEqual([]);
  });

  it('names the first thing that drifted and how many more there are; says nothing when nothing did', () => {
    const drift = (status: 'ok' | 'warn' | 'bad', items: Array<{ id: string; level: 'bad' | 'warn'; subject: string; text: string }>) => ({ status, items });

    expect(buildAttention({ ...calm, drift: drift('bad', [{ id: 'a', level: 'bad', subject: 'ubuntu-red', text: 'контейнер воркера не запущен' }, { id: 'b', level: 'warn', subject: 'x', text: 'y' }]) })).toEqual([
      { id: 'drift', level: 'bad', text: 'Дрейф: red — контейнер воркера не запущен (и ещё 1)' },
    ]);
    expect(buildAttention({ ...calm, drift: drift('ok', []) })).toEqual([]);
    expect(buildAttention({ ...calm, drift: null })).toEqual([]);
  });

  it('says when the bridge got noisy today, and who is noisiest; says nothing within the budget or merely over it', () => {
    const budget = (sent: number, verdict: 'ok' | 'over' | 'noisy') => ({
      target: 5,
      noisy: 15,
      today: { day: '2026-10-08', sent, urgent: 0, deduped: 0, grouped: 0, quiet: 0, verdict, top: [{ kind: '🔴 Задача #N: не удалось открыть PR', attempts: 9 }] },
      days: [],
    });

    expect(buildAttention({ ...calm, alerts: budget(16, 'noisy') })).toEqual([
      { id: 'alerts', level: 'warn', text: 'Тревоги: сегодня 16 сообщений при цели ≤ 5 — шумит «🔴 Задача #N: не удалось открыть PR»' },
    ]);
    expect(buildAttention({ ...calm, alerts: budget(7, 'over') })).toEqual([]);
    expect(buildAttention({ ...calm, alerts: budget(2, 'ok') })).toEqual([]);
    expect(buildAttention({ ...calm, alerts: null })).toEqual([]);
  });

  it('names the channels, with the first reason and how many more there are; says nothing when they are fine or unknown', () => {
    const channels = (status: DashboardChannels['status'], reasons: string[]): DashboardChannels => ({ status, reasons, channels: [], vantages: [] });

    expect(buildAttention({ ...calm, channels: channels('bad', ['Ни один канал не доходит ни из одной точки', 'x']) })).toEqual([
      { id: 'channels', level: 'bad', text: 'Каналы: Ни один канал не доходит ни из одной точки (и ещё 1)' },
    ]);
    expect(buildAttention({ ...calm, channels: channels('warn', ['Остался один живой канал: a']) })[0]).toMatchObject({ level: 'warn' });
    expect(buildAttention({ ...calm, channels: channels('ok', []) })).toEqual([]);
    expect(buildAttention({ ...calm, channels: null })).toEqual([]);
  });

  it('says a release that never came up did not come up, and ignores a release that went out', () => {
    expect(buildAttention({ ...calm, lastDeploy: deploy('failed') })[0].text).toContain('не поднялся');
    expect(buildAttention({ ...calm, lastDeploy: deploy('deployed') })).toEqual([]);
  });

  it('reports a failed load of the cluster state instead of an empty list of nodes', () => {
    expect(buildAttention({ ...calm, nodesError: true }).map((item) => item.text)).toEqual(['Узлы: не удалось получить состояние кластера']);
  });
});

describe('summarize', () => {
  it('counts problems before remarks, and is calm when there are none', () => {
    expect(summarize([])).toEqual({ label: 'Всё в порядке', theme: 'success' });
    expect(summarize([{ id: 'a', level: 'warn', text: '' }])).toEqual({ label: 'Замечаний: 1', theme: 'warning' });
    expect(
      summarize([
        { id: 'a', level: 'warn', text: '' },
        { id: 'b', level: 'bad', text: '' },
        { id: 'c', level: 'bad', text: '' },
      ]),
    ).toEqual({ label: 'Проблем: 2', theme: 'danger' });
  });
});
