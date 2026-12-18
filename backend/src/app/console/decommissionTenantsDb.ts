/* eslint-disable no-console */
/**
 * TS-71 — Decommission the old standalone tenants MongoDB database.
 *
 * Prerequisites (already done):
 *   TS-72 copied identity/billing collections into publicdb
 *   TS-74 switched the app to read those collections from publicdb
 *
 * Default: dry-run (report only). Pass --apply to drop the old tenants database.
 * Does NOT touch publicdb. Safe to re-run after the DB is already gone.
 *
 * Usage:
 *   npx ts-node --transpile-only src/app/console/decommissionTenantsDb.ts
 *   npx ts-node --transpile-only src/app/console/decommissionTenantsDb.ts --apply
 *
 * Connection:
 *   Uses TENANTS_CONNECTION if set, otherwise mongodb://localhost:27017/tenants
 */
import mongoose from 'mongoose';

const options = {
  useNewURLParser: true,
  useUnifiedTopology: true,
  maxPoolSize: 10,
  socketTimeoutMS: 30000,
  serverSelectionTimeoutMS: 5000,
};

const apply = process.argv.includes('--apply');

const resolveTenantsUri = (): string => {
  const fromEnv = process.env.TENANTS_CONNECTION?.trim();
  if (fromEnv) return fromEnv;
  return 'mongodb://localhost:27017/tenants';
};

const dbNameFromUri = (uri: string): string => uri.split('/').pop()?.split('?')[0] || 'tenants';

const main = async () => {
  let conn: mongoose.Connection | undefined;

  try {
    const tenantsUri = resolveTenantsUri();
    const dbName = dbNameFromUri(tenantsUri);

    console.log('========================================');
    console.log('Decommission old tenants DB');
    console.log(`Mode: ${apply ? 'APPLY (will drop database)' : 'DRY-RUN (no deletes)'}`);
    console.log(`Target URI: ${tenantsUri}`);
    console.log(`Database name: ${dbName}`);
    console.log('========================================\n');

    if (dbName === 'publicdb' || dbName === 'techscrumapp') {
      throw new Error(
        `Refusing to decommission "${dbName}" — that looks like publicdb, not the old tenants DB.`,
      );
    }

    conn = await mongoose.createConnection(tenantsUri, options).asPromise();
    const db = conn.db;
    if (!db) {
      throw new Error('Could not access MongoDB database handle');
    }

    const collections = await db.listCollections().toArray();
    const names = collections.map((c) => c.name).sort();
    console.log(`Collections (${names.length}): ${names.join(', ') || '(none)'}\n`);

    if (!apply) {
      console.log(`Dry-run complete. Would drop database "${dbName}".`);
      console.log('Re-run with --apply to drop it.');
      console.log('Reminder: confirm TS-72 copy + TS-74 cutover before applying.\n');
      process.exit(0);
    }

    console.log(`Dropping database "${dbName}"...`);
    await conn.dropDatabase();
    console.log(`Done. Dropped database "${dbName}".`);
    console.log('publicdb was not modified. You can remove TENANTS_CONNECTION from .env.\n');
    process.exit(0);
  } catch (error: any) {
    // If the DB / host is already gone, treat dry-run as clean; apply as success-noop for missing DB.
    const message = error?.message ?? String(error);
    if (
      message.includes('ECONNREFUSED') ||
      message.includes('server selection') ||
      message.includes('ns not found')
    ) {
      console.error(`\n✗ Could not reach target: ${message}`);
      process.exit(1);
    }
    console.error(`\n✗ Fatal error: ${message}`);
    console.error(error);
    process.exit(1);
  } finally {
    await conn?.close();
  }
};

void main();
