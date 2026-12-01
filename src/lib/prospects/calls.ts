/** 전화ToDo — 전화 목록·완료(통화 결과를 댓글로)·다시 전화·리드관리로 옮기기 */
import { and, asc, eq } from "drizzle-orm";
import { db, queryClient, fieldDefinitions, memos, partitions, prospectCalls, workspaces } from "../db";
import type { OrgRole } from "@/types";
import { createRecord, toRecordCreatePartition } from "../record-create";
import { partitionFieldsWhere } from "../partition-fields";
import { missingRequiredFields } from "../required-fields";
import { accessibleLeadPartitions } from "../leads/stats";
import { loadProspects } from "./profiles";
import { CALL_RESULTS, type CallResult } from "./rules";
import { ProspectRuleError, saveState } from "./store";

const DAY_MS = 86_400_000;
/** 완료한 전화는 최근 이만큼만 보여 준다 */
const DONE_DAYS = 30;
const kstDate = (d: Date) => new Date(d.getTime() + 9 * 3_600_000).toISOString().slice(0, 10);
/** 한국 시간 오늘 끝 — 기한이 이보다 이르면 「중요」 */
export const endOfTodayKst = (now = new Date()) => new Date(`${kstDate(now)}T23:59:59.999+09:00`);

export type Actor = { userId: string; name: string };

export interface CallRow {
    id: number;
    recordId: number;
    status: "todo" | "done" | "canceled";
    dueAt: string;
    script: string;
    ruleName: string | null;
    result: CallResult | null;
    doneAt: string | null;
    doneByName: string | null;
    createdByName: string | null;
    company: string;
    person: string;
    email: string;
    phone: string;
    phoneByAi: boolean;
    visits: number;
    lastVisitAt: string | null;
    topPages: string[];
    leadRecordId: number | null;
}

export async function listCalls(orgId: string, workspaceId: number, now = new Date()): Promise<CallRow[]> {
    const rows = await queryClient<{ id: number; record_id: number; status: CallRow["status"]; due_at: Date; script: string; rule_name: string | null; result: CallResult | null;
        done_at: Date | null; done_by_name: string | null; created_by_name: string | null; phone: string | null; lead_record_id: number | null }[]>`
        SELECT c.id, c.record_id, c.status, c.due_at, c.script, r.name AS rule_name, c.result, c.done_at, c.done_by_name, c.created_by_name,
            s.phone, s.lead_record_id
        FROM prospect_calls c
        LEFT JOIN prospect_rules r ON r.id = c.rule_id
        LEFT JOIN prospect_states s ON s.workspace_id = c.workspace_id AND s.record_id = c.record_id
        WHERE c.workspace_id = ${workspaceId} AND c.org_id = ${orgId}
          AND (c.status = 'todo' OR (c.status = 'done' AND c.done_at >= ${new Date(now.getTime() - DONE_DAYS * DAY_MS).toISOString()}))
        ORDER BY c.due_at, c.id`;
    if (!rows.length) return [];
    const profiles = await loadProspects(queryClient, { orgId, workspaceId, since: new Date(now.getTime() - 400 * DAY_MS), now, recordIds: [...new Set(rows.map((r) => r.record_id))] });
    const byRecord = new Map(profiles.map((p) => [p.recordId, p]));
    return rows.map((r) => {
        const p = byRecord.get(r.record_id);
        return {
            id: r.id, recordId: r.record_id, status: r.status, dueAt: new Date(r.due_at).toISOString(), script: r.script, ruleName: r.rule_name,
            result: r.result, doneAt: r.done_at ? new Date(r.done_at).toISOString() : null, doneByName: r.done_by_name, createdByName: r.created_by_name,
            company: p?.company ?? "", person: p?.person ?? "", email: p?.email ?? "",
            phone: p?.recordPhone || r.phone || "", phoneByAi: !p?.recordPhone && !!r.phone,
            visits: p?.visits ?? 0, lastVisitAt: p?.lastVisitAt ?? null,
            topPages: (p?.pages ?? []).slice(0, 3).map((x) => x.title || x.path),
            leadRecordId: r.lead_record_id,
        };
    });
}

/** 사업부별로 오늘까지 해야 하는(지난 것 포함) 전화 수 — 메뉴 빨간 표시 */
export async function dueCallCounts(orgId: string, now = new Date()) {
    const rows = await queryClient<{ workspace_id: number; n: number }[]>`
        SELECT c.workspace_id, COUNT(*)::int AS n FROM prospect_calls c JOIN workspaces w ON w.id = c.workspace_id
        WHERE c.org_id = ${orgId} AND c.status = 'todo' AND c.due_at <= ${endOfTodayKst(now).toISOString()} AND w.hidden_at IS NULL
        GROUP BY c.workspace_id`;
    return Object.fromEntries(rows.map((r) => [r.workspace_id, Number(r.n)])) as Record<number, number>;
}

async function getCall(orgId: string, id: number) {
    const [call] = await db.select().from(prospectCalls).where(and(eq(prospectCalls.id, id), eq(prospectCalls.orgId, orgId))).limit(1);
    return call ?? null;
}

/**
 * 전화 완료 — 통화 결과와 상담 내용을 그 기업 댓글(통화)로 남긴다. 다시 전화할 날을 고르면 그날 전화를 새로 올린다.
 * 전화 규칙 성과는 통화가 된 결과(CALL_RESULTS.connected)만 센다.
 */
export async function completeCall(orgId: string, id: number, input: { result: CallResult; note: string; nextDueAt: Date | null }, actor: Actor) {
    const call = await getCall(orgId, id);
    if (!call) throw new ProspectRuleError("전화를 찾지 못했어요.");
    if (call.status !== "todo") throw new ProspectRuleError("이미 완료한 전화예요.");
    const label = CALL_RESULTS[input.result].label;
    const note = input.note.trim();
    return db.transaction(async (tx) => {
        const [memo] = await tx.insert(memos).values({
            recordId: call.recordId, content: note ? `[${label}] ${note}` : `[${label}]`, kind: "call", createdBy: actor.userId, nextContactAt: input.nextDueAt,
        }).returning({ id: memos.id });
        const now = new Date();
        const [done] = await tx.update(prospectCalls).set({ status: "done", result: input.result, memoId: memo.id, doneAt: now, doneBy: actor.userId, doneByName: actor.name })
            .where(and(eq(prospectCalls.id, id), eq(prospectCalls.status, "todo"))).returning();
        if (!done) throw new ProspectRuleError("이미 완료한 전화예요.");
        if (input.nextDueAt) {
            await tx.insert(prospectCalls).values({
                orgId, workspaceId: call.workspaceId, recordId: call.recordId, ruleId: call.ruleId, runId: call.runId,
                dueAt: input.nextDueAt, script: call.script, createdByName: actor.name,
            });
        }
        return done;
    });
}

/** 전화할 일 직접 올리기 (기업 창에서) — 한 기업에 여러 건 올릴 수 있다 */
export async function addCall(orgId: string, workspaceId: number, recordId: number, dueAt: Date, actor: Actor) {
    const [row] = await db.insert(prospectCalls).values({ orgId, workspaceId, recordId, dueAt, createdByName: actor.name }).returning();
    return row;
}

/** 기업 창 체크 — 통화 결과 없이 완료로 바꾸거나 다시 남은 전화로 되돌린다 (결과를 남긴 통화 댓글은 그대로 둔다) */
export async function setCallDone(orgId: string, id: number, done: boolean, actor: Actor) {
    const call = await getCall(orgId, id);
    if (!call || call.status === "canceled") throw new ProspectRuleError("지운 전화예요.");
    const [row] = await db.update(prospectCalls).set(done
        ? { status: "done", doneAt: new Date(), doneBy: actor.userId, doneByName: actor.name }
        : { status: "todo", doneAt: null, doneBy: null, doneByName: null, result: null })
        .where(eq(prospectCalls.id, id)).returning();
    return row;
}

/** 전화 기한 바꾸기(남은 전화만)·지우기 */
export async function updateCall(orgId: string, id: number, patch: { dueAt?: Date; cancel?: boolean }) {
    const call = await getCall(orgId, id);
    if (!call || call.status === "canceled" || (patch.dueAt && call.status !== "todo")) throw new ProspectRuleError("남은 전화가 아니에요.");
    const [row] = await db.update(prospectCalls).set({
        ...(patch.dueAt ? { dueAt: patch.dueAt } : {}),
        ...(patch.cancel ? { status: "canceled", doneAt: new Date() } : {}),
    }).where(eq(prospectCalls.id, id)).returning();
    return row;
}

const pickKey = (keys: Set<string>, candidates: string[]) => candidates.find((k) => keys.has(k)) ?? null;

/**
 * 리드관리로 옮기기 — 그 사업부 리드함에 리드를 만들고 지금까지 남긴 댓글(통화 내용)을 옮긴다.
 * 리드가 생기면 이 기업은 「신청함」이 되어 자동 연락이 멈추고, 남은 전화는 뺀다.
 */
export async function moveToLead(user: { userId: string; orgId: string; role: OrgRole }, actorName: string, workspaceId: number, recordId: number) {
    const [profile] = await loadProspects(queryClient, { orgId: user.orgId, workspaceId, since: new Date(Date.now() - 400 * DAY_MS), recordIds: [recordId] });
    if (!profile) throw new ProspectRuleError("방문 기록이 있는 기업이 아니에요.");
    const [box] = await accessibleLeadPartitions(user, workspaceId);
    if (!box) throw new ProspectRuleError("이 사업부에 리드함이 없어요. 리드관리에서 먼저 리드함을 만들어 주세요.");
    const [partition] = await db.select().from(partitions).where(eq(partitions.id, box.id)).limit(1);
    const [ws] = await db.select({ defaultFieldTypeId: workspaces.defaultFieldTypeId }).from(workspaces).where(eq(workspaces.id, workspaceId)).limit(1);
    const fields = await db.select({ key: fieldDefinitions.key, label: fieldDefinitions.label, fieldType: fieldDefinitions.fieldType, cellType: fieldDefinitions.cellType, isRequired: fieldDefinitions.isRequired })
        .from(fieldDefinitions).where(partitionFieldsWhere(partition.fieldTypeId, ws?.defaultFieldTypeId ?? null, workspaceId))
        .orderBy(asc(fieldDefinitions.sortOrder), asc(fieldDefinitions.id));
    const keys = new Set(fields.map((f) => f.key));
    const [state] = await queryClient<{ phone: string | null; lead_record_id: number | null }[]>`SELECT phone, lead_record_id FROM prospect_states WHERE workspace_id = ${workspaceId} AND record_id = ${recordId}`;
    if (state?.lead_record_id) throw new ProspectRuleError("이미 리드관리로 옮긴 기업이에요.");
    const data: Record<string, unknown> = {};
    const put = (candidates: string[], value: string) => {
        const key = pickKey(keys, candidates);
        if (key && value) data[key] = value;
    };
    put(["companyName", "companyname", "company"], profile.company);
    put(["name", "contactName"], profile.person);
    put(["email"], profile.email);
    put(["phone", "contact"], profile.recordPhone || state?.phone || "");
    put(["source"], "잠재리드 전화");
    const [missing] = missingRequiredFields(fields, data);
    if (missing) throw new ProspectRuleError(`리드함의 필수 칸 「${missing.label}」을 채울 수 없어요. 리드관리에서 직접 추가해 주세요.`);

    const result = await createRecord({ orgId: user.orgId, partition: toRecordCreatePartition(partition), data, source: "screen", enforcePlanLimit: true });
    if (result.status === "plan_limit") throw new ProspectRuleError(`레코드 한도(${result.limit}건)를 넘었어요.`);
    if (result.status === "duplicate") throw new ProspectRuleError(`리드관리에 이미 있는 리드예요. (${result.fieldLabel}: ${result.value})`);
    const leadId = result.record.id;
    const now = new Date();
    await db.transaction(async (tx) => {
        // 통화 내용 댓글을 리드에도 남긴다 (작성자·시간 그대로)
        const comments = await tx.select().from(memos).where(eq(memos.recordId, recordId)).orderBy(asc(memos.createdAt));
        if (comments.length) await tx.insert(memos).values(comments.map((m) => ({
            recordId: leadId, content: m.content, kind: m.kind, attachments: m.attachments, nextContactAt: m.nextContactAt, createdBy: m.createdBy, createdAt: m.createdAt,
        })));
        await tx.update(prospectCalls).set({ status: "canceled", doneAt: now })
            .where(and(eq(prospectCalls.workspaceId, workspaceId), eq(prospectCalls.recordId, recordId), eq(prospectCalls.status, "todo")));
    });
    await saveState(user.orgId, workspaceId, recordId, { leadRecordId: leadId, movedAt: now, movedByName: actorName, updatedByName: actorName });
    return { leadRecordId: leadId, merged: result.status === "merged" };
}
