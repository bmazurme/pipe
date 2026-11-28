import { Logger, UnauthorizedException } from '@nestjs/common';

import { OauthService } from '../oauth/oauth.service';
import { AuthService } from './auth.service';
import { StepUpService } from './step-up/step-up.service';

// S10: refused sign-ins, the emergency key and the second factor in the security journal.
const journal = () => ({ record: jest.fn() });

describe('AuthService.signInWithEmergencyKey — the journal', () => {
  function setup(redeemed: number | null, allowed = true) {
    const security = journal();
    const service = new AuthService(
      {
        sign: jest.fn().mockReturnValue('tok'),
        signAsync: jest.fn().mockResolvedValue('tok'),
      } as never,
      { get: jest.fn().mockReturnValue('x') } as never,
      {
        createSession: jest.fn().mockResolvedValue({ id: 5 }),
        attachRefreshToken: jest.fn(),
      } as never,
      { redeem: jest.fn().mockResolvedValue(redeemed) } as never,
      { send: jest.fn().mockResolvedValue(true) } as never,
      { isUserAllowed: jest.fn().mockResolvedValue(allowed) } as never,
      security as never,
    );

    jest
      .spyOn(service, 'generateNewTokens')
      .mockResolvedValue({ accessToken: 'a', refreshToken: 'r' });
    jest.spyOn(service, 'setRefreshCookie').mockImplementation(() => undefined);

    return { service, security };
  }

  beforeEach(() =>
    jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined),
  );
  afterEach(() => jest.restoreAllMocks());

  it('records the use of the emergency key without a second message (the service sends its own)', async () => {
    const { service, security } = setup(7);

    await service.signInWithEmergencyKey(
      'bre_good',
      {} as never,
      'UA',
      '9.9.9.9',
    );

    expect(security.record).toHaveBeenCalledWith({
      kind: 'login.emergency',
      userId: 7,
      ip: '9.9.9.9',
      userAgent: 'UA',
      silent: true,
    });
  });

  it('records a key that does not exist as a refused sign-in', async () => {
    const { service, security } = setup(null);

    await expect(
      service.signInWithEmergencyKey('bre_wrong', {} as never, 'UA', '9.9.9.9'),
    ).rejects.toBeInstanceOf(UnauthorizedException);

    expect(security.record).toHaveBeenCalledWith({
      kind: 'login.denied',
      subject: 'аварийный ключ',
      detail: 'такого ключа нет',
      ip: '9.9.9.9',
      userAgent: 'UA',
    });
    expect(JSON.stringify(security.record.mock.calls)).not.toContain(
      'bre_wrong',
    );
  });

  it('records a good key of a user who is no longer allowed as a refused sign-in', async () => {
    const { service, security } = setup(7, false);

    await expect(
      service.signInWithEmergencyKey('bre_good', {} as never, 'UA', '9.9.9.9'),
    ).rejects.toBeInstanceOf(UnauthorizedException);

    expect(security.record).toHaveBeenCalledWith(
      expect.objectContaining({
        kind: 'login.denied',
        userId: 7,
        detail: 'пользователь не в списке разрешённых',
      }),
    );
  });
});

describe('OauthService — refused sign-ins in the journal', () => {
  function setup(
    over: { identity?: object | null; allowedEmail?: boolean } = {},
  ) {
    const security = journal();
    const response = { redirect: jest.fn() };
    const service = new OauthService(
      {
        findByEmail: jest.fn().mockResolvedValue(null),
        create: jest.fn(),
      } as never,
      {
        findByProviderUserId: jest
          .fn()
          .mockResolvedValue(over.identity ?? null),
        markUsed: jest.fn(),
      } as never,
      {} as never,
      {} as never,
      { get: jest.fn().mockReturnValue('https://bridge.example') } as never,
      {
        isAllowedToSignIn: jest
          .fn()
          .mockReturnValue(over.allowedEmail ?? false),
        isUserAllowed: jest.fn().mockResolvedValue(false),
      } as never,
      security as never,
    );

    return { service, security, response };
  }

  beforeEach(() =>
    jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined),
  );
  afterEach(() => jest.restoreAllMocks());

  it('records an account that is not on the list, with the provider and the reason — not the email', async () => {
    const { service, security, response } = setup();

    await service.signin(
      {
        provider: 'github',
        providerUserId: '1',
        email: 'stranger@example.com',
        emailVerified: true,
      } as never,
      response as never,
      'UA',
      '1.1.1.1',
    );

    expect(security.record).toHaveBeenCalledWith({
      kind: 'login.denied',
      subject: 'вход через github',
      detail: 'not-allowed',
    });
    expect(JSON.stringify(security.record.mock.calls)).not.toContain(
      'stranger@example.com',
    );
    expect(response.redirect).toHaveBeenCalledWith(
      'https://bridge.example/oauth-error',
    );
  });

  it('records an unverified email, and a disabled method', async () => {
    const unverified = setup();

    await unverified.service.signin(
      {
        provider: 'yandex',
        providerUserId: '1',
        email: null,
        emailVerified: false,
      } as never,
      unverified.response as never,
      'UA',
      '1.1.1.1',
    );
    expect(unverified.security.record).toHaveBeenCalledWith({
      kind: 'login.denied',
      subject: 'вход через yandex',
      detail: 'unverified',
    });

    const disabled = setup({ identity: { userId: 3, enabled: false } });

    await disabled.service.signin(
      {
        provider: 'yandex',
        providerUserId: '1',
        email: 'a@b.c',
        emailVerified: true,
      } as never,
      disabled.response as never,
      'UA',
      '1.1.1.1',
    );
    expect(disabled.security.record).toHaveBeenCalledWith({
      kind: 'login.denied',
      subject: 'вход через yandex',
      detail: 'disabled',
    });
  });

  it('records a known identity whose user is no longer allowed', async () => {
    const { service, security, response } = setup({
      identity: { userId: 3, enabled: true },
    });

    await service.signin(
      {
        provider: 'github',
        providerUserId: '1',
        email: 'a@b.c',
        emailVerified: true,
      } as never,
      response as never,
      'UA',
      '1.1.1.1',
    );

    expect(security.record).toHaveBeenCalledWith({
      kind: 'login.denied',
      subject: 'вход через github',
      detail: 'not-allowed',
    });
  });
});

describe('StepUpService.audit — the factor in the journal', () => {
  function audit(event: string, meta?: Record<string, unknown>) {
    const security = journal();
    const logs = { record: jest.fn() };
    const service = new StepUpService(
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      logs as never,
      security as never,
    );

    service.audit('warn', event, 'Two-factor protection turned off', meta);

    return { security, logs };
  }

  it.each([
    'stepup.enabled',
    'stepup.disabled',
    'stepup.failed',
    'stepup.locked',
    'stepup.recovery_used',
  ])('mirrors %s into the journal without a second message', (event) => {
    const { security, logs } = audit(event, { userId: 7 });

    expect(security.record).toHaveBeenCalledWith({
      kind: event,
      userId: 7,
      subject: 'Two-factor protection turned off',
      silent: true,
    });
    expect(logs.record).toHaveBeenCalled();
  });

  it('leaves the ordinary events (a grant, an action) to the app log', () => {
    const { security } = audit('stepup.granted', { userId: 7 });

    expect(security.record).not.toHaveBeenCalled();
  });

  it('copes with no user in the meta', () => {
    const { security } = audit('stepup.failed');

    expect(security.record).toHaveBeenCalledWith(
      expect.objectContaining({ userId: null }),
    );
  });
});
