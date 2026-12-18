import type { DashboardBoardMetrics, DashboardChannels, DashboardCloud, DashboardDeploy, DashboardNas, DashboardRehearsal, DashboardRestoreDrill, DashboardRouter, DashboardUps, DriftView, NotifyBudget, RotationView } from '../../store/api';

// What the Dashboard header says in one line, and the list under it: everything on the page that is not fine, from every tile - so the
// answer to "is anything wrong?" does not need scrolling through them. Pure; the page feeds it what its queries returned.

export type AttentionLevel = 'bad' | 'warn';

export interface AttentionItem {
  id: string;
  level: AttentionLevel;
  text: string;
}

export interface AttentionInput {
  vpnDown: boolean;
  vpnListError: boolean;
  nodesError: boolean;
  /** Swarm nodes that are not ready, by label. */
  nodesDown: string[];
  backupIssue: boolean;
  /** R7: how the last restore of a backup went; null until the answer is in. */
  restoreDrill?: DashboardRestoreDrill | null;
  rehearsal?: DashboardRehearsal | null;
  /** S11: the rotation calendar and the backup key's copies; null until the answer is in. */
  rotation?: RotationView | null;
  boards: DashboardBoardMetrics[];
  cloud?: DashboardCloud[];
  channels?: DashboardChannels | null;
  /** What has drifted or fails quietly (worker containers that restart, old images, failed updates). */
  drift?: DriftView | null;
  /** How many messages the bridge sent today against the budget (R6). */
  alerts?: NotifyBudget | null;
  nas: DashboardNas[];
  ups: DashboardUps[];
  router: DashboardRouter[];
  /** The newest report of the deploying board, if any. */
  lastDeploy: DashboardDeploy | null;
}

const shortHost = (host: string) => host.replace(/^ubuntu-/, '');

export function buildAttention(input: AttentionInput): AttentionItem[] {
  const items: AttentionItem[] = [];

  if (input.vpnDown) items.push({ id: 'vpn', level: 'bad', text: 'VPN: нет связи с активным подключением' });
  if (input.vpnListError) items.push({ id: 'vpn-list', level: 'bad', text: 'VPN: не удалось загрузить список подключений' });
  if (input.nodesError) items.push({ id: 'nodes', level: 'bad', text: 'Узлы: не удалось получить состояние кластера' });
  else if (input.nodesDown.length > 0) items.push({ id: 'nodes', level: 'bad', text: `Узлы не в строю: ${input.nodesDown.join(', ')}` });
  if (input.backupIssue) items.push({ id: 'backup', level: 'bad', text: 'Бэкап: нет свежей копии базы' });

  if (input.restoreDrill && input.restoreDrill.status !== 'ok') {
    const { reasons } = input.restoreDrill;

    items.push({ id: 'restore-drill', level: input.restoreDrill.status, text: `Восстановление бэкапа: ${reasons[0] ?? 'есть замечания'}${reasons.length > 1 ? ` (и ещё ${reasons.length - 1})` : ''}` });
  }

  for (const source of input.restoreDrill?.sources ?? []) {
    if (source.status === 'ok') continue;

    items.push({ id: `restore-drill:${source.source}`, level: source.status, text: `Восстановление «${source.source}»: ${source.reasons[0] ?? 'есть замечания'}${source.reasons.length > 1 ? ` (и ещё ${source.reasons.length - 1})` : ''}` });
  }

  if (input.rehearsal && input.rehearsal.status !== 'ok') {
    const { reasons } = input.rehearsal;

    items.push({ id: 'rehearsal', level: input.rehearsal.status, text: `Репетиция переезда: ${reasons[0] ?? 'есть замечания'}${reasons.length > 1 ? ` (и ещё ${reasons.length - 1})` : ''}` });
  }

  for (const item of input.rotation?.items ?? []) {
    if (item.status === 'ok') continue;

    items.push({ id: `rotation:${item.key}`, level: item.status, text: `Ключи: ${item.label} — ${item.reasons[0] ?? 'есть замечания'}${item.reasons.length > 1 ? ` (и ещё ${item.reasons.length - 1})` : ''}` });
  }

  for (const board of input.boards) {
    if (board.status === 'ok') continue;

    items.push({ id: `board:${board.host}`, level: board.status, text: `Плата ${shortHost(board.host)}: ${board.reasons[0] ?? 'есть замечания'}${board.reasons.length > 1 ? ` (и ещё ${board.reasons.length - 1})` : ''}` });
  }

  for (const cloud of input.cloud ?? []) {
    if (cloud.status === 'ok') continue;

    items.push({ id: `cloud:${cloud.host}`, level: cloud.status, text: `Облако ${cloud.host}: ${cloud.reasons[0] ?? 'есть замечания'}${cloud.reasons.length > 1 ? ` (и ещё ${cloud.reasons.length - 1})` : ''}` });
  }

  if (input.channels && input.channels.status !== 'ok') {
    const { reasons } = input.channels;

    items.push({ id: 'channels', level: input.channels.status, text: `Каналы: ${reasons[0] ?? 'есть замечания'}${reasons.length > 1 ? ` (и ещё ${reasons.length - 1})` : ''}` });
  }

  if (input.drift && input.drift.items.length > 0) {
    const [first, ...rest] = input.drift.items;

    items.push({ id: 'drift', level: input.drift.status === 'bad' ? 'bad' : 'warn', text: `Дрейф: ${shortHost(first.subject)} — ${first.text}${rest.length > 0 ? ` (и ещё ${rest.length})` : ''}` });
  }

  if (input.alerts && input.alerts.today.verdict === 'noisy') {
    items.push({ id: 'alerts', level: 'warn', text: `Тревоги: сегодня ${input.alerts.today.sent} сообщений при цели ≤ ${input.alerts.target} — шумит «${input.alerts.today.top[0]?.kind ?? '…'}»` });
  }

  for (const nas of input.nas) {
    if (nas.status === 'ok') continue;

    items.push({ id: `nas:${nas.host}`, level: nas.status, text: `NAS: ${nas.reasons[0] ?? 'есть замечания'}${nas.reasons.length > 1 ? ` (и ещё ${nas.reasons.length - 1})` : ''}` });
  }

  for (const ups of input.ups) {
    if (ups.status === 'ok') continue;

    items.push({ id: `ups:${ups.host}`, level: ups.status, text: `ИБП: ${ups.reasons[0] ?? 'есть замечания'}${ups.reasons.length > 1 ? ` (и ещё ${ups.reasons.length - 1})` : ''}` });
  }

  for (const router of input.router) {
    if (router.status === 'ok') continue;

    items.push({ id: `router:${router.host}`, level: router.status, text: `Роутер: ${router.reasons[0] ?? 'есть замечания'}${router.reasons.length > 1 ? ` (и ещё ${router.reasons.length - 1})` : ''}` });
  }

  if (input.lastDeploy && input.lastDeploy.result !== 'deployed') {
    const prs = input.lastDeploy.prNumbers.length ? ` (${input.lastDeploy.prNumbers.map((pr) => `#${pr}`).join(', ')})` : '';

    items.push({
      id: 'release',
      level: 'bad',
      text: `Релиз ${input.lastDeploy.sha.slice(0, 7)}${prs} ${input.lastDeploy.result === 'rolled_back' ? 'откатился' : 'не поднялся'} — автоматика на паузе`,
    });
  }

  // The worst first.
  return items.sort((a, b) => (a.level === b.level ? 0 : a.level === 'bad' ? -1 : 1));
}

export function summarize(items: AttentionItem[]): { label: string; theme: 'success' | 'warning' | 'danger' } {
  const bad = items.filter((item) => item.level === 'bad').length;
  const warn = items.length - bad;

  if (bad > 0) return { label: `Проблем: ${bad}`, theme: 'danger' };
  if (warn > 0) return { label: `Замечаний: ${warn}`, theme: 'warning' };

  return { label: 'Всё в порядке', theme: 'success' };
}
