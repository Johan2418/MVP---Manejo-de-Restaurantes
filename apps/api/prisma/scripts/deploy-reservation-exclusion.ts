import { execFileSync } from 'node:child_process';
import { Prisma, PrismaClient } from '@prisma/client';
import { backfillActiveReservationTables } from './backfill-active-reservation-tables';

const exclusionMigration = '20260817020000_reservation_exclusion';

export type BackfillPlan =
  | { action: 'backfill' }
  | { action: 'skip-empty-database' };

export function determineBackfillPlan(relations: {
  reservationsRelationExists: boolean;
  tablesRelationExists: boolean;
}): BackfillPlan {
  const { reservationsRelationExists, tablesRelationExists } = relations;
  if (!reservationsRelationExists && !tablesRelationExists) {
    return { action: 'skip-empty-database' };
  }
  if (!reservationsRelationExists || !tablesRelationExists) {
    throw new Error(
      'Cannot safely deploy reservation exclusion: legacy reservation schema is incomplete.',
    );
  }
  return { action: 'backfill' };
}

async function relationExists(prisma: PrismaClient, relation: string) {
  const rows = await prisma.$queryRaw<Array<{ exists: boolean }>>(
    Prisma.sql`SELECT to_regclass(${`public.${relation}`}) IS NOT NULL AS "exists"`,
  );
  return rows[0]?.exists === true;
}

async function assertExclusionMigrationIsPending(prisma: PrismaClient) {
  if (!(await relationExists(prisma, '_prisma_migrations'))) return;

  const rows = await prisma.$queryRaw<Array<{ exists: boolean }>>(
    Prisma.sql`
      SELECT EXISTS (
        SELECT 1
        FROM "_prisma_migrations"
        WHERE "migration_name" = ${exclusionMigration}
          AND "finished_at" IS NOT NULL
          AND "rolled_back_at" IS NULL
      ) AS "exists"
    `,
  );
  if (rows[0]?.exists) {
    throw new Error(
      `Migration ${exclusionMigration} is already applied; refusing to run a post-deploy backfill.`,
    );
  }
}

export function buildPrismaDeployCommand(platform: NodeJS.Platform) {
  return {
    command: 'npx',
    args: ['prisma', 'migrate', 'deploy'],
    shell: platform === 'win32',
  };
}

function runPrismaDeploy() {
  const command = buildPrismaDeployCommand(process.platform);
  const result = execFileSync(command.command, command.args, {
    cwd: process.cwd(),
    shell: command.shell,
    stdio: 'inherit',
  });
  return result;
}

async function main() {
  const prisma = new PrismaClient();
  try {
    await assertExclusionMigrationIsPending(prisma);
    const plan = determineBackfillPlan({
      reservationsRelationExists: await relationExists(prisma, 'reservations'),
      tablesRelationExists: await relationExists(prisma, 'tables'),
    });

    if (plan.action === 'backfill') {
      await backfillActiveReservationTables(prisma);
      console.log('Active reservation tables backfilled before exclusion migration.');
    } else {
      console.log('Empty database detected; no active reservations require backfill.');
    }
  } finally {
    await prisma.$disconnect();
  }

  runPrismaDeploy();
}

if (require.main === module) {
  main().catch((error) => {
    console.error(error instanceof Error ? error.message : error);
    process.exitCode = 1;
  });
}
