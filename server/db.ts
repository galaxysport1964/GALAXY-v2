import { AsyncLocalStorage } from 'node:async_hooks';
import { Pool, types, type PoolClient, type QueryResult, type QueryResultRow } from 'pg';
import { POSTGRES_SCHEMA_SQL } from './schema.ts';

// Parse PostgreSQL BIGINT (COUNT), NUMERIC, TIMESTAMPTZ, and DATE cleanly for JS compatibility
types.setTypeParser(20, (val: string) => Number(val));
types.setTypeParser(1700, (val: string) => Number(val));
types.setTypeParser(1082, (val: string) => val);
types.setTypeParser(1184, (val: string) => {
  const d = new Date(val);
  return Number.isNaN(d.getTime()) ? val : d.toISOString();
});

export type DbRow = Record<string, unknown>;

const txStorage = new AsyncLocalStorage<PoolClient>();

let poolInstance: Pool | null = null;
let initPromise: Promise<void> | null = null;

function shouldUseSsl(connectionString: string): boolean | { rejectUnauthorized: boolean } {
  const mode = process.env['PGSSLMODE']?.trim().toLowerCase();
  if (mode === 'disable' || mode === 'false' || mode === 'off') return false;
  if (mode === 'require' || mode === 'verify-full' || mode === 'verify-ca' || mode === 'true') {
    return { rejectUnauthorized: mode === 'verify-full' || mode === 'verify-ca' };
  }
  try {
    const parsed = new URL(connectionString);
    const host = parsed.hostname.toLowerCase();
    if (host === 'localhost' || host === '127.0.0.1' || host === '::1') return false;
    return { rejectUnauthorized: false };
  } catch {
    return { rejectUnauthorized: false };
  }
}

export function isDatabaseConfigured(): boolean {
  return Boolean(process.env['DATABASE_URL']?.trim());
}

export function getPool(): Pool {
  if (poolInstance) return poolInstance;

  const connectionString = process.env['DATABASE_URL']?.trim();
  if (!connectionString) {
    throw new Error(
      'PostgreSQL is not configured. Set DATABASE_URL (for example, your Supabase Postgres connection string) in environment variables.'
    );
  }

  poolInstance = new Pool({
    connectionString,
    ssl: shouldUseSsl(connectionString),
    max: process.env['VERCEL'] ? 5 : 12,
    idleTimeoutMillis: 30_000,
    connectionTimeoutMillis: 10_000,
  });

  poolInstance.on('error', (err) => {
    console.error('[GALAXY INN] Unexpected PostgreSQL pool error:', err.message);
  });

  return poolInstance;
}

export async function query<T extends QueryResultRow = DbRow>(
  text: string,
  params?: unknown[]
): Promise<QueryResult<T>> {
  const activeClient = txStorage.getStore();
  if (activeClient) {
    return params && params.length > 0
      ? activeClient.query<T>(text, params)
      : activeClient.query<T>(text);
  }
  return params && params.length > 0
    ? getPool().query<T>(text, params)
    : getPool().query<T>(text);
}

export async function queryAll<T extends QueryResultRow = DbRow>(
  text: string,
  params: unknown[] = []
): Promise<T[]> {
  const res = await query<T>(text, params);
  return res.rows;
}

export async function queryOne<T extends QueryResultRow = DbRow>(
  text: string,
  params: unknown[] = []
): Promise<T | undefined> {
  const res = await query<T>(text, params);
  return res.rows[0];
}

export async function execute(text: string, params: unknown[] = []): Promise<number> {
  const res = await query(text, params);
  return res.rowCount ?? 0;
}

export async function insertAndGetId(text: string, params: unknown[] = []): Promise<number> {
  const sql = /\bRETURNING\b/i.test(text) ? text : `${text} RETURNING id`;
  const res = await query<{ id: number }>(sql, params);
  return Number(res.rows[0]?.id ?? 0);
}

export function isUniqueViolation(err: unknown): boolean {
  if (!err || typeof err !== 'object') return false;
  return (err as { code?: string }).code === '23505';
}

export async function withTransaction<T>(fn: () => Promise<T>): Promise<T> {
  const existing = txStorage.getStore();
  if (existing) {
    return fn();
  }

  const client = await getPool().connect();
  try {
    await client.query('BEGIN');
    const result = await txStorage.run(client, fn);
    await client.query('COMMIT');
    return result;
  } catch (err) {
    try {
      await client.query('ROLLBACK');
    } catch {
      // Ignore rollback failure if connection dropped
    }
    throw err;
  } finally {
    client.release();
  }
}

export async function initSchema(): Promise<void> {
  await query(POSTGRES_SCHEMA_SQL);

  // Safe migration for pre-existing Postgres databases missing password_version
  await query(`ALTER TABLE profiles ADD COLUMN IF NOT EXISTS password_version INTEGER NOT NULL DEFAULT 1`);

  await query(
    `INSERT INTO roles (code, name, description) VALUES
      ($1, $2, $3),
      ($4, $5, $6),
      ($7, $8, $9)
     ON CONFLICT (code) DO NOTHING`,
    [
      'ADMIN_1',
      'Administrator 1',
      'Independent inventory owner, financial dashboard, and system administrator',
      'ADMIN_2',
      'Administrator 2',
      'Independent inventory owner, financial dashboard, and system administrator',
      'CASHIER',
      'Cashier',
      'Combined POS operator with sales, suspended order, and cash-up access',
    ]
  );

  await query(
    `INSERT INTO business_settings (id, business_name) VALUES (1, 'GALAXY INN')
     ON CONFLICT (id) DO NOTHING`
  );

  const defaultCategories = [
    ['Whisky & Bourbon', 1],
    ['Vodka & Gin', 2],
    ['Beers & Ciders', 3],
    ['Rum & Brandy', 4],
    ['Wines', 5],
    ['Mixers & Soft Drinks', 6],
  ] as const;

  for (const [name, sortOrder] of defaultCategories) {
    await query(
      `INSERT INTO categories (name, sort_order) VALUES ($1, $2) ON CONFLICT (name) DO NOTHING`,
      [name, sortOrder]
    );
  }
}

export async function syncAdminsFromEnv(
  hashPasswordFn: (pw: string) => string,
  verifyPasswordFn: (pw: string, hash: string) => boolean
): Promise<void> {
  const a1Email = process.env['ADMIN1_EMAIL']?.trim().toLowerCase();
  const a1Pass = process.env['ADMIN1_PASSWORD'];
  const a2Email = process.env['ADMIN2_EMAIL']?.trim().toLowerCase();
  const a2Pass = process.env['ADMIN2_PASSWORD'];

  if (!a1Email || !a1Pass || !a2Email || !a2Pass) return;

  if (a1Email === a2Email) {
    throw new Error('ADMIN1_EMAIL and ADMIN2_EMAIL must be distinct email addresses.');
  }

  const adminSpecs: Array<{
    roleCode: 'ADMIN_1' | 'ADMIN_2';
    ownerScope: 'ADMIN_1' | 'ADMIN_2';
    fullName: string;
    email: string;
    password: string;
  }> = [
    { roleCode: 'ADMIN_1', ownerScope: 'ADMIN_1', fullName: 'Admin 1', email: a1Email, password: a1Pass },
    { roleCode: 'ADMIN_2', ownerScope: 'ADMIN_2', fullName: 'Admin 2', email: a2Email, password: a2Pass },
  ];

  await withTransaction(async () => {
    for (const spec of adminSpecs) {
      const existing = await queryOne(
        `SELECT id, username, email, password_hash, is_active FROM profiles WHERE role_code = $1`,
        [spec.roleCode]
      );

      if (!existing) {
        await query(
          `INSERT INTO profiles (username, email, full_name, role_code, owner_scope, password_hash, password_version)
           VALUES ($1, $2, $3, $4, $5, $6, 1)`,
          [spec.email, spec.email, spec.fullName, spec.roleCode, spec.ownerScope, hashPasswordFn(spec.password)]
        );
        continue;
      }

      const existingId = Number(existing['id']);
      const usernameChanged = String(existing['username']).toLowerCase() !== spec.email;
      const emailChanged = String(existing['email'] ?? '').toLowerCase() !== spec.email;
      const inactive = Number(existing['is_active']) !== 1;
      const passwordChanged = !verifyPasswordFn(spec.password, String(existing['password_hash']));

      if (usernameChanged || emailChanged || inactive || passwordChanged) {
        const nextHash = passwordChanged ? hashPasswordFn(spec.password) : String(existing['password_hash']);
        const bumpVersion = passwordChanged || inactive ? 1 : 0;
        await query(
          `UPDATE profiles
           SET username = $1,
               email = $2,
               password_hash = $3,
               is_active = 1,
               password_version = password_version + $4,
               updated_at = NOW()
           WHERE id = $5`,
          [spec.email, spec.email, nextHash, bumpVersion, existingId]
        );
      }
    }
  });
}

export async function ensureDatabaseReady(
  hashPasswordFn: (pw: string) => string,
  verifyPasswordFn: (pw: string, hash: string) => boolean
): Promise<void> {
  if (!initPromise) {
    initPromise = (async () => {
      await initSchema();
      await syncAdminsFromEnv(hashPasswordFn, verifyPasswordFn);
    })().catch((err) => {
      // Allow retry on subsequent requests if transient connection error occurred
      initPromise = null;
      throw err;
    });
  }
  return initPromise;
}

export async function closePool(): Promise<void> {
  if (poolInstance) {
    await poolInstance.end();
    poolInstance = null;
    initPromise = null;
  }
}
