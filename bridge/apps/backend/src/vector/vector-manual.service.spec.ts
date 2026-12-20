import { BadRequestException, NotFoundException } from '@nestjs/common';

import { VectorManualService, validZone } from './vector-manual.service';

function build(over: Record<string, unknown> = {}) {
  const settings = {
    enabled: true,
    models: ['haiku', 'deepseek'],
    llmEnabled: true,
    answersToModel: false,
    questionsPerDay: 2,
    questionFromHour: 10,
    questionToHour: 20,
    sprintEnabled: true,
    sprintWeekday: 1,
    sprintHour: 9,
    sprintItems: 4,
    timezone: 'Europe/Moscow',
    newReposPrivate: true,
    ...over,
  };
  const saved: Array<Record<string, unknown>> = [];
  const vector = {
    settings: jest.fn(async () => settings),
    saveSettings: jest.fn(async (value: Record<string, unknown>) => {
      saved.push(value);

      return value;
    }),
  };
  const profile = { rebuildSoon: jest.fn() };
  const overrides = {
    create: jest.fn((value: Record<string, unknown>) => value),
    save: jest.fn(async (value: Record<string, unknown>) => value),
    delete: jest.fn(async () => ({ affected: 1 })),
  };
  const skills = {
    create: jest.fn((value: Record<string, unknown>) => value),
    findOne: jest.fn(async () => null as Record<string, unknown> | null),
    save: jest.fn(async (value: Record<string, unknown>) => value),
    delete: jest.fn(async () => ({ affected: 1 })),
  };
  const service = new VectorManualService(
    vector as never,
    profile as never,
    overrides as never,
    skills as never,
  );

  return { service, vector, profile, overrides, skills, saved };
}

describe('VectorManualService levels', () => {
  it('stores the correction, shows it at once as a manual skill and asks for a rebuild', async () => {
    const { service, overrides, skills, profile } = build();

    await service.setLevel('technical.backend', {
      level: 2,
      note: '  только pet-проекты ',
    });

    expect(overrides.save).toHaveBeenCalledWith({
      skillId: 'technical.backend',
      level: 2,
      note: 'только pet-проекты',
    });
    expect(skills.save).toHaveBeenCalledWith(
      expect.objectContaining({
        skillId: 'technical.backend',
        level: 2,
        method: 'manual',
        confidence: 0.8,
        evidenceCount: 0,
      }),
    );
    expect(profile.rebuildSoon).toHaveBeenCalled();
  });

  it('keeps the evidence count of a skill that already had a row, and a blank note becomes none', async () => {
    const { service, skills } = build();
    const last = new Date('2026-12-01T00:00:00Z');

    skills.findOne.mockResolvedValue({
      evidenceCount: 7,
      lastEvidenceAt: last,
    });
    await service.setLevel('technical.backend', { level: 0, note: '   ' });

    expect(skills.save).toHaveBeenCalledWith(
      expect.objectContaining({
        level: 0,
        evidenceCount: 7,
        lastEvidenceAt: last,
        note: null,
      }),
    );
  });

  it('refuses a skill that is not in the taxonomy', async () => {
    const { service } = build();

    await expect(service.setLevel('nope', { level: 1 })).rejects.toBeInstanceOf(
      NotFoundException,
    );
    await expect(service.clearLevel('nope')).rejects.toBeInstanceOf(
      NotFoundException,
    );
  });

  it('clearing removes the correction and the manual row, and says false when there was none', async () => {
    const { service, overrides, skills, profile } = build();

    expect(await service.clearLevel('technical.backend')).toBe(true);
    expect(skills.delete).toHaveBeenCalledWith({
      skillId: 'technical.backend',
      method: 'manual',
    });
    expect(profile.rebuildSoon).toHaveBeenCalledTimes(1);

    overrides.delete.mockResolvedValue({ affected: 0 });

    expect(await service.clearLevel('technical.backend')).toBe(false);
    expect(profile.rebuildSoon).toHaveBeenCalledTimes(1);
  });
});

describe('VectorManualService settings', () => {
  it('applies only the fields that were sent and leaves the rest, new repositories’ privacy included', async () => {
    const { service, saved } = build();

    await service.updateSettings({
      questionsPerDay: 3,
      models: ['gpt', 'haiku'],
      sprintWeekday: 5,
    });

    expect(saved[0]).toMatchObject({
      questionsPerDay: 3,
      models: ['gpt', 'haiku'],
      sprintWeekday: 5,
      sprintHour: 9,
      newReposPrivate: true,
      timezone: 'Europe/Moscow',
    });
  });

  it('refuses hours that do not leave a window, also against the stored value', async () => {
    const { service, vector } = build();

    await expect(
      service.updateSettings({ questionFromHour: 21 }),
    ).rejects.toBeInstanceOf(BadRequestException);
    await expect(
      service.updateSettings({ questionFromHour: 8, questionToHour: 8 }),
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(vector.saveSettings).not.toHaveBeenCalled();

    await service.updateSettings({ questionFromHour: 8, questionToHour: 24 });

    expect(vector.saveSettings).toHaveBeenCalledTimes(1);
  });

  it('refuses a time zone that is not an IANA zone', async () => {
    const { service, vector } = build();

    await expect(
      service.updateSettings({ timezone: 'Mars/Olympus' }),
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(vector.saveSettings).not.toHaveBeenCalled();
    expect(validZone('Europe/Moscow')).toBe(true);
    expect(validZone('Mars/Olympus')).toBe(false);
  });

  it('rebuilds the profile only when the permission to read the answers changed', async () => {
    const { service, profile } = build();

    await service.updateSettings({ answersToModel: false });
    expect(profile.rebuildSoon).not.toHaveBeenCalled();

    await service.updateSettings({ answersToModel: true });
    expect(profile.rebuildSoon).toHaveBeenCalledTimes(1);
  });
});
