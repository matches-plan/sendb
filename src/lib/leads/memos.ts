import { and, desc, eq } from "drizzle-orm";
import { db, memos, records, users } from "@/lib/db";
import type { parseMemoInput } from "./memo-input";

type MemoInput = Extract<ReturnType<typeof parseMemoInput>, { ok: true }>["value"];

/** 레코드(리드·영업·잠재리드)의 댓글 — 최신순, 쓴 사람 이름 포함 */
export async function listMemos(recordId: number, limit?: number) {
    const q = db
        .select({
            id: memos.id,
            content: memos.content,
            kind: memos.kind,
            attachments: memos.attachments,
            nextContactAt: memos.nextContactAt,
            createdAt: memos.createdAt,
            createdBy: memos.createdBy,
            userName: users.name,
        })
        .from(memos)
        .leftJoin(users, eq(memos.createdBy, users.id))
        .where(eq(memos.recordId, recordId))
        .orderBy(desc(memos.createdAt));
    return limit ? q.limit(limit) : q;
}

/**
 * 댓글 남기기 — 다음 연락일을 정하면 레코드의 "다음연락일" 칸도 같이 맞춘다 (리드 중요 탭 기준).
 * 레코드가 이 조직 것이 아니면 null.
 */
export async function createMemo(orgId: string, recordId: number, authorId: string | null, input: MemoInput) {
    const [record] = await db
        .select({ id: records.id, data: records.data })
        .from(records)
        .where(and(eq(records.id, recordId), eq(records.orgId, orgId)));
    if (!record) return null;

    const { content, kind, attachments, nextContactAt } = input;
    return db.transaction(async (tx) => {
        const [created] = await tx
            .insert(memos)
            .values({ recordId, content, kind, attachments, nextContactAt, createdBy: authorId })
            .returning();
        if (nextContactAt) {
            await tx
                .update(records)
                .set({
                    data: { ...(record.data as Record<string, unknown>), nextContactAt: nextContactAt.toISOString() },
                    updatedAt: new Date(),
                })
                .where(eq(records.id, recordId));
        }
        return created;
    });
}
