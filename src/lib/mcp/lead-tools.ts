import { and, desc, eq, gte, inArray, sql, type SQL } from "drizzle-orm";
import {
    db, alimtalkSendLogs, emailSendLogs, memos, organizationMembers, partitions, prospectCalls, recordEvents, records, salesMeetings, users, workspaces,
} from "@/lib/db";
import type { ApiTokenInfo } from "@/lib/auth";
import { tokenAccessiblePartitions } from "@/lib/auth";
import { MEMO_KINDS, parseMemoInput } from "@/lib/leads/memo-input";
import { createMemo, listMemos } from "@/lib/leads/memos";
import { resolveLeadStatusSettings } from "@/lib/leads/statuses";
import { updateRecordData } from "@/lib/record-update";
import type { PartitionCategory } from "@/lib/partition-category";
import { ok, type ToolHandler } from "./types";
import { CATEGORY_LABELS, McpError, appLink, categoryOf, likeEscape, num, parseKst, requireRecord, str, tokenActor } from "./scope";

/**
 * 레코드 공통·리드관리 MCP 도구 — 찾기, 타임라인, 댓글(통화 기록), 리드 상태·담당자·다음 연락일.
 * 댓글 작성자는 토큰 주인이다 (화면에서도 그 사람 이름으로 보인다).
 */

const MEMO_KIND_LABELS: Record<string, string> = { call: "통화", mail: "메일", meeting: "미팅", sms: "문자", etc: "기타" };
const DUPLICATE_WINDOW_MS = 10 * 60_000;

/**
 * 통화·미팅 댓글의 고정 태그 — 자유 서술만 쌓이면 집계가 안 된다. 댓글 끝 「#태그」 한 줄로 저장해 get_call_insights가 센다.
 * (DB 칸을 만들기 전 단계 — 형식을 바꾸면 parseTagLine도 같이 바꾼다)
 */
export const CALL_TAGS = {
    result: ["관심 있음", "나중에 다시", "관심 없음", "안 받음", "번호 틀림", "계약·전환"],
    objections: ["가격", "시기 아님", "내부 인력 있음", "경쟁사 이용 중", "결정권 없음", "필요 없음", "신뢰 부족", "기타"],
} as const;
const TAG_PREFIX = "#태그";

function tagLine(tags: Record<string, unknown>) {
    const parts: string[] = [];
    const result = str(tags.result);
    if (result) {
        if (!(CALL_TAGS.result as readonly string[]).includes(result)) throw new McpError(`tags.result는 ${CALL_TAGS.result.join(", ")} 중 하나입니다.`);
        parts.push(`결과:${result}`);
    }
    if (tags.objections !== undefined) {
        const list = Array.isArray(tags.objections) ? tags.objections.map(String) : [];
        const bad = list.filter((o) => !(CALL_TAGS.objections as readonly string[]).includes(o));
        if (bad.length) throw new McpError(`tags.objections는 ${CALL_TAGS.objections.join(", ")} 중에서 고릅니다 (받은 값: ${bad.join(", ")})`);
        if (list.length) parts.push(`거절:${list.join(",")}`);
    }
    const clean = (v: unknown) => str(v)?.replace(/[|\n:]/g, " ").slice(0, 60);
    if (clean(tags.timing)) parts.push(`시기:${clean(tags.timing)}`);
    if (clean(tags.competitor)) parts.push(`경쟁사:${clean(tags.competitor)}`);
    if (typeof tags.decisionMaker === "boolean") parts.push(`결정권자:${tags.decisionMaker ? "예" : "아니오"}`);
    if (Array.isArray(tags.otherNeeds) && tags.otherNeeds.length) parts.push(`다른니즈:${tags.otherNeeds.map((n) => clean(n)).filter(Boolean).join(",")}`);
    return parts.length ? `${TAG_PREFIX} ${parts.join(" | ")}` : "";
}

/** 댓글 본문의 「#태그」 줄을 읽는다 */
export function parseTagLine(content: string): Record<string, string[]> | null {
    const line = content.split("\n").reverse().find((l) => l.startsWith(TAG_PREFIX));
    if (!line) return null;
    const out: Record<string, string[]> = {};
    for (const part of line.slice(TAG_PREFIX.length).split("|")) {
        const i = part.indexOf(":");
        if (i < 0) continue;
        out[part.slice(0, i).trim()] = part.slice(i + 1).split(",").map((v) => v.trim()).filter(Boolean);
    }
    return out;
}

/** 화면에서 그 레코드를 여는 주소 */
export function recordLink(category: PartitionCategory, recordId: number) {
    if (category === "lead") return appLink(`/leads?id=${recordId}`);
    if (category === "sales") return appLink(`/sales`);
    return appLink(`/records?id=${recordId}`);
}

const pick = (data: Record<string, unknown>, keys: string[]) => {
    for (const k of keys) {
        const v = data[k];
        if (typeof v === "string" && v.trim()) return v.trim();
    }
    return "";
};

/** 필드 key가 파티션마다 조금씩 달라 흔한 이름을 차례로 본다 */
export function summarizeData(data: Record<string, unknown>) {
    return {
        company: pick(data, ["companyName", "company", "회사명", "기업명", "company_name"]),
        person: pick(data, ["name", "contactName", "담당자", "이름", "contact_name"]),
        email: pick(data, ["email", "이메일", "contactEmail"]),
        phone: pick(data, ["phone", "전화번호", "연락처", "mobile"]),
        status: pick(data, ["status"]),
        owner: pick(data, ["owner"]),
        nextContactAt: pick(data, ["nextContactAt"]) || null,
    };
}

export const LEAD_TOOL_DEFINITIONS = [
    {
        name: "find_records",
        description: "회사명·담당자·이메일·전화번호로 모든 파티션(리드젠·리드관리·영업)에서 레코드를 찾는다. 새로 만들거나 기록을 남기기 전에 반드시 먼저 찾는다(중복 방지). 전화번호는 숫자만 비교한다.",
        inputSchema: {
            type: "object" as const,
            properties: {
                query: { type: "string", description: "찾을 말 (회사명, 이메일, 전화번호 등)" },
                category: { type: "string", enum: ["cold", "lead", "sales"], description: "cold=리드젠, lead=리드관리, sales=영업. 비우면 전부" },
                workspaceId: { type: "number", description: "사업부" },
                limit: { type: "number", description: "최대 50 (기본 20)" },
            },
            required: ["query"],
        },
    },
    {
        name: "get_record_timeline",
        description: "레코드 하나의 전체 맥락: 기본 정보 + 댓글(통화·미팅 기록) + 상태 변경 이력 + 받은 메일·알림톡 + 잠재리드 전화 + 영업 미팅을 시간순으로. 통화 전 준비나 요약에 쓴다.",
        inputSchema: {
            type: "object" as const,
            properties: {
                recordId: { type: "number", description: "레코드 ID" },
                limit: { type: "number", description: "항목별 최대 개수 (기본 20)" },
            },
            required: ["recordId"],
        },
    },
    {
        name: "add_memo",
        description: "리드·영업·잠재리드 레코드에 댓글(히스토리)을 남긴다. 통화 녹음 요약은 kind='call'. 작성자는 토큰 주인. 다음 연락일을 주면 레코드의 다음 연락일도 바뀐다. 같은 내용을 10분 안에 다시 올리면 새로 만들지 않는다. 본문 형식은 get_guide('memo')를 따른다.",
        inputSchema: {
            type: "object" as const,
            properties: {
                recordId: { type: "number", description: "레코드 ID (find_records로 찾기)" },
                kind: { type: "string", enum: [...MEMO_KINDS], description: "call=통화, mail=메일, meeting=미팅, sms=문자, etc=기타" },
                content: { type: "string", description: "댓글 본문" },
                nextContactAt: { type: "string", description: "다음 연락일 YYYY-MM-DD 또는 ISO (선택)" },
                tags: {
                    type: "object",
                    description: `통화·미팅이면 꼭 넣는 고정 태그 — {result: ${CALL_TAGS.result.join("/")}, objections: [${CALL_TAGS.objections.join("/")}], timing?: "내년 상반기" 등, competitor?: 이름, decisionMaker?: true/false, otherNeeds?: [다른 사업부 니즈, 예: "백오피스랩"]}. 통화에서 실제로 나온 것만.`,
                },
            },
            required: ["recordId", "kind", "content"],
        },
    },
    {
        name: "get_call_insights",
        description: "통화·미팅 댓글의 #태그를 모아 본다 — 결과 분포, 거절 사유 순위, 경쟁사, 시기, 다른 사업부 니즈(교차 판매 신호, 기업 목록 포함). 실험 가설·콘텐츠 주제·지시사항 개선의 재료.",
        inputSchema: {
            type: "object" as const,
            properties: {
                workspaceId: { type: "number", description: "사업부 (비우면 토큰 범위 전체)" },
                days: { type: "number", description: "최근 며칠 (기본 90, 최대 730)" },
            },
        },
    },
    {
        name: "list_leads",
        description: "리드관리의 리드 목록. 사업부·대응상태·담당자로 거르고, due='today'면 오늘까지 연락해야 할 리드(다음 연락일이 오늘이거나 지난 것, 전환·종료 제외)만 본다.",
        inputSchema: {
            type: "object" as const,
            properties: {
                workspaceId: { type: "number", description: "사업부" },
                status: { type: "string", description: "대응상태 (예: 신규, 연락 중, 핵심)" },
                owner: { type: "string", description: "'me'면 토큰 주인 담당, 또는 담당자 userId" },
                due: { type: "string", enum: ["today"], description: "오늘까지 연락할 리드만" },
                search: { type: "string", description: "회사명·이메일 등 검색어" },
                limit: { type: "number", description: "최대 100 (기본 30)" },
            },
        },
    },
    {
        name: "update_lead",
        description: "리드의 대응상태·담당자·다음 연락일을 바꾼다 (상태 변경 이력이 남는다). 상태가 바뀌어도 자동 알림톡·메일은 나가지 않는다 — 필요하면 사람이 화면에서 바꾼다. 상태는 그 사업부에서 켜 둔 값만 된다(whoami의 leadStatuses).",
        inputSchema: {
            type: "object" as const,
            properties: {
                recordId: { type: "number", description: "리드 레코드 ID" },
                status: { type: "string", description: "대응상태" },
                ownerUserId: { type: "string", description: "담당자 userId ('me'면 토큰 주인, ''면 비우기)" },
                nextContactAt: { type: "string", description: "다음 연락일 YYYY-MM-DD ('' 이면 비우기)" },
            },
            required: ["recordId"],
        },
    },
];

/** 날짜만 주면 한국 시간 오전 9시, 시간대 없는 시각은 한국 시간 */
export const parseDay = parseKst;

async function partitionScope(tokenInfo: ApiTokenInfo, conds: SQL[]) {
    const scope = await tokenAccessiblePartitions(tokenInfo);
    if (!scope) return true;
    if (!scope.partitionIds.length) return false;
    conds.push(inArray(records.partitionId, scope.partitionIds));
    return true;
}

async function leadStatusesOf(workspaceId: number) {
    const [ws] = await db.select({ settings: workspaces.settings }).from(workspaces).where(eq(workspaces.id, workspaceId));
    return resolveLeadStatusSettings(ws?.settings?.leadStatuses).filter((s) => s.enabled).map((s) => s.label);
}

export function createLeadToolHandlers(): Record<string, ToolHandler> {
    return {
        find_records: async (args, tokenInfo) => {
            const query = str(args.query);
            if (!query || query.length < 2) throw new McpError("query를 두 글자 이상 주세요.");
            const limit = Math.min(Math.max(num(args.limit) ?? 20, 1), 50);
            const conds: SQL[] = [eq(records.orgId, tokenInfo.orgId)];
            if (!(await partitionScope(tokenInfo, conds))) return ok({ count: 0, records: [] });
            const category = str(args.category);
            if (category) conds.push(sql`COALESCE(${partitions.category}, 'cold') = ${category}`);
            const workspaceId = num(args.workspaceId);
            if (workspaceId) conds.push(eq(records.workspaceId, workspaceId));
            const digits = query.replace(/\D/g, "");
            const text = sql`${records.data}::text ILIKE ${`%${likeEscape(query)}%`}`;
            // 전화번호는 전화 칸들만 숫자로 바꿔 비교한다 (전체 data를 훑으면 수십 초 걸린다)
            const phoneDigits = sql`regexp_replace(concat_ws(' ', ${records.data}->>'phone', ${records.data}->>'연락처', ${records.data}->>'전화번호', ${records.data}->>'mobile', ${records.data}->>'contactPhone'), '[^0-9 ]', '', 'g')`;
            conds.push(digits.length >= 7 ? sql`(${text} OR ${phoneDigits} LIKE ${`%${digits}%`})` : text);
            const rows = await db
                .select({ id: records.id, data: records.data, createdAt: records.createdAt, partitionId: records.partitionId, partitionName: partitions.name, category: partitions.category, workspaceId: records.workspaceId, workspaceName: workspaces.name })
                .from(records)
                .innerJoin(partitions, eq(partitions.id, records.partitionId))
                .innerJoin(workspaces, eq(workspaces.id, records.workspaceId))
                .where(and(...conds))
                .orderBy(desc(records.createdAt))
                .limit(limit);
            return ok({
                count: rows.length,
                records: rows.map((r) => {
                    const cat = categoryOf(r.category);
                    return {
                        recordId: r.id,
                        area: CATEGORY_LABELS[cat],
                        category: cat,
                        workspace: r.workspaceName,
                        workspaceId: r.workspaceId,
                        partition: r.partitionName,
                        partitionId: r.partitionId,
                        ...summarizeData(r.data as Record<string, unknown>),
                        createdAt: r.createdAt,
                        link: recordLink(cat, r.id),
                    };
                }),
            });
        },

        get_record_timeline: async (args, tokenInfo) => {
            const { record, partition, workspaceName, category } = await requireRecord(tokenInfo, args.recordId, "read");
            const limit = Math.min(Math.max(num(args.limit) ?? 20, 1), 100);
            const id = record.id;
            const [memoRows, events, mails, talks, calls, meetings] = await Promise.all([
                listMemos(id, limit),
                db.select().from(recordEvents).where(and(eq(recordEvents.recordId, id), eq(recordEvents.orgId, tokenInfo.orgId))).orderBy(desc(recordEvents.occurredAt)).limit(limit),
                db.select({ at: emailSendLogs.sentAt, subject: emailSendLogs.subject, status: emailSendLogs.status, trigger: emailSendLogs.triggerType })
                    .from(emailSendLogs).where(and(eq(emailSendLogs.recordId, id), eq(emailSendLogs.orgId, tokenInfo.orgId))).orderBy(desc(emailSendLogs.sentAt)).limit(limit),
                db.select({ at: alimtalkSendLogs.sentAt, template: alimtalkSendLogs.templateName, status: alimtalkSendLogs.status })
                    .from(alimtalkSendLogs).where(and(eq(alimtalkSendLogs.recordId, id), eq(alimtalkSendLogs.orgId, tokenInfo.orgId))).orderBy(desc(alimtalkSendLogs.sentAt)).limit(limit),
                db.select().from(prospectCalls).where(and(eq(prospectCalls.recordId, id), eq(prospectCalls.orgId, tokenInfo.orgId))).orderBy(desc(prospectCalls.dueAt)).limit(limit),
                db.select({ id: salesMeetings.id, metAt: salesMeetings.metAt, title: salesMeetings.title, summary: salesMeetings.summary, notes: salesMeetings.notes })
                    .from(salesMeetings).where(and(eq(salesMeetings.recordId, id), eq(salesMeetings.orgId, tokenInfo.orgId))).orderBy(desc(salesMeetings.metAt)).limit(limit),
            ]);
            return ok({
                record: {
                    recordId: id, area: CATEGORY_LABELS[category], workspace: workspaceName, partition: partition.name,
                    ...summarizeData(record.data as Record<string, unknown>), data: record.data, createdAt: record.createdAt, link: recordLink(category, id),
                },
                memos: memoRows.map((m) => ({ id: m.id, at: m.createdAt, kind: m.kind ? MEMO_KIND_LABELS[m.kind] ?? m.kind : null, by: m.userName, content: m.content, nextContactAt: m.nextContactAt, attachments: m.attachments?.length ?? 0 })),
                changes: events.map((e) => ({ at: e.occurredAt, type: e.type, label: e.label, meta: e.meta })),
                emails: mails,
                alimtalk: talks,
                prospectCalls: calls.map((c) => ({ id: c.id, dueAt: c.dueAt, status: c.status, result: c.result, doneAt: c.doneAt, doneBy: c.doneByName })),
                salesMeetings: meetings,
            });
        },

        add_memo: async (args, tokenInfo) => {
            const { record, category } = await requireRecord(tokenInfo, args.recordId, "update");
            const tags = args.tags && typeof args.tags === "object" ? tagLine(args.tags as Record<string, unknown>) : "";
            if ((args.kind === "call" || args.kind === "meeting") && !tags) throw new McpError("통화·미팅 댓글에는 tags(최소 result)를 넣어 주세요. get_guide('memo') 참고.");
            const parsed = parseMemoInput({ content: tags ? `${String(args.content ?? "").trim()}\n\n${tags}` : args.content, kind: args.kind, nextContactAt: args.nextContactAt ? parseDay(String(args.nextContactAt))?.toISOString() ?? "invalid" : null });
            if (!parsed.ok) throw new McpError(parsed.error);
            if (!parsed.value.kind) throw new McpError(`kind를 정해 주세요: ${MEMO_KINDS.join(", ")}`);
            const actor = await tokenActor(tokenInfo);
            const [dupe] = await db.select({ id: memos.id }).from(memos)
                .where(and(eq(memos.recordId, record.id), eq(memos.content, parsed.value.content), eq(memos.createdBy, actor.userId), gte(memos.createdAt, new Date(Date.now() - DUPLICATE_WINDOW_MS))))
                .limit(1);
            if (dupe) return ok({ memoId: dupe.id, duplicate: true, note: "같은 내용이 방금 올라가 있어 새로 만들지 않았습니다." });
            const memo = await createMemo(tokenInfo.orgId, record.id, actor.userId, parsed.value);
            if (!memo) throw new McpError("레코드를 찾을 수 없습니다.");
            return ok({ memoId: memo.id, by: actor.name, kind: MEMO_KIND_LABELS[memo.kind ?? ""] ?? memo.kind, nextContactAt: memo.nextContactAt, link: recordLink(category, record.id) });
        },

        get_call_insights: async (args, tokenInfo) => {
            const days = Math.min(Math.max(num(args.days) ?? 90, 1), 730);
            const conds: SQL[] = [eq(records.orgId, tokenInfo.orgId), inArray(memos.kind, ["call", "meeting"]), gte(memos.createdAt, new Date(Date.now() - days * 86_400_000))];
            if (!(await partitionScope(tokenInfo, conds))) return ok({ memos: 0 });
            const workspaceId = num(args.workspaceId);
            if (workspaceId) conds.push(eq(records.workspaceId, workspaceId));
            const rows = await db.select({ content: memos.content, recordId: memos.recordId, data: records.data, workspaceName: workspaces.name })
                .from(memos).innerJoin(records, eq(records.id, memos.recordId)).innerJoin(workspaces, eq(workspaces.id, records.workspaceId))
                .where(and(...conds)).limit(5000);
            const count = (m: Map<string, number>, k: string) => m.set(k, (m.get(k) ?? 0) + 1);
            const results = new Map<string, number>(), objections = new Map<string, number>(), competitors = new Map<string, number>(), timing = new Map<string, number>();
            const crossSell: { recordId: number; company: string; from: string; needs: string[] }[] = [];
            let tagged = 0;
            for (const r of rows) {
                const t = parseTagLine(r.content);
                if (!t) continue;
                tagged++;
                for (const v of t["결과"] ?? []) count(results, v);
                for (const v of t["거절"] ?? []) count(objections, v);
                for (const v of t["경쟁사"] ?? []) count(competitors, v);
                for (const v of t["시기"] ?? []) count(timing, v);
                if (t["다른니즈"]?.length) crossSell.push({ recordId: r.recordId, company: summarizeData(r.data as Record<string, unknown>).company, from: r.workspaceName, needs: t["다른니즈"] });
            }
            const top = (m: Map<string, number>) => [...m.entries()].sort((a, b) => b[1] - a[1]).map(([name, n]) => ({ name, n }));
            return ok({
                days, callAndMeetingMemos: rows.length, tagged, untagged: rows.length - tagged,
                results: top(results), objections: top(objections), competitors: top(competitors), timing: top(timing).slice(0, 20),
                crossSellSignals: crossSell.slice(0, 100),
                note: tagged < rows.length ? "태그 없는 통화 댓글은 집계에서 빠진다 — 앞으로 add_memo에 tags를 꼭 넣는다." : undefined,
            });
        },

        list_leads: async (args, tokenInfo) => {
            const limit = Math.min(Math.max(num(args.limit) ?? 30, 1), 100);
            const conds: SQL[] = [eq(records.orgId, tokenInfo.orgId), eq(partitions.category, "lead")];
            if (!(await partitionScope(tokenInfo, conds))) return ok({ count: 0, leads: [] });
            const workspaceId = num(args.workspaceId);
            if (workspaceId) conds.push(eq(records.workspaceId, workspaceId));
            const status = str(args.status);
            if (status) conds.push(sql`${records.data}->>'status' = ${status}`);
            const ownerArg = str(args.owner);
            if (ownerArg) conds.push(sql`${records.data}->>'owner' = ${ownerArg === "me" ? (await tokenActor(tokenInfo)).userId : ownerArg}`);
            if (args.due === "today") {
                // 형식이 맞는 값만 날짜로 바꾼다 — 한 건이라도 엉뚱한 값이 있으면 쿼리 전체가 깨지지 않게
                conds.push(sql`(CASE WHEN ${records.data}->>'nextContactAt' ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}' THEN (${records.data}->>'nextContactAt')::timestamptz END) < (date_trunc('day', now() AT TIME ZONE 'Asia/Seoul') + interval '1 day') AT TIME ZONE 'Asia/Seoul'`);
                conds.push(sql`COALESCE(${records.data}->>'status', '') NOT IN ('전환', '종료')`);
            }
            const search = str(args.search);
            if (search) conds.push(sql`${records.data}::text ILIKE ${`%${likeEscape(search)}%`}`);
            const rows = await db
                .select({
                    id: records.id, data: records.data, createdAt: records.createdAt, workspaceName: workspaces.name,
                    memoCount: sql<number>`(SELECT count(*)::int FROM memos m WHERE m.record_id = ${records.id})`,
                    lastMemoAt: sql<string | null>`(SELECT max(m.created_at) FROM memos m WHERE m.record_id = ${records.id})`,
                })
                .from(records)
                .innerJoin(partitions, eq(partitions.id, records.partitionId))
                .innerJoin(workspaces, eq(workspaces.id, records.workspaceId))
                .where(and(...conds))
                .orderBy(args.due === "today" ? sql`${records.data}->>'nextContactAt' ASC` : desc(records.createdAt))
                .limit(limit);
            const ownerIds = [...new Set(rows.map((r) => (r.data as Record<string, unknown>).owner).filter((v): v is string => typeof v === "string" && v.length > 0))];
            const owners = ownerIds.length ? await db.select({ id: users.id, name: users.name }).from(users).where(inArray(users.id, ownerIds)) : [];
            const ownerName = new Map(owners.map((o) => [o.id, o.name]));
            return ok({
                count: rows.length,
                leads: rows.map((r) => {
                    const s = summarizeData(r.data as Record<string, unknown>);
                    return { recordId: r.id, workspace: r.workspaceName, ...s, owner: s.owner ? ownerName.get(s.owner) ?? s.owner : null, memoCount: r.memoCount, lastMemoAt: r.lastMemoAt, createdAt: r.createdAt, link: recordLink("lead", r.id) };
                }),
            });
        },

        update_lead: async (args, tokenInfo) => {
            const { record, partition, category } = await requireRecord(tokenInfo, args.recordId, "update");
            if (category !== "lead") throw new McpError(`이 레코드는 ${CATEGORY_LABELS[category]} 레코드라 리드 상태를 바꿀 수 없습니다.`);
            const patch: Record<string, unknown> = {};
            const status = str(args.status);
            if (status) {
                const allowed = await leadStatusesOf(record.workspaceId);
                if (!allowed.includes(status)) throw new McpError(`「${status}」은 이 사업부에서 쓰는 상태가 아닙니다. 가능한 값: ${allowed.join(", ")}`);
                patch.status = status;
            }
            if (args.ownerUserId !== undefined) {
                const raw = String(args.ownerUserId);
                if (raw === "") patch.owner = "";
                else {
                    const ownerId = raw === "me" ? (await tokenActor(tokenInfo)).userId : raw;
                    if (!/^[0-9a-f-]{36}$/i.test(ownerId)) throw new McpError("담당자 userId 형식이 아닙니다. whoami의 members에서 고르세요.");
                    const [m] = await db.select({ id: organizationMembers.userId }).from(organizationMembers)
                        .where(and(eq(organizationMembers.organizationId, tokenInfo.orgId), eq(organizationMembers.userId, ownerId))).limit(1);
                    if (!m) throw new McpError("담당자를 찾을 수 없습니다. whoami의 members에서 userId를 고르세요.");
                    patch.owner = ownerId;
                }
            }
            if (args.nextContactAt !== undefined) {
                const raw = String(args.nextContactAt);
                if (raw === "") patch.nextContactAt = "";
                else {
                    const d = parseDay(raw);
                    if (!d) throw new McpError("nextContactAt은 YYYY-MM-DD 형식으로 주세요.");
                    patch.nextContactAt = d.toISOString();
                }
            }
            if (!Object.keys(patch).length) throw new McpError("바꿀 값(status, ownerUserId, nextContactAt)을 하나 이상 주세요.");
            const actor = await tokenActor(tokenInfo);
            // MCP 수정은 on_update 자동 발송(알림톡·메일)을 돌리지 않는다 — 발송은 사람이 화면에서
            const updated = await updateRecordData({ existing: record, partition, data: patch, actorId: actor.userId, skipTriggers: true });
            return ok({ recordId: updated.id, ...summarizeData(updated.data as Record<string, unknown>), link: recordLink("lead", updated.id) });
        },
    };
}

export { leadStatusesOf };
