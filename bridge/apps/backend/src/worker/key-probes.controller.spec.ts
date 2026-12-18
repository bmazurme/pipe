import 'reflect-metadata';
import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';

import { KeyProbeResultDto } from './dto/key-probe.dto';
import { KeyProbesController } from './key-probes.controller';

describe('KeyProbesController', () => {
  it("records a worker's report for the account the worker key belongs to", async () => {
    const recordProbe = jest.fn().mockResolvedValue(undefined);
    const controller = new KeyProbesController({ recordProbe } as never);
    const dto = { status: 'quota', note: '429' };

    await expect(
      controller.report(4, dto as never, { id: 7 }),
    ).resolves.toBeUndefined();
    expect(recordProbe).toHaveBeenCalledWith(4, 7, dto);
    expect(
      Reflect.getMetadata('__httpCode__', KeyProbesController.prototype.report),
    ).toBe(204);
  });

  it('accepts only the five known statuses and a short note', async () => {
    const errors = (body: object) =>
      validate(plainToInstance(KeyProbeResultDto, body));

    expect(await errors({ status: 'ok' })).toEqual([]);
    expect(await errors({ status: 'auth', note: '401' })).toEqual([]);
    expect((await errors({ status: 'great' })).length).toBeGreaterThan(0);
    expect(
      (await errors({ status: 'ok', note: 'x'.repeat(201) })).length,
    ).toBeGreaterThan(0);
  });
});
