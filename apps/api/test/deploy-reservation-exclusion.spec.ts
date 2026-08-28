import {
  buildPrismaDeployCommand,
  determineBackfillPlan,
} from '../prisma/scripts/deploy-reservation-exclusion';

describe('determineBackfillPlan', () => {
  it('skips backfill only for an empty database with neither legacy relation', () => {
    expect(
      determineBackfillPlan({
        reservationsRelationExists: false,
        tablesRelationExists: false,
      }),
    ).toEqual({ action: 'skip-empty-database' });
  });

  it('fails closed when the legacy schema is incomplete', () => {
    expect(() =>
      determineBackfillPlan({
        reservationsRelationExists: true,
        tablesRelationExists: false,
      }),
    ).toThrow('incomplete');
  });

  it('requires a backfill when both legacy relations exist', () => {
    expect(
      determineBackfillPlan({
        reservationsRelationExists: true,
        tablesRelationExists: true,
      }),
    ).toEqual({ action: 'backfill' });
  });

  it('uses a shell to run npx on Windows', () => {
    expect(buildPrismaDeployCommand('win32')).toEqual({
      command: 'npx',
      args: ['prisma', 'migrate', 'deploy'],
      shell: true,
    });
  });
});
