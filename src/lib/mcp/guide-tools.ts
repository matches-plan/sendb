import { and, eq, inArray, isNull, sql } from "drizzle-orm";
import { db, organizationMembers, partitions, users, workspaces } from "@/lib/db";
import { tokenAccessiblePartitions } from "@/lib/auth";
import { resolveLeadStatusSettings } from "@/lib/leads/statuses";
import { ok, type ToolHandler } from "./types";
import { GUIDE_TOPICS, GUIDE_TOPIC_NAMES, GUIDE_VERSION, type GuideTopic } from "./guide";
import { CATEGORY_LABELS, McpError, categoryOf, tokenActor } from "./scope";

export const GUIDE_TOOL_DEFINITIONS = [
    {
        name: "get_guide",
        description: `샌드비 AI 사용설명서. 처음 쓰거나 기록을 남기기 전에 먼저 읽는다. topic: ${GUIDE_TOPIC_NAMES.join(", ")} (비우면 start).`,
        inputSchema: {
            type: "object" as const,
            properties: { topic: { type: "string", enum: GUIDE_TOPIC_NAMES, description: "주제" } },
        },
    },
    {
        name: "whoami",
        description: "이 토큰으로 기록하면 누구 이름으로 남는지, 쓸 수 있는 사업부와 파티션(영역별), 사업부별 리드 상태 값, 팀원(담당자 userId) 목록.",
        inputSchema: { type: "object" as const, properties: {} },
    },
];

export function createGuideToolHandlers(): Record<string, ToolHandler> {
    return {
        get_guide: async (args) => {
            const topic = (typeof args.topic === "string" && args.topic ? args.topic : "start") as GuideTopic;
            if (!(topic in GUIDE_TOPICS)) throw new McpError(`topic은 ${GUIDE_TOPIC_NAMES.join(", ")} 중 하나입니다.`);
            return { content: [{ type: "text", text: `${GUIDE_TOPICS[topic]}\n\n(설명서 v${GUIDE_VERSION} · 다른 주제: ${GUIDE_TOPIC_NAMES.filter((t) => t !== topic).join(", ")})` }] };
        },

        whoami: async (_args, tokenInfo) => {
            const actor = await tokenActor(tokenInfo);
            const scope = await tokenAccessiblePartitions(tokenInfo);
            const wsConds = [eq(workspaces.orgId, tokenInfo.orgId), isNull(workspaces.hiddenAt)];
            if (scope) wsConds.push(inArray(workspaces.id, scope.workspaceIds.length ? scope.workspaceIds : [-1]));
            const [wsRows, partRows, members] = await Promise.all([
                db.select({ id: workspaces.id, name: workspaces.name, settings: workspaces.settings }).from(workspaces).where(and(...wsConds)).orderBy(workspaces.name),
                db.select({ id: partitions.id, name: partitions.name, workspaceId: partitions.workspaceId, category: partitions.category })
                    .from(partitions).innerJoin(workspaces, eq(workspaces.id, partitions.workspaceId))
                    .where(and(eq(workspaces.orgId, tokenInfo.orgId), scope ? inArray(partitions.id, scope.partitionIds.length ? scope.partitionIds : [-1]) : sql`true`))
                    .orderBy(partitions.name),
                db.select({ userId: users.id, name: users.name, email: users.email, role: organizationMembers.role })
                    .from(organizationMembers).innerJoin(users, eq(users.id, organizationMembers.userId))
                    .where(eq(organizationMembers.organizationId, tokenInfo.orgId)).orderBy(users.name),
            ]);
            const me = members.find((m) => m.userId === actor.userId);
            return ok({
                me: { userId: actor.userId, name: actor.name, role: me?.role ?? null, note: "MCP로 남기는 댓글·기록은 이 사람 이름으로 남습니다." },
                tokenScope: scope ? "일부 사업부·파티션" : "조직 전체",
                guideVersion: GUIDE_VERSION,
                workspaces: wsRows.map((w) => {
                    const parts = partRows.filter((p) => p.workspaceId === w.id);
                    return {
                        workspaceId: w.id,
                        name: w.name,
                        leadStatuses: resolveLeadStatusSettings(w.settings?.leadStatuses).filter((s) => s.enabled).map((s) => s.label),
                        partitions: parts.map((p) => {
                            const cat = categoryOf(p.category);
                            return { partitionId: p.id, name: p.name, category: cat, area: CATEGORY_LABELS[cat] };
                        }),
                    };
                }),
                // 팀원 목록은 조직 전체 토큰에만 (담당자 지정용)
                members: scope ? undefined : members.map((m) => ({ userId: m.userId, name: m.name, role: m.role })),
            });
        },
    };
}
