import { neon, type NeonQueryFunction } from '@neondatabase/serverless';
import { DatabaseSync, type SQLInputValue } from 'node:sqlite';
import fs from 'node:fs';
import path from 'node:path';

export class DatabaseConfigError extends Error {
  statusCode = 503;
  constructor(
    message = 'Database not configured. Add DATABASE_URL (Neon PostgreSQL connection string) to your environment variables.'
  ) {
    super(message);
    this.name = 'DatabaseConfigError';
  }
}

export interface RegistrationRow {
  id: number;
  publicRef: string;
  uniqueId: string;
  fullName: string;
  email: string;
  phone: string;
  resourceType: 'Cow Dung' | 'Agricultural Residue' | 'Both';
  estimatedKg: number;
  address: string;
  latitude: number;
  longitude: number;
  hasGps: boolean;
  bioSlurryReturn: boolean;
  status: string;
  isVerified: boolean;
  smsStatus: 'Pending' | 'Sent' | 'Failed';
  smsMessageId: string;
  smsError: string;
  smsProvider: string;
  clusterId: string;
  clusterName: string;
  ownerUid: string;
  createdAt: string;
  updatedAt: string;
}

export interface ClusterRow {
  clusterId: string;
  clusterName: string;
  centroidLat: number;
  centroidLng: number;
  hasGps: boolean;
  totalKg: number;
  targetKg: number;
  submissionCount: number;
  readyForDispatch: boolean;
  updatedAt: string;
}

type SqlQuery = (
  strings: TemplateStringsArray,
  ...values: unknown[]
) => Promise<Record<string, unknown>[]>;

export type SqlClient = SqlQuery & {
  transaction(
    callback: (txn: SqlQuery) => Promise<Record<string, unknown>[]>[]
  ): Promise<Record<string, unknown>[][]>;
};

let cachedUrl = '';
let cachedSql: SqlClient | null = null;
let schemaInitPromise: Promise<void> | null = null;
let schemaInitUrl = '';

function isProductionRuntime(): boolean {
  return process.env.NODE_ENV === 'production' || process.env.VERCEL === '1';
}

export function isDatabaseConfigured(): boolean {
  return Boolean((process.env.DATABASE_URL || '').trim()) || !isProductionRuntime();
}

function translatePostgresSqlToSqlite(sqlText: string): string {
  return sqlText
    .replace(/\bSERIAL PRIMARY KEY\b/gi, 'INTEGER PRIMARY KEY AUTOINCREMENT')
    .replace(/\bDOUBLE PRECISION\b/gi, 'REAL')
    .replace(/\bTIMESTAMPTZ\b/gi, 'TEXT')
    .replace(/\bBOOLEAN\b/gi, 'INTEGER')
    .replace(/\bNOW\(\)/gi, 'CURRENT_TIMESTAMP')
    .replace(/\bBIGINT\b/gi, 'INTEGER');
}

function createLocalSqliteClient(databaseUrl: string): SqlClient {
  const dataDir = path.resolve(process.cwd(), 'data');
  fs.mkdirSync(dataDir, { recursive: true });
  const dbPath = path.join(dataDir, 'cow_dung_bank.sqlite');
  const db = new DatabaseSync(dbPath);

  const executeSql = (
    sqlText: string,
    normalizedParams: unknown[]
  ): Record<string, unknown>[] => {
    sqlText = translatePostgresSqlToSqlite(sqlText);
    const statement = db.prepare(sqlText);
    const params: SQLInputValue[] = normalizedParams.map((value) => {
      if (typeof value === 'boolean') return value ? 1 : 0;
      if (
        value === null ||
        typeof value === 'string' ||
        typeof value === 'number' ||
        typeof value === 'bigint'
      ) {
        return value;
      }
      throw new TypeError(`Unsupported SQLite parameter type: ${typeof value}`);
    });
    if (/^\s*(SELECT|PRAGMA|WITH)\b/i.test(sqlText)) {
      return statement.all(...params) as Record<string, unknown>[];
    }
    if (/\bRETURNING\b/i.test(sqlText)) {
      return statement.all(...params) as Record<string, unknown>[];
    }
    statement.run(...params);
    return [];
  };

  const executeTemplate = (
    strings: TemplateStringsArray,
    values: unknown[]
  ): Record<string, unknown>[] => {
    let sqlText = '';
    strings.forEach((part, index) => {
      sqlText += part;
      if (index < values.length) sqlText += '?';
    });
    return executeSql(sqlText, values);
  };

  const client = ((strings: TemplateStringsArray, ...values: unknown[]) =>
    Promise.resolve(executeTemplate(strings, values))) as SqlClient;

  client.transaction = async (
    callback: (txn: SqlQuery) => Promise<Record<string, unknown>[]>[]
  ): Promise<Record<string, unknown>[][]> => {
    const txn = ((strings: TemplateStringsArray, ...values: unknown[]) => {
      let sqlText = '';
      strings.forEach((part, index) => {
        sqlText += part;
        if (index < values.length) sqlText += '?';
      });
      sqlText = translatePostgresSqlToSqlite(sqlText);
      return Promise.resolve().then(() =>
        executeSql(sqlText, values)
      );
    }) as SqlQuery;

    const statements = callback(txn);
    db.exec('BEGIN');
    try {
      const results: Record<string, unknown>[][] = [];
      for (const statement of statements) {
        results.push(await statement);
      }
      db.exec('COMMIT');
      return results;
    } catch (error) {
      db.exec('ROLLBACK');
      throw error;
    }
  };

  return client;
}

function getRawSqlClient(): { sql: SqlClient; url: string } {
  const url = (process.env.DATABASE_URL || '').trim();
  if (!url && isProductionRuntime()) {
    throw new DatabaseConfigError();
  }
  const localUrl = url || 'sqlite://cow_dung_bank.sqlite';
  if (!cachedSql || cachedUrl !== url) {
    if (url) {
      const postgresSql = neon(url);
      cachedSql = postgresSql as unknown as SqlClient;
    } else {
      cachedSql = createLocalSqliteClient(localUrl);
    }
    cachedUrl = url;
    schemaInitPromise = null;
    schemaInitUrl = '';
  }
  return { sql: cachedSql, url };
}

export async function ensureSchemaInitialized(): Promise<void> {
  const { sql, url } = getRawSqlClient();
  if (!schemaInitPromise || schemaInitUrl !== url) {
    schemaInitUrl = url;
    schemaInitPromise = sql
      .transaction((txn) => [
        txn`
          CREATE TABLE IF NOT EXISTS registrations (
            id SERIAL PRIMARY KEY,
            public_ref TEXT NOT NULL UNIQUE,
            unique_id TEXT NOT NULL UNIQUE,
            full_name TEXT NOT NULL,
            email TEXT NOT NULL,
            phone TEXT NOT NULL,
            resource_type TEXT NOT NULL,
            estimated_kg DOUBLE PRECISION NOT NULL,
            address TEXT NOT NULL,
            latitude DOUBLE PRECISION NOT NULL DEFAULT 0,
            longitude DOUBLE PRECISION NOT NULL DEFAULT 0,
            has_gps BOOLEAN NOT NULL DEFAULT FALSE,
            bio_slurry_return BOOLEAN NOT NULL DEFAULT TRUE,
            status TEXT NOT NULL DEFAULT 'Pending Verification',
            is_verified BOOLEAN NOT NULL DEFAULT FALSE,
            sms_status TEXT NOT NULL DEFAULT 'Pending',
            sms_message_id TEXT NOT NULL DEFAULT '',
            sms_error TEXT NOT NULL DEFAULT '',
            sms_provider TEXT NOT NULL DEFAULT '',
            cluster_id TEXT NOT NULL,
            cluster_name TEXT NOT NULL,
            owner_uid TEXT NOT NULL DEFAULT '',
            created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
            updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
          )
        `,
        txn`CREATE INDEX IF NOT EXISTS idx_registrations_phone ON registrations(phone)`,
        txn`CREATE INDEX IF NOT EXISTS idx_registrations_owner ON registrations(owner_uid)`,
        txn`CREATE INDEX IF NOT EXISTS idx_registrations_cluster ON registrations(cluster_id)`,
        txn`CREATE INDEX IF NOT EXISTS idx_registrations_created ON registrations(created_at DESC)`,
        txn`
          CREATE TABLE IF NOT EXISTS clusters (
            cluster_id TEXT PRIMARY KEY,
            cluster_name TEXT NOT NULL,
            centroid_lat DOUBLE PRECISION NOT NULL DEFAULT 0,
            centroid_lng DOUBLE PRECISION NOT NULL DEFAULT 0,
            has_gps BOOLEAN NOT NULL DEFAULT FALSE,
            total_kg DOUBLE PRECISION NOT NULL DEFAULT 0,
            target_kg DOUBLE PRECISION NOT NULL DEFAULT 500,
            submission_count INTEGER NOT NULL DEFAULT 0,
            ready_for_dispatch BOOLEAN NOT NULL DEFAULT FALSE,
            updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
          )
        `,
        txn`
          CREATE TABLE IF NOT EXISTS sms_logs (
            id SERIAL PRIMARY KEY,
            registration_id INTEGER REFERENCES registrations(id) ON DELETE SET NULL,
            public_ref TEXT NOT NULL DEFAULT '',
            to_phone TEXT NOT NULL,
            message_type TEXT NOT NULL DEFAULT 'registration',
            provider TEXT NOT NULL DEFAULT '',
            status TEXT NOT NULL,
            message_id TEXT NOT NULL DEFAULT '',
            error TEXT NOT NULL DEFAULT '',
            created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
          )
        `,
        txn`CREATE INDEX IF NOT EXISTS idx_sms_logs_reg ON sms_logs(registration_id)`,
        txn`CREATE INDEX IF NOT EXISTS idx_sms_logs_created ON sms_logs(created_at DESC)`,
        txn`
          CREATE TABLE IF NOT EXISTS admin_config (
            key TEXT PRIMARY KEY,
            value TEXT NOT NULL,
            updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
          )
        `,
        txn`
          CREATE TABLE IF NOT EXISTS admin_sessions (
            token_hash TEXT PRIMARY KEY,
            expires_at BIGINT NOT NULL,
            created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
          )
        `,
        txn`CREATE INDEX IF NOT EXISTS idx_admin_sessions_exp ON admin_sessions(expires_at)`,
      ])
      .then(() => undefined)
      .catch((err) => {
        schemaInitPromise = null;
        schemaInitUrl = '';
        throw err;
      });
  }
  await schemaInitPromise;
}

export async function getDb(): Promise<SqlClient> {
  await ensureSchemaInitialized();
  return getRawSqlClient().sql;
}

function toIsoString(val: unknown): string {
  if (val instanceof Date) return val.toISOString();
  if (typeof val === 'string') return val;
  return new Date().toISOString();
}

export function mapRegistrationRow(row: Record<string, unknown>): RegistrationRow {
  return {
    id: Number(row.id),
    publicRef: String(row.public_ref ?? ''),
    uniqueId: String(row.unique_id ?? ''),
    fullName: String(row.full_name ?? ''),
    email: String(row.email ?? ''),
    phone: String(row.phone ?? ''),
    resourceType: String(row.resource_type ?? 'Cow Dung') as RegistrationRow['resourceType'],
    estimatedKg: Number(row.estimated_kg ?? 0),
    address: String(row.address ?? ''),
    latitude: Number(row.latitude ?? 0),
    longitude: Number(row.longitude ?? 0),
    hasGps: Boolean(row.has_gps),
    bioSlurryReturn: Boolean(row.bio_slurry_return),
    status: String(row.status ?? 'Pending Verification'),
    isVerified: Boolean(row.is_verified),
    smsStatus: String(row.sms_status ?? 'Pending') as RegistrationRow['smsStatus'],
    smsMessageId: String(row.sms_message_id ?? ''),
    smsError: String(row.sms_error ?? ''),
    smsProvider: String(row.sms_provider ?? ''),
    clusterId: String(row.cluster_id ?? ''),
    clusterName: String(row.cluster_name ?? ''),
    ownerUid: String(row.owner_uid ?? ''),
    createdAt: toIsoString(row.created_at),
    updatedAt: toIsoString(row.updated_at),
  };
}

export function mapClusterRow(row: Record<string, unknown>): ClusterRow {
  return {
    clusterId: String(row.cluster_id ?? ''),
    clusterName: String(row.cluster_name ?? ''),
    centroidLat: Number(row.centroid_lat ?? 0),
    centroidLng: Number(row.centroid_lng ?? 0),
    hasGps: Boolean(row.has_gps),
    totalKg: Number(row.total_kg ?? 0),
    targetKg: Number(row.target_kg ?? 500),
    submissionCount: Number(row.submission_count ?? 0),
    readyForDispatch: Boolean(row.ready_for_dispatch),
    updatedAt: toIsoString(row.updated_at),
  };
}
