import { Prisma } from '@prisma/client';
import prisma from '../../config/db';
import {
  SETTING_KEYS,
  settingDefinition,
  settingValueProblem,
  type SettingDefinition,
  type SettingKey,
} from './setting.definitions';

const metadataOf = (key: SettingKey, def: SettingDefinition) => ({
  namespace: key.split('.')[0],
  valueType: def.valueType,
  isPublic: def.isPublic ?? false,
  isCritical: def.isCritical,
  requiresApproval: def.requiresApproval ?? false,
  ownerModule: def.ownerModule,
  description: def.description,
});

const rowFor = (key: SettingKey): Prisma.SystemSettingCreateManyInput => {
  const def = settingDefinition(key);
  const usable = settingValueProblem(def, def.defaultValue) === null;
  return {
    key,
    ...metadataOf(key, def),
    value: usable ? (def.defaultValue as Prisma.InputJsonValue) : Prisma.DbNull,
    isConfigured: usable,
  };
};

/**
 * Creates the rows that are missing and refreshes the mirrored metadata of the others. A stored value
 * is never overwritten. Safe to run from several instances at once.
 */
export const syncSystemSettings = async (): Promise<{ created: number; updated: number }> => {
  return prisma.$transaction(async (tx) => {
    const created = await tx.systemSetting.createManyAndReturn({
      data: SETTING_KEYS.map(rowFor),
      skipDuplicates: true,
      select: { key: true, value: true, isConfigured: true },
    });
    if (created.length > 0) {
      await tx.settingChangeHistory.createMany({
        data: created.map((row) => ({
          settingKey: row.key,
          changeKind: 'SEED' as const,
          status: 'APPLIED' as const,
          newValue: row.isConfigured ? (row.value as Prisma.InputJsonValue) : Prisma.DbNull,
          previousVersion: 0,
          newVersion: 0,
          reason: 'Initial value seeded from the code definition',
          sourceModule: 'settings',
          appliedAt: new Date(),
        })),
      });
    }

    let updated = 0;
    const rows = await tx.systemSetting.findMany({ where: { key: { in: SETTING_KEYS } } });
    for (const row of rows) {
      const wanted = { ...metadataOf(row.key as SettingKey, settingDefinition(row.key as SettingKey)) };
      const drifted = (Object.keys(wanted) as Array<keyof typeof wanted>).some(
        (field) => row[field] !== wanted[field],
      );
      if (!drifted && row.isActive) continue;
      await tx.systemSetting.update({ where: { id: row.id }, data: { ...wanted, isActive: true } });
      updated += 1;
    }
    return { created: created.length, updated };
  });
};
