import { scopedEmailLogsQuery, type ScopedEmailLog } from "./scoped-email-logs";
import { kstRecentDaysStart } from "@/lib/kst";
import { openSignalsForSendLogs, EMPTY_OPEN_SIGNAL } from "@/lib/email-open-signals";
import { clickSignalsForSendLogs, EMPTY_CLICK_SIGNAL } from "@/lib/email-click-signals";
import {
    db,
    workspaces,
    partitions,
    records,
    alimtalkSendLogs,
    emailSendLogs,
    folders,
} from "@/lib/db";
import { eq, and, desc, gte, inArray, sql } from "drizzle-orm";
import { checkTokenAccess, tokenAccessiblePartitions } from "@/lib/auth";
import { createRecord, toRecordCreatePartition } from "@/lib/record-create";

import { ok, err, type ToolHandler } from "./types";
import { TRACKER_TOOL_DEFINITIONS, createTrackerToolHandlers } from "./tracker-tools";
import { GUIDE_TOOL_DEFINITIONS, createGuideToolHandlers } from "./guide-tools";
import { LEAD_TOOL_DEFINITIONS, createLeadToolHandlers } from "./lead-tools";
import { PROSPECT_TOOL_DEFINITIONS, createProspectToolHandlers } from "./prospect-tools";
import { COLDMAIL_TOOL_DEFINITIONS, createColdmailToolHandlers } from "./coldmail-tools";
import { SALES_FORM_TOOL_DEFINITIONS, createSalesFormToolHandlers } from "./sales-form-tools";
import { CUSTOMER_TOOL_DEFINITIONS, createCustomerToolHandlers } from "./customer-tools";
import { requireRecord } from "./scope";
import { updateRecordData } from "@/lib/record-update";

// ── Tool Definitions (for tools/list) ──

export const TOOL_DEFINITIONS = [
    ...GUIDE_TOOL_DEFINITIONS,
    ...LEAD_TOOL_DEFINITIONS,
    {
        name: "list_workspaces",
        description: "워크스페이스 목록을 조회합니다.",
        inputSchema: { type: "object" as const, properties: {} },
    },
    {
        name: "list_partitions",
        description: "파티션 목록을 조회합니다. category: cold=리드젠(콜드메일 대상), lead=리드관리, sales=영업. workspaceId로 필터링할 수 있습니다.",
        inputSchema: {
            type: "object" as const,
            properties: {
                workspaceId: { type: "number", description: "워크스페이스 ID로 필터링" },
            },
        },
    },
    {
        name: "list_records",
        description: "레코드 목록을 조회합니다. 파티션 ID가 필요합니다.",
        inputSchema: {
            type: "object" as const,
            properties: {
                partitionId: { type: "number", description: "파티션 ID (필수)" },
                page: { type: "number", description: "페이지 번호", default: 1 },
                pageSize: { type: "number", description: "페이지 크기 (최대 100)", default: 20 },
                search: { type: "string", description: "검색어" },
            },
            required: ["partitionId"],
        },
    },
    {
        name: "get_record",
        description: "레코드 상세 정보를 조회합니다.",
        inputSchema: {
            type: "object" as const,
            properties: {
                recordId: { type: "number", description: "레코드 ID" },
            },
            required: ["recordId"],
        },
    },
    {
        name: "create_record",
        description: "새 레코드를 생성합니다.",
        inputSchema: {
            type: "object" as const,
            properties: {
                partitionId: { type: "number", description: "파티션 ID" },
                data: { type: "object", description: "레코드 데이터 (필드명: 값)" },
            },
            required: ["partitionId", "data"],
        },
    },
    {
        name: "update_record",
        description: "레코드 data를 수정합니다. 전달된 필드만 바뀌고 변경 이력이 남습니다(자동 알림톡·메일은 돌지 않음). 리드의 상태·담당자·다음 연락일은 update_lead를 쓰세요.",
        inputSchema: {
            type: "object" as const,
            properties: {
                recordId: { type: "number", description: "레코드 ID" },
                data: { type: "object", description: "업데이트할 필드 (필드명: 값)" },
            },
            required: ["recordId", "data"],
        },
    },
    {
        name: "delete_record",
        description: "레코드를 삭제합니다. 리드관리·영업 레코드는 댓글 히스토리가 함께 지워지므로 MCP로 지울 수 없습니다(화면에서).",
        inputSchema: {
            type: "object" as const,
            properties: {
                recordId: { type: "number", description: "레코드 ID" },
            },
            required: ["recordId"],
        },
    },
    {
        name: "list_email_logs",
        description: "이메일 발송 이력을 조회합니다. clickCount는 사람 클릭 수입니다(메일 보안 검사기 같은 봇 클릭은 빼고 셉니다). botClickCount는 봇으로 판정된 클릭 수입니다. openCount는 사람 오픈 추정 수(오픈 픽셀 요청 중 발송 60초 안과 검사기 UA를 뺀 수), machineOpenCount는 기계 오픈으로 본 수입니다. 오픈은 추정치입니다 — 이미지를 막으면 빠지고 Apple 메일은 열지 않아도 잡힐 수 있습니다. openTracked가 false인 발송은 픽셀이 없어 오픈을 알 수 없습니다.",
        inputSchema: {
            type: "object" as const,
            properties: {
                partitionId: { type: "number", description: "파티션 ID로 필터링" },
                page: { type: "number", description: "페이지 번호", default: 1 },
                pageSize: { type: "number", description: "페이지 크기 (최대 100)", default: 20 },
                status: { type: "string", description: "상태 필터 (sent/failed/pending)" },
            },
        },
    },
    {
        name: "list_alimtalk_logs",
        description: "알림톡 발송 이력을 조회합니다.",
        inputSchema: {
            type: "object" as const,
            properties: {
                partitionId: { type: "number", description: "파티션 ID로 필터링" },
                page: { type: "number", description: "페이지 번호", default: 1 },
                pageSize: { type: "number", description: "페이지 크기 (최대 100)", default: 20 },
                status: { type: "string", description: "상태 필터 (sent/failed/pending)" },
            },
        },
    },
    {
        name: "get_analytics",
        description: "발송 통계를 조회합니다. 오늘(KST 0시부터)의 알림톡/이메일 발송 현황과 레코드 수를 반환합니다.",
        inputSchema: { type: "object" as const, properties: {} },
    },
    ...TRACKER_TOOL_DEFINITIONS,
    ...PROSPECT_TOOL_DEFINITIONS,
    ...COLDMAIL_TOOL_DEFINITIONS,
    ...SALES_FORM_TOOL_DEFINITIONS,
    ...CUSTOMER_TOOL_DEFINITIONS,
];

// ── Tool Handlers ──

export function createMcpToolHandlers(): Record<string, ToolHandler> {
    return {
        list_workspaces: async (_args, tokenInfo) => {
            // 범위 제한 토큰은 접근 가능한 워크스페이스만 보여준다(v1/partitions와 같은 범위)
            const scope = await tokenAccessiblePartitions(tokenInfo);
            if (scope && scope.workspaceIds.length === 0) return ok([]);
            const result = await db
                .select({
                    id: workspaces.id,
                    name: workspaces.name,
                    description: workspaces.description,
                    icon: workspaces.icon,
                    createdAt: workspaces.createdAt,
                })
                .from(workspaces)
                .where(and(eq(workspaces.orgId, tokenInfo.orgId), scope ? inArray(workspaces.id, scope.workspaceIds) : undefined))
                .orderBy(workspaces.name);
            return ok(result);
        },

        list_partitions: async (args, tokenInfo) => {
            const workspaceId = args.workspaceId as number | undefined;
            const conditions = [eq(workspaces.orgId, tokenInfo.orgId)];
            if (workspaceId) conditions.push(eq(partitions.workspaceId, workspaceId));
            const scope = await tokenAccessiblePartitions(tokenInfo);
            if (scope) {
                if (scope.partitionIds.length === 0) return ok([]);
                conditions.push(inArray(partitions.id, scope.partitionIds));
            }

            const result = await db
                .select({
                    id: partitions.id,
                    name: partitions.name,
                    workspaceId: partitions.workspaceId,
                    workspaceName: workspaces.name,
                    category: partitions.category,
                    folderId: partitions.folderId,
                    folderName: folders.name,
                    createdAt: partitions.createdAt,
                })
                .from(partitions)
                .innerJoin(workspaces, eq(partitions.workspaceId, workspaces.id))
                .leftJoin(folders, eq(partitions.folderId, folders.id))
                .where(and(...conditions))
                .orderBy(workspaces.name, partitions.name);
            return ok(result);
        },

        list_records: async (args, tokenInfo) => {
            const partitionId = args.partitionId as number;
            const page = (args.page as number) || 1;
            const pageSize = Math.min((args.pageSize as number) || 20, 100);
            const search = args.search as string | undefined;

            const hasAccess = await checkTokenAccess(tokenInfo, partitionId, "read");
            if (!hasAccess) return err("이 파티션에 대한 접근 권한이 없습니다.");

            const conditions = [
                eq(records.orgId, tokenInfo.orgId),
                eq(records.partitionId, partitionId),
            ];
            if (search) {
                conditions.push(sql`${records.data}::text ILIKE ${'%' + search + '%'}`);
            }

            const whereClause = and(...conditions);
            const [countResult] = await db.select({ count: sql<number>`count(*)::int` }).from(records).where(whereClause);

            const rows = await db
                .select()
                .from(records)
                .where(whereClause)
                .orderBy(desc(records.createdAt))
                .limit(pageSize)
                .offset((page - 1) * pageSize);

            return ok({
                totalCount: countResult?.count ?? 0,
                page,
                pageSize,
                records: rows.map(r => ({
                    id: r.id, partitionId: r.partitionId, integratedCode: r.integratedCode,
                    data: r.data, createdAt: r.createdAt, updatedAt: r.updatedAt,
                })),
            });
        },

        get_record: async (args, tokenInfo) => {
            const recordId = args.recordId as number;
            const [record] = await db.select().from(records)
                .where(and(eq(records.id, recordId), eq(records.orgId, tokenInfo.orgId))).limit(1);
            if (!record) return err("레코드를 찾을 수 없습니다.");

            const hasAccess = await checkTokenAccess(tokenInfo, record.partitionId, "read");
            if (!hasAccess) return err("이 레코드에 대한 접근 권한이 없습니다.");

            return ok({
                id: record.id, partitionId: record.partitionId, workspaceId: record.workspaceId,
                integratedCode: record.integratedCode, data: record.data,
                createdAt: record.createdAt, updatedAt: record.updatedAt,
            });
        },

        create_record: async (args, tokenInfo) => {
            const partitionId = args.partitionId as number;
            const data = args.data as Record<string, unknown>;
            if (!data || typeof data !== "object" || Array.isArray(data)) return err("레코드 데이터(data)가 필요합니다.");

            const hasAccess = await checkTokenAccess(tokenInfo, partitionId, "create");
            if (!hasAccess) return err("레코드 생성 권한이 없습니다.");

            const [row] = await db.select({ partition: partitions })
                .from(partitions)
                .innerJoin(workspaces, eq(workspaces.id, partitions.workspaceId))
                .where(and(eq(partitions.id, partitionId), eq(workspaces.orgId, tokenInfo.orgId)))
                .limit(1);
            if (!row) return err("파티션을 찾을 수 없습니다.");

            // 다른 유입 경로와 같은 생성 함수 — 한도·중복 정책·통합코드·분배·기본값·자동화·실시간 갱신 (UX-038)
            const result = await createRecord({
                orgId: tokenInfo.orgId,
                partition: toRecordCreatePartition(row.partition),
                data,
                source: "mcp",
                enforcePlanLimit: true,
            });
            if (result.status === "plan_limit") {
                return err(`레코드 한도(${result.limit}건)를 초과했습니다. 플랜 업그레이드가 필요합니다.`);
            }
            if (result.status === "duplicate") {
                return err(`중복된 데이터가 존재합니다. (${result.fieldLabel}: ${result.value})`);
            }

            const saved = result.record;
            return ok({
                id: saved.id, partitionId: saved.partitionId, integratedCode: saved.integratedCode,
                data: saved.data, createdAt: saved.createdAt, merged: result.status === "merged",
            });
        },

        update_record: async (args, tokenInfo) => {
            const data = args.data as Record<string, unknown>;
            if (!data || typeof data !== "object" || Array.isArray(data)) return err("수정할 데이터(data)가 필요합니다.");
            const { record, partition, category } = await requireRecord(tokenInfo, args.recordId, "update");
            if (category === "lead" && ["status", "owner", "nextContactAt"].some((k) => k in data)) {
                return err("리드의 상태·담당자·다음 연락일은 update_lead로 바꾸세요 (허용된 값인지 확인합니다).");
            }
            // MCP 수정은 on_update 자동 발송(알림톡·메일)을 돌리지 않는다
            const updated = await updateRecordData({ existing: record, partition, data, actorId: tokenInfo.userId ?? null, skipTriggers: true });
            return ok({ id: updated.id, data: updated.data, updatedAt: updated.updatedAt });
        },

        delete_record: async (args, tokenInfo) => {
            const recordId = args.recordId as number;
            const [record] = await db.select({ partitionId: records.partitionId, category: partitions.category }).from(records)
                .innerJoin(partitions, eq(partitions.id, records.partitionId))
                .where(and(eq(records.id, recordId), eq(records.orgId, tokenInfo.orgId))).limit(1);
            if (!record) return err("레코드를 찾을 수 없습니다.");
            if (record.category === "lead" || record.category === "sales") {
                return err("리드관리·영업 레코드는 댓글 히스토리가 함께 지워져 MCP로 삭제할 수 없습니다. 화면에서 지워 주세요.");
            }

            const hasAccess = await checkTokenAccess(tokenInfo, record.partitionId, "delete");
            if (!hasAccess) return err("레코드 삭제 권한이 없습니다.");

            await db.delete(records).where(eq(records.id, recordId));
            return ok({ deleted: true, recordId });
        },

        list_email_logs: async (args, tokenInfo) => {
            const partitionId = args.partitionId as number | undefined;
            const page = (args.page as number) || 1;
            const pageSize = Math.min((args.pageSize as number) || 20, 100);
            const status = args.status as string | undefined;

            if (partitionId) {
                const hasAccess = await checkTokenAccess(tokenInfo, partitionId, "read");
                if (!hasAccess) return err("접근 권한이 없습니다.");
            }

            let scopedPartitionIds: number[] | undefined = partitionId ? [partitionId] : undefined;
            const conditions = [eq(emailSendLogs.orgId, tokenInfo.orgId)];
            if (partitionId) conditions.push(eq(emailSendLogs.partitionId, partitionId));
            else {
                // 파티션을 비워도 범위 제한 토큰은 접근 가능한 파티션의 기록만 본다
                const scope = await tokenAccessiblePartitions(tokenInfo);
                if (scope) {
                    if (scope.partitionIds.length === 0) return ok({ totalCount: 0, page, pageSize, logs: [] });
                    scopedPartitionIds = scope.partitionIds;
                    conditions.push(inArray(emailSendLogs.partitionId, scope.partitionIds));
                }
            }
            if (status) conditions.push(eq(emailSendLogs.status, status));

            const whereClause = and(...conditions);
            const [countResult] = await db.select({ count: sql<number>`count(*)::int` }).from(emailSendLogs).where(whereClause);

            const logs = scopedPartitionIds
                ? await db.execute<ScopedEmailLog>(scopedEmailLogsQuery(tokenInfo.orgId, scopedPartitionIds, page, pageSize, status))
                : await db.select({
                id: emailSendLogs.id, recipientEmail: emailSendLogs.recipientEmail,
                subject: emailSendLogs.subject, status: emailSendLogs.status,
                triggerType: emailSendLogs.triggerType, sentAt: emailSendLogs.sentAt,
                partitionId: emailSendLogs.partitionId, recordId: emailSendLogs.recordId,
            }).from(emailSendLogs).where(whereClause)
                .orderBy(desc(emailSendLogs.sentAt)).limit(pageSize).offset((page - 1) * pageSize);

            const logIds = logs.map((log) => log.id);
            const [signals, openSignals] = await Promise.all([
                clickSignalsForSendLogs(tokenInfo.orgId, logIds),
                openSignalsForSendLogs(tokenInfo.orgId, logIds),
            ]);
            const logsWithClicks = logs.map((log) => {
                const { clickCount, botClickCount } = signals.get(log.id) ?? EMPTY_CLICK_SIGNAL;
                return { ...log, clickCount, botClickCount, ...(openSignals.get(log.id) ?? EMPTY_OPEN_SIGNAL) };
            });

            return ok({ totalCount: countResult?.count ?? 0, page, pageSize, logs: logsWithClicks });
        },

        list_alimtalk_logs: async (args, tokenInfo) => {
            const partitionId = args.partitionId as number | undefined;
            const page = (args.page as number) || 1;
            const pageSize = Math.min((args.pageSize as number) || 20, 100);
            const status = args.status as string | undefined;

            if (partitionId) {
                const hasAccess = await checkTokenAccess(tokenInfo, partitionId, "read");
                if (!hasAccess) return err("접근 권한이 없습니다.");
            }

            const conditions = [eq(alimtalkSendLogs.orgId, tokenInfo.orgId)];
            if (partitionId) conditions.push(eq(alimtalkSendLogs.partitionId, partitionId));
            else {
                const scope = await tokenAccessiblePartitions(tokenInfo);
                if (scope) {
                    if (scope.partitionIds.length === 0) return ok({ totalCount: 0, page, pageSize, logs: [] });
                    conditions.push(inArray(alimtalkSendLogs.partitionId, scope.partitionIds));
                }
            }
            if (status) conditions.push(eq(alimtalkSendLogs.status, status));

            const whereClause = and(...conditions);
            const [countResult] = await db.select({ count: sql<number>`count(*)::int` }).from(alimtalkSendLogs).where(whereClause);

            const logs = await db.select({
                id: alimtalkSendLogs.id, recipientNo: alimtalkSendLogs.recipientNo,
                templateCode: alimtalkSendLogs.templateCode, templateName: alimtalkSendLogs.templateName,
                status: alimtalkSendLogs.status, content: alimtalkSendLogs.content,
                triggerType: alimtalkSendLogs.triggerType, sentAt: alimtalkSendLogs.sentAt,
                partitionId: alimtalkSendLogs.partitionId, recordId: alimtalkSendLogs.recordId,
            }).from(alimtalkSendLogs).where(whereClause)
                .orderBy(desc(alimtalkSendLogs.sentAt)).limit(pageSize).offset((page - 1) * pageSize);

            return ok({ totalCount: countResult?.count ?? 0, page, pageSize, logs });
        },

        get_analytics: async (_args, tokenInfo) => {
            // "오늘" = KST 오늘 00:00부터 — 서버 시간대와 무관
            const todayStart = kstRecentDaysStart(new Date());

            const [recordCount, workspaceCount, partitionCount, alimtalkStats, emailStats] = await Promise.all([
                db.select({ count: sql<number>`count(*)::int` }).from(records).where(eq(records.orgId, tokenInfo.orgId)),
                db.select({ count: sql<number>`count(*)::int` }).from(workspaces).where(eq(workspaces.orgId, tokenInfo.orgId)),
                db.select({ count: sql<number>`count(*)::int` }).from(partitions)
                    .innerJoin(workspaces, eq(partitions.workspaceId, workspaces.id))
                    .where(eq(workspaces.orgId, tokenInfo.orgId)),
                db.select({ status: alimtalkSendLogs.status, count: sql<number>`count(*)::int` })
                    .from(alimtalkSendLogs)
                    .where(and(eq(alimtalkSendLogs.orgId, tokenInfo.orgId), gte(alimtalkSendLogs.sentAt, todayStart)))
                    .groupBy(alimtalkSendLogs.status),
                db.select({ status: emailSendLogs.status, count: sql<number>`count(*)::int` })
                    .from(emailSendLogs)
                    .where(and(eq(emailSendLogs.orgId, tokenInfo.orgId), gte(emailSendLogs.sentAt, todayStart)))
                    .groupBy(emailSendLogs.status),
            ]);

            const agg = (stats: { status: string; count: number }[]) => {
                let total = 0, sent = 0, failed = 0;
                for (const s of stats) {
                    total += s.count;
                    if (s.status === "sent") sent = s.count;
                    if (s.status === "failed" || s.status === "rejected") failed += s.count;
                }
                return { total, sent, failed };
            };

            return ok({
                recordCount: recordCount[0]?.count ?? 0,
                workspaceCount: workspaceCount[0]?.count ?? 0,
                partitionCount: partitionCount[0]?.count ?? 0,
                todayAlimtalk: agg(alimtalkStats),
                todayEmail: agg(emailStats),
            });
        },
        ...createTrackerToolHandlers(),
        ...createGuideToolHandlers(),
        ...createLeadToolHandlers(),
        ...createProspectToolHandlers(),
        ...createColdmailToolHandlers(),
        ...createSalesFormToolHandlers(),
        ...createCustomerToolHandlers(),
    };
}
