import {
  cleanReason,
  readableAgainMessage,
  unreadableMessage,
  withoutAddresses,
} from './standby-unreadable';

describe('standby-unreadable texts', () => {
  it('never lets an address (it carries the provider token) into a message', () => {
    expect(withoutAddresses('failed https://p.example/sub/SECRET123 now')).toBe(
      'failed <адрес> now',
    );

    const text = unreadableMessage(
      'gru',
      'standby',
      'GET https://p.example/sub/SECRET123 failed',
      3_600_000,
    );

    expect(text).not.toContain('SECRET123');
    expect(text).not.toContain('p.example');
  });

  it("drops the connection's name from the front of the reason — it is already in the first words", () => {
    expect(cleanReason('VPN «gru»: подписка не ответила за 10000 мс')).toBe(
      'подписка не ответила за 10000 мс',
    );
  });

  it('carries the name, the time, what is at stake and a «ЧТО СДЕЛАТЬ» block with the page to press', () => {
    const text = unreadableMessage(
      'gru',
      'standby',
      'VPN «gru»: подписка не ответила за 10000 мс',
      2 * 3_600_000,
    );

    expect(text).toContain('VPN «gru» не читается уже 2 ч');
    expect(text).toContain('подписка не ответила за 10000 мс');
    expect(text).not.toContain('«gru»: подписка');
    expect(text).toContain('пул останется без запасного канала');
    expect(text).toContain('ЧТО СДЕЛАТЬ:');
    expect(text).toContain('«Проверить» у «gru»');
    expect(text).toContain('VPN_ALERTS=off');
  });

  it('does not talk about a spare for a connection that is not a standby', () => {
    const text = unreadableMessage('x', 'other', 'таймаут', 3_600_000);

    expect(text).not.toContain('запасного канала');
    expect(text).toContain('ЧТО СДЕЛАТЬ:');
  });

  it('says nothing is left to do once it reads again', () => {
    const text = readableAgainMessage('gru');

    expect(text).toContain('«gru» снова читается');
    expect(text).toContain('ЧТО СДЕЛАТЬ: ничего');
  });
});
