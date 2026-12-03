import { and, eq } from "drizzle-orm";
import { db, fieldDefinitions, records, workspaces } from "@/lib/db";
import type { DbRecord } from "@/lib/db";
import { dispatchAutoTriggers } from "@/lib/automation-dispatch";
import { broadcastToPartition } from "@/lib/sse";
import { insertRecordEvent } from "@/lib/record-events";
import { rematchVisitorsByRecord } from "@/lib/tracker/match-record";

/**
 * 레코드 data 고치기 — 화면(PATCH /api/records/[id])과 MCP가 같은 길을 탄다.
 * 병합 저장 → 추적 필드(track_history) 변경 이력 → on_update 자동화 → 실시간 갱신 → 방문자 재연결.
 */
export async function updateRecordData(params: {
    existing: DbRecord;
    partition: { id: number; workspaceId: number; fieldTypeId: number | null };
    data: Record<string, unknown>;
    actorId: string | null;
    sessionId?: string;
    /** MCP 등 사람이 화면에서 누르지 않은 수정 — on_update 자동 발송(알림톡·메일)을 돌리지 않는다 */
    skipTriggers?: boolean;
}) {
    const { existing, partition, actorId } = params;
    // 시스템 매핑 필드 key는 data에 저장하지 않음 (읽기 전용 — records의 시스템 컬럼이 단일 진실원천)
    const sanitized = { ...params.data };
    for (const k of ["registeredAt", "createdAt", "updatedAt"]) delete sanitized[k];

    // 변경 이력 추적 대상 필드 (partition.fieldTypeId → 없으면 workspace.defaultFieldTypeId)
    let typeId = partition.fieldTypeId ?? null;
    if (!typeId) {
        const [ws] = await db.select({ defaultFieldTypeId: workspaces.defaultFieldTypeId }).from(workspaces).where(eq(workspaces.id, partition.workspaceId));
        typeId = ws?.defaultFieldTypeId ?? null;
    }
    const trackedFields = typeId
        ? await db.select({ key: fieldDefinitions.key }).from(fieldDefinitions)
            .where(and(eq(fieldDefinitions.fieldTypeId, typeId), eq(fieldDefinitions.trackHistory, 1)))
        : [];

    const before = existing.data as Record<string, unknown>;
    const merged = { ...before, ...sanitized };
    const updated = await db.transaction(async (tx) => {
        const [row] = await tx.update(records).set({ data: merged, updatedAt: new Date() }).where(eq(records.id, existing.id)).returning();
        for (const { key } of trackedFields) {
            if (!(key in sanitized)) continue;
            const fromVal = before[key];
            const toVal = sanitized[key];
            if (toVal === fromVal || toVal === undefined) continue;
            await insertRecordEvent({
                orgId: existing.orgId,
                recordId: existing.id,
                event: { type: key, label: String(toVal ?? ""), occurredAt: new Date(), meta: { field: key, from: fromVal ?? null, to: toVal ?? null, by: actorId } },
            }, tx);
        }
        return row;
    });

    if (!params.skipTriggers) dispatchAutoTriggers({ record: updated, partitionId: updated.partitionId, triggerType: "on_update", orgId: updated.orgId });
    broadcastToPartition(updated.partitionId, "record:updated", { partitionId: updated.partitionId, recordId: updated.id }, params.sessionId as string);
    // 이메일·식별값이 채워지면 이미 식별된 방문자를 연결한다 (UX-284) — 응답을 기다리게 하지 않는다
    rematchVisitorsByRecord({ orgId: updated.orgId, workspaceId: updated.workspaceId, recordId: updated.id, data: updated.data as Record<string, unknown> })
        .catch((err) => console.error("rematchVisitorsByRecord error:", err));
    return updated;
}
