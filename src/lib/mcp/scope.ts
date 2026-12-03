import { and, eq } from "drizzle-orm";
import { db, organizationMembers, partitions, records, users, workspaces } from "@/lib/db";
import type { ApiTokenInfo } from "@/lib/auth";
import { checkTokenAccess } from "@/lib/auth";
import { isPartitionCategory, type PartitionCategory } from "@/lib/partition-category";

/**
 * MCP 도구 공용 범위 검사.
 * - 레코드 단위 도구 → requireRecord (파티션 scope)
 * - 사업부 단위 도구(잠재리드·웹폼 목록 등) → requireWorkspace (org 또는 workspace scope만 통과)
 * - 작성자가 남는 쓰기 → tokenActor (토큰 만든 사람)
 */
type Permission = "read" | "create" | "update" | "delete";

export class McpError extends Error {}

export const CATEGORY_LABELS: Record<PartitionCategory, string> = { cold: "리드젠(콜드메일 대상)", lead: "리드관리", sales: "영업" };

export function categoryOf(value: unknown): PartitionCategory {
    return isPartitionCategory(value) ? value : "cold";
}

/** 레코드 + 파티션을 읽고 토큰 권한을 확인한다 */
export async function requireRecord(tokenInfo: ApiTokenInfo, recordId: unknown, permission: Permission) {
    const id = Number(recordId);
    if (!Number.isInteger(id) || id <= 0) throw new McpError("recordId가 필요합니다. find_records로 먼저 찾으세요.");
    const [row] = await db
        .select({ record: records, partition: partitions, workspaceName: workspaces.name })
        .from(records)
        .innerJoin(partitions, eq(partitions.id, records.partitionId))
        .innerJoin(workspaces, eq(workspaces.id, records.workspaceId))
        .where(and(eq(records.id, id), eq(records.orgId, tokenInfo.orgId)))
        .limit(1);
    if (!row) throw new McpError(`레코드 ${id}를 찾을 수 없습니다. find_records로 다시 찾으세요.`);
    if (!(await checkTokenAccess(tokenInfo, row.partition.id, permission))) {
        throw new McpError(`이 토큰은 「${row.partition.name}」 파티션에 ${permission} 권한이 없습니다. 관리자에게 토큰 범위를 넓혀 달라고 하세요.`);
    }
    return { ...row, category: categoryOf(row.partition.category) };
}

/** 사업부(워크스페이스) 단위 권한 — 조직 전체 scope나 그 사업부 scope가 있어야 한다 */
export async function requireWorkspace(tokenInfo: ApiTokenInfo, workspaceId: unknown, permission: Permission) {
    const id = Number(workspaceId);
    if (!Number.isInteger(id) || id <= 0) throw new McpError("workspaceId가 필요합니다. whoami나 list_workspaces로 사업부 ID를 확인하세요.");
    const [ws] = await db.select().from(workspaces).where(and(eq(workspaces.id, id), eq(workspaces.orgId, tokenInfo.orgId))).limit(1);
    if (!ws) throw new McpError(`사업부 ${id}를 찾을 수 없습니다. whoami로 사업부 목록을 확인하세요.`);
    const covered = tokenInfo.scopes.some((s) => s.permissions[permission] && (s.scopeType === "org" || (s.scopeType === "workspace" && s.scopeId === id)));
    if (!covered) throw new McpError(`이 토큰은 사업부 「${ws.name}」 전체에 ${permission} 권한이 없습니다 (사업부나 조직 범위 토큰이 필요합니다).`);
    return ws;
}

/** 쓰기의 작성자 — 토큰을 만든 사람. 이름은 화면의 「누가 썼는지」에 쓴다 */
export async function tokenActor(tokenInfo: ApiTokenInfo): Promise<{ userId: string; name: string }> {
    if (!tokenInfo.userId) throw new McpError("토큰 주인을 알 수 없어 기록을 남길 수 없습니다.");
    const [u] = await db.select({ name: users.name }).from(users)
        .innerJoin(organizationMembers, and(eq(organizationMembers.userId, users.id), eq(organizationMembers.organizationId, tokenInfo.orgId)))
        .where(eq(users.id, tokenInfo.userId)).limit(1);
    if (!u) throw new McpError("토큰을 만든 사람이 더 이상 이 조직 구성원이 아니라 기록을 남길 수 없습니다. 새 토큰을 만들어 주세요.");
    return { userId: tokenInfo.userId, name: u.name ?? "MCP" };
}

/** 토큰 주인의 조직 역할 — 돈이 드는 AI 호출 등 관리자 전용 동작에 쓴다 */
export async function requireTokenAdmin(tokenInfo: ApiTokenInfo) {
    const actor = await tokenActor(tokenInfo);
    const [m] = await db.select({ role: organizationMembers.role }).from(organizationMembers)
        .where(and(eq(organizationMembers.organizationId, tokenInfo.orgId), eq(organizationMembers.userId, actor.userId))).limit(1);
    if (!m || m.role === "member") throw new McpError("관리자(owner·admin)가 만든 토큰만 쓸 수 있는 도구입니다.");
    return actor;
}

/** 화면 바로가기 주소 */
export function appLink(path: string) {
    const base = (process.env.NEXT_PUBLIC_APP_URL || "https://sendb.kr").replace(/\/$/, "");
    return `${base}${path}`;
}

export const str = (v: unknown) => (typeof v === "string" && v.trim() ? v.trim() : undefined);
export const num = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v : typeof v === "string" && v.trim() && Number.isFinite(Number(v)) ? Number(v) : undefined);

/** 날짜·시각 해석 — 시간대가 없으면 한국 시간으로 본다. 날짜만 주면 한국 시간 오전 9시 */
export function parseKst(value: string): Date | null {
    const v = value.trim();
    const iso = /^\d{4}-\d{2}-\d{2}$/.test(v) ? `${v}T09:00:00+09:00`
        : /^\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}(:\d{2}(\.\d+)?)?$/.test(v) ? `${v.replace(" ", "T")}+09:00`
        : v;
    const d = new Date(iso);
    return Number.isNaN(d.getTime()) ? null : d;
}

/** ILIKE 패턴에 넣을 사용자 입력 — %·_를 글자 그대로 */
export const likeEscape = (v: string) => v.replace(/[\\%_]/g, (c) => `\\${c}`);
