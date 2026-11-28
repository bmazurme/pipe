import {
  ForbiddenException,
  HttpException,
  HttpStatus,
  Injectable,
  Logger,
  NotFoundException,
  Optional,
  UnauthorizedException,
} from '@nestjs/common';
import { SecurityEventsService } from '../security/security-events.service';
import { ConfigService } from '@nestjs/config';
import { JwtService } from '@nestjs/jwt';
import { CookieOptions, Response } from 'express';

import { TelegramService } from '../telegram/telegram.service';
import { DeploymentAccessService } from './deployment-access';
import { EmergencyKeysService } from './emergency-keys.service';
import { CheckAuthResponseDto } from './dto/check-auth.response.dto';
import { SessionResponseDto } from './dto/session-response.dto';
import { InvalidRefreshTokenException } from './exceptions/invalid-refresh-token.exception';
import { RefreshTokenNotFoundException } from './exceptions/refresh-token-not-found.exception';
import { RequestWithAuthSession } from './guards/refresh-token.guard';
import { JwtPayload } from './interfaces/jwt-payload.interface';
import {
  LEGACY_REFRESH_COOKIE_NAME,
  REFRESH_COOKIE_NAME,
} from './refresh-cookie';
import { SessionsService } from './sessions.service';

@Injectable()
export class AuthService {
  private readonly logger = new Logger(AuthService.name);

  constructor(
    private readonly jwtService: JwtService,
    private readonly configService: ConfigService,
    private readonly sessionsService: SessionsService,
    private readonly emergencyKeys: EmergencyKeysService,
    private readonly telegram: TelegramService,
    private readonly deploymentAccess: DeploymentAccessService,
    @Optional() private readonly security?: SecurityEventsService,
  ) {}

  getCookieOptions(): CookieOptions {
    return {
      httpOnly: true,
      secure: this.configService.get('NODE_ENV') !== 'development',
      sameSite: 'strict',
      maxAge: 7 * 24 * 60 * 60 * 1000,
      domain: this.configService.get('COOKIE_DOMAIN'),
      path: '/api/v1/auth',
    };
  }

  /**
   * Deletion needs the same domain/path as the original cookie but must not
   * carry maxAge: express's clearCookie sets `expires` to the epoch, then
   * res.cookie recomputes `expires` from any maxAge it is given — so passing
   * the full options emitted an empty-valued cookie dated seven days ahead
   * and deleted nothing.
   */
  private getClearCookieOptions(): CookieOptions {
    const options = this.getCookieOptions();
    delete options.maxAge;

    return options;
  }

  /**
   * Writes the refresh cookie and retires this app's own copy of the old
   * shared-name cookie in the same response. Scoped to COOKIE_DOMAIN, so the
   * identically-named parent-domain cookie belonging to the sibling apps is
   * untouched — clearing that would sign the user out of them.
   */
  setRefreshCookie(response: Response, refreshToken: string): void {
    response.cookie(REFRESH_COOKIE_NAME, refreshToken, this.getCookieOptions());
    response.clearCookie(
      LEGACY_REFRESH_COOKIE_NAME,
      this.getClearCookieOptions(),
    );
  }

  clearRefreshCookie(response: Response): void {
    response.clearCookie(REFRESH_COOKIE_NAME, this.getClearCookieOptions());
    response.clearCookie(
      LEGACY_REFRESH_COOKIE_NAME,
      this.getClearCookieOptions(),
    );
  }

  private signAccessToken(payload: JwtPayload): string {
    return this.jwtService.sign(payload, { expiresIn: '15m' });
  }

  async generateNewTokens(
    userId: number,
    sessionId: number,
  ): Promise<{ accessToken: string; refreshToken: string }> {
    const payload: JwtPayload = { sub: userId, sessionId };
    const accessToken = this.signAccessToken(payload);
    const refreshToken = this.jwtService.sign(payload, {
      secret: this.configService.get<string>('REFRESH_JWT_SECRET'),
      expiresIn: '7d',
    });

    return { accessToken, refreshToken };
  }

  // The last resort when neither OAuth provider works: a valid emergency key becomes an ordinary browser session
  // (the refresh cookie; the page then asks /auth/check for its access token). Every use is logged and sent to
  // Telegram at once — it is the one way in that does not depend on a third party, so the owner must know when it opens.
  async signInWithEmergencyKey(
    key: string,
    response: Response,
    userAgent: string | null,
    ip: string | null,
  ): Promise<{ isAuthenticated: true }> {
    const userId = await this.emergencyKeys.redeem(key);

    if (userId === null) {
      this.logger.warn(`Rejected an emergency key from ${ip ?? 'unknown ip'}`);
      this.security?.record({
        kind: 'login.denied',
        subject: 'аварийный ключ',
        detail: 'такого ключа нет',
        ip,
        userAgent,
      });
      throw new UnauthorizedException('Invalid emergency key');
    }

    if (!(await this.deploymentAccess.isUserAllowed(userId))) {
      this.logger.warn(
        `Rejected an emergency key of user ${userId}: not in EMAILS`,
      );
      this.security?.record({
        kind: 'login.denied',
        userId,
        subject: 'аварийный ключ',
        detail: 'пользователь не в списке разрешённых',
        ip,
        userAgent,
      });
      throw new UnauthorizedException('Invalid emergency key');
    }

    const session = await this.sessionsService.createSession(
      userId,
      userAgent,
      ip,
    );
    const { refreshToken } = await this.generateNewTokens(userId, session.id);

    await this.sessionsService.attachRefreshToken(session.id, refreshToken);
    this.setRefreshCookie(response, refreshToken);

    this.logger.warn(
      `Signed in with the emergency key: user ${userId} from ${ip ?? 'unknown ip'}`,
    );
    // The message below is the owner's alarm already; the journal only keeps the record.
    this.security?.record({
      kind: 'login.emergency',
      userId,
      ip,
      userAgent,
      silent: true,
    });
    void this.telegram
      .send(
        `🚨 Вход по аварийному ключу: пользователь ${userId}, адрес ${ip ?? 'неизвестен'}. Это были не вы — отзовите ключ в профиле.`,
      )
      .catch(() => undefined);

    return { isAuthenticated: true };
  }

  // A long-lived credential was just minted from a browser session: tell the owner, so a stolen session cannot
  // quietly leave a way back in. Best-effort — never throws, never includes the plaintext token.
  announceCredentialCreated(
    kind: 'emergency' | 'api-key',
    userId: number,
    name?: string,
    ip?: string | null,
    scope?: string | null,
    expiresAt?: Date | null,
  ): void {
    const address = ip ?? 'неизвестен';
    const hint = 'Не вы — отзовите в профиле.';
    let message: string;

    if (kind === 'emergency') {
      this.logger.warn(`Emergency key created: user ${userId} from ${address}`);
      message = `🔑 Создан аварийный ключ: пользователь ${userId}, адрес ${address}. ${hint}`;
    } else {
      const expiry = expiresAt ? expiresAt.toISOString() : 'бессрочный';
      this.logger.warn(
        `API key "${name}" created: user ${userId} from ${address}, scope ${scope ?? 'all'}, expires ${expiry}`,
      );
      message = `🔑 Создан API-ключ «${name}» (${scope ?? 'все права'}, срок: ${expiry}): пользователь ${userId}, адрес ${address}. ${hint}`;
    }

    void this.telegram.send(message).catch(() => undefined);
  }

  private unauthorizedResponse(response: Response): CheckAuthResponseDto {
    response.status(HttpStatus.UNAUTHORIZED);
    return { isAuthenticated: false };
  }

  async logout(req: RequestWithAuthSession, response: Response) {
    const authSession = req.authSession;

    if (authSession) {
      await this.sessionsService.revoke(
        authSession.sessionId,
        authSession.userId,
      );
    }

    this.clearRefreshCookie(response);

    return { message: 'Successfully logged out' };
  }

  async checkAuth(
    req: RequestWithAuthSession,
    res: Response,
  ): Promise<CheckAuthResponseDto> {
    try {
      const authSession = req.authSession;

      if (!authSession) {
        return this.unauthorizedResponse(res);
      }

      const { accessToken } = await this.generateNewTokens(
        authSession.userId,
        authSession.sessionId,
      );

      res.status(HttpStatus.OK);

      return { accessToken, isAuthenticated: true };
    } catch (error) {
      this.logger.error(
        'Error in checkAuth:',
        error instanceof Error ? error.stack : String(error),
      );
      return this.unauthorizedResponse(res);
    }
  }

  async refreshTokens(req: RequestWithAuthSession, res: Response) {
    try {
      const authSession = req.authSession;

      if (!authSession) {
        throw new RefreshTokenNotFoundException();
      }

      const { accessToken, refreshToken } = await this.generateNewTokens(
        authSession.userId,
        authSession.sessionId,
      );
      await this.sessionsService.attachRefreshToken(
        authSession.sessionId,
        refreshToken,
      );

      this.setRefreshCookie(res, refreshToken);

      return { accessToken, expiresIn: '15m' };
    } catch (error) {
      if (error instanceof HttpException) {
        throw error;
      }

      this.logger.error(
        'Error in refreshTokens:',
        error instanceof Error ? error.stack : String(error),
      );
      throw new InvalidRefreshTokenException();
    }
  }

  async listSessions(
    userId: number,
    currentSessionId: number,
  ): Promise<SessionResponseDto[]> {
    const sessions = await this.sessionsService.findActiveByUser(userId);

    return sessions.map((session) =>
      SessionResponseDto.fromSession(session, currentSessionId),
    );
  }

  async revokeSession(
    userId: number,
    targetSessionId: number,
    currentSessionId: number,
  ): Promise<{ message: string }> {
    if (targetSessionId === currentSessionId) {
      throw new ForbiddenException('Use logout to end the current session');
    }

    const revoked = await this.sessionsService.revoke(targetSessionId, userId);

    if (!revoked) {
      throw new NotFoundException('Session not found');
    }

    return { message: 'Session revoked' };
  }
}
