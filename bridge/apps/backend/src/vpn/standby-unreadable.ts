// Texts of the «a VPN connection cannot be read» alert — kept apart from the service so the wording is tested on its own.

// An address in an error text may carry the provider's token in its path: never in a message.
export function withoutAddresses(text: string): string {
  return text.replace(/https?:\/\/\S+/gi, '<адрес>');
}

// The reason arrives as «VPN «gru»: подписка не ответила…» — the name is already in the message's first words.
export function cleanReason(text: string): string {
  return withoutAddresses(text).replace(/^VPN «[^»]*»:\s*/, '');
}

function hours(ms: number): string {
  const h = Math.max(1, Math.round(ms / 3_600_000));

  return `${h} ч`;
}

export function unreadableMessage(
  name: string,
  role: 'standby' | 'other',
  reason: string,
  silentMs: number,
): string {
  const lines = [
    `⚠️ VPN «${name}» не читается уже ${hours(silentMs)}: ${cleanReason(reason)}`,
    '',
    role === 'standby'
      ? 'Пока активное подключение живо, трафик идёт как обычно. Но это резерв: если активное упадёт, пул останется без запасного канала.'
      : 'Пока активное подключение живо, трафик идёт как обычно, но этот источник каналов пуст.',
    '',
    'ЧТО СДЕЛАТЬ:',
    '1. Откройте адрес подписки в браузере или в VPN-клиенте на телефоне (не с сервера bridge).',
    '2. Не открывается нигде — подписка закончилась или у провайдера авария: продлите её или добавьте другое подключение (VPN → добавить, включите «Резерв»).',
    '3. Открывается у вас, но не из bridge — провайдер не пускает адрес сервера bridge: добавьте подписку другого провайдера, а эту оставьте.',
    `4. После исправления на странице VPN нажмите «Проверить» у «${name}» — сообщение «снова читается» придёт само.`,
    '5. Ничего менять не нужно, если вы знаете про сбой: VPN_ALERTS=off выключает эти сообщения.',
  ];

  return lines.join('\n');
}

export function readableAgainMessage(name: string): string {
  return `✅ VPN «${name}» снова читается.\n\nЧТО СДЕЛАТЬ: ничего.`;
}
