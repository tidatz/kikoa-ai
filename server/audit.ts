import { auditLogs } from "../db/schema.ts";
import { asSystem } from "./db.ts";

export async function audit(entry: {
  actorId?: string | null; actorRole?: string | null; action: string;
  targetType?: string; targetId?: string; metadata?: Record<string, unknown>; ip?: string | null;
}) {
  try {
    await asSystem((tx) => tx.insert(auditLogs).values({
      actorId: entry.actorId ?? null, actorRole: entry.actorRole ?? null, action: entry.action,
      targetType: entry.targetType, targetId: entry.targetId, metadata: entry.metadata ?? {}, ip: entry.ip ?? null,
    }));
  } catch (e) {
    console.error("audit log write failed", entry.action, (e as Error).message);
  }
}
