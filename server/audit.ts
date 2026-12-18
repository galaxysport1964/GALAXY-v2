import { db } from './db.ts';

export interface AuditEntry {
  userId?: number | null;
  usernameSnapshot?: string | null;
  roleSnapshot?: string | null;
  action: string;
  entityType: string;
  recordId?: string | number | null;
  previousValue?: unknown;
  newValue?: unknown;
  ipAddress?: string | null;
  deviceId?: number | null;
}

export function recordAudit(entry: AuditEntry): void {
  db.prepare(
    `INSERT INTO audit_logs (
      user_id, username_snapshot, role_snapshot, action, entity_type,
      record_id, previous_value, new_value, ip_address, device_id
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  ).run(
    entry.userId ?? null,
    entry.usernameSnapshot ?? null,
    entry.roleSnapshot ?? null,
    entry.action,
    entry.entityType,
    entry.recordId !== undefined && entry.recordId !== null ? String(entry.recordId) : null,
    entry.previousValue !== undefined ? JSON.stringify(entry.previousValue) : null,
    entry.newValue !== undefined ? JSON.stringify(entry.newValue) : null,
    entry.ipAddress ?? null,
    entry.deviceId ?? null
  );
}
