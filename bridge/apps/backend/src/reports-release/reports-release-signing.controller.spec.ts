import { JwtOrApiKeyGuard } from '../auth/guards/jwt-or-api-key.guard';
import { OwnerGuard } from '../auth/guards/owner.guard';
import { ReportsReleaseSigningController } from './reports-release-signing.controller';
import { ReportsReleaseService } from './reports-release.service';

describe('ReportsReleaseSigningController', () => {
  it('is open — answerable without the owner key — and only answers the signing status', () => {
    const guards = Reflect.getMetadata(
      '__guards__',
      ReportsReleaseSigningController,
    ) as unknown[] | undefined;

    expect(guards ?? []).not.toContain(JwtOrApiKeyGuard);
    expect(guards ?? []).not.toContain(OwnerGuard);
    expect(
      Object.getOwnPropertyNames(ReportsReleaseSigningController.prototype),
    ).toEqual(['constructor', 'signing']);
  });

  it('serves the status from the service, at its own path next to the owner-only ones', () => {
    const status = { enabled: true, keyIds: ['7caf9990'], invalid: 0 };
    const service = { getSigningStatus: jest.fn().mockReturnValue(status) };
    const controller = new ReportsReleaseSigningController(
      service as unknown as ReportsReleaseService,
    );

    expect(controller.signing()).toBe(status);
    expect(Reflect.getMetadata('path', ReportsReleaseSigningController)).toBe(
      'api/v1/reports-release',
    );
    expect(
      Reflect.getMetadata(
        'path',
        ReportsReleaseSigningController.prototype.signing,
      ),
    ).toBe('signing');
  });
});
