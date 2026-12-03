import { and, eq, inArray } from "drizzle-orm";
import { z } from "zod";
import { db, emailAutoPersonalizedLinks, emailCopyExperiments, partitions, workspaces } from "@/lib/db";
import { checkTokenAccess, tokenAccessiblePartitions } from "@/lib/auth";
import type { ApiTokenInfo } from "@/lib/auth";
import { createAiColdMailRule } from "@/lib/email-ai-rules";
import { ACTIVE_EXPERIMENT_STATES } from "@/lib/email-experiments/rules";
import { runModelLabPreview } from "@/lib/model-lab/preview";
import { parseStatsQuery } from "@/lib/email-stats/query";
import { readKpi } from "@/lib/email-stats/read-kpi";
import { readCompare } from "@/lib/email-stats/read-series";
import { MAX_IMPORT_ITEMS, MAX_TARGETS, listResearchTargets, parseResearchItems } from "@/lib/ai/company-research-import";
import { saveCompanyResearch } from "@/lib/ai/company-research-cache";
import { AI_MODELS, DEFAULT_MODEL_ID } from "@/lib/ai";
import { ok, type ToolHandler } from "./types";
import { McpError, appLink, categoryOf, num, requireRecord, requireTokenAdmin, requireWorkspace, str } from "./scope";

/**
 * 콜드메일(리드젠) MCP 도구.
 * 안전 원칙: MCP로는 메일이 나가지 않는다. 규칙은 늘 「초안(꺼짐)」으로 만들고, 켜진 규칙은 고치지 않는다.
 * 켜기·발송은 사람이 화면(콜드메일 > AI콜드메일 설정)에서 한다.
 */

const followupStep = z.object({
    delayDays: z.number().int().min(1).max(60),
    onClicked: z.object({ prompt: z.string().max(4000) }).optional(),
    onNotClicked: z.object({ prompt: z.string().max(4000) }).optional(),
});
const followupSchema = z.array(followupStep).min(1).max(5);

const ruleContent = {
    name: { type: "string", description: "규칙 이름 (예: 「백오피스랩 · 세무 고민 업종 v2」)" },
    prompt: { type: "string", description: "AI가 메일을 쓸 때 따르는 지시사항(프롬프트)" },
    tone: { type: "string", description: "말투 (예: 정중하고 간결하게)" },
    ctaUrl: { type: "string", description: "메일 속 버튼·링크가 가리킬 주소" },
    model: { type: "string", description: `AI 모델 ID. 비우면 기본 모델. 쓸 수 있는 값: ${AI_MODELS.map((m) => m.id).join(", ")}` },
    followups: {
        type: "array",
        description: "후속 메일 단계 (최대 5). 각 단계 {delayDays, onClicked?:{prompt}, onNotClicked?:{prompt}} — 클릭했을 때/안 했을 때 쓸 지시사항",
        items: { type: "object" },
    },
} as const;

export const COLDMAIL_TOOL_DEFINITIONS = [
    {
        name: "list_cold_mail_rules",
        description: "AI 콜드메일 규칙(어느 파티션에 들어온 기업에게 어떤 지시사항으로 메일을 쓰는지) 목록. 켜짐·초안 여부, 지시사항, 후속 메일 설정이 나온다.",
        inputSchema: {
            type: "object" as const,
            properties: {
                partitionId: { type: "number", description: "이 파티션의 규칙만" },
                workspaceId: { type: "number", description: "이 사업부의 규칙만" },
            },
        },
    },
    {
        name: "create_cold_mail_rule_draft",
        description: "AI 콜드메일 규칙을 「초안(꺼짐)」으로 만든다. 메일은 나가지 않는다 — 켜기는 사람이 화면에서 한다. copyFromRuleId를 주면 그 규칙 설정을 복사하고 준 값만 바꾼다(지시사항 실험용 새 버전 만들기).",
        inputSchema: {
            type: "object" as const,
            properties: {
                copyFromRuleId: { type: "number", description: "복사해 올 기존 규칙 ID" },
                partitionId: { type: "number", description: "대상 파티션 (복사할 때는 생략 가능)" },
                recipientField: { type: "string", description: "받는 사람 이메일이 든 필드 key (복사할 때는 생략 가능)" },
                companyField: { type: "string", description: "회사명이 든 필드 key (복사할 때는 생략 가능)" },
                ...ruleContent,
            },
        },
    },
    {
        name: "update_cold_mail_rule_draft",
        description: "꺼져 있는 AI 콜드메일 규칙(초안)의 이름·지시사항·말투·링크·모델·후속 메일을 고친다. 켜진 규칙은 고칠 수 없다 — 켜진 규칙을 바꾸려면 create_cold_mail_rule_draft(copyFromRuleId)로 새 버전을 만든다.",
        inputSchema: {
            type: "object" as const,
            properties: { ruleId: { type: "number", description: "규칙 ID" }, ...ruleContent },
            required: ["ruleId"],
        },
    },
    {
        name: "preview_cold_mail",
        description: "규칙으로 실제 기업 한 곳에 보낼 메일을 미리 써 본다. 발송하지 않는다. AI 사용료가 든다 — 관리자 토큰만. 모델을 여러 개 주면 나란히 비교한다.",
        inputSchema: {
            type: "object" as const,
            properties: {
                ruleId: { type: "number", description: "규칙 ID" },
                recordId: { type: "number", description: "미리 써 볼 대상 레코드 ID (없으면 예시 데이터)" },
                models: { type: "array", items: { type: "string" }, description: "비교할 AI 모델 ID (1~3개, 기본은 규칙의 모델)" },
            },
            required: ["ruleId"],
        },
    },
    {
        name: "get_cold_mail_stats",
        description: "콜드메일 성과(발송·도달·열람·클릭·회신·수신거부·방문 수)를 기간으로 본다. ruleIds를 주면 그 AI 규칙만, compareBy로 규칙별·단계별·발신주소별·날짜별 비교표를 함께 준다.",
        inputSchema: {
            type: "object" as const,
            properties: {
                from: { type: "string", description: "시작일 YYYY-MM-DD" },
                to: { type: "string", description: "종료일 YYYY-MM-DD (오늘까지)" },
                workspaceId: { type: "number", description: "사업부" },
                ruleIds: { type: "array", items: { type: "number" }, description: "AI 콜드메일 규칙 ID들 (최대 30)" },
                compareBy: { type: "string", enum: ["campaign", "step", "partition", "sender", "domain", "trigger", "date"], description: "비교 축" },
            },
            required: ["from", "to"],
        },
    },
    {
        name: "list_company_research_targets",
        description: "예약 등록 대기 중인 회사 중 아직 조사하지 않은 회사 목록. 이 회사들을 조사해 save_company_research로 넣으면 자동 메일이 웹검색 대신 그 조사를 쓴다.",
        inputSchema: {
            type: "object" as const,
            properties: {
                partitionId: { type: "number", description: "콜드메일 대상 파티션" },
                limit: { type: "number", description: `최대 ${MAX_TARGETS}` },
            },
            required: ["partitionId"],
        },
    },
    {
        name: "save_company_research",
        description: "조사한 회사 정보를 조직의 회사 조사 보관함에 넣는다 (같은 회사명이면 덮어씀). 각 항목 {companyName, description, industry?, services?, employees?, website?, sources?:[{url,title}]}.",
        inputSchema: {
            type: "object" as const,
            properties: {
                partitionId: { type: "number", description: "권한 확인용 콜드메일 대상 파티션" },
                items: { type: "array", items: { type: "object" }, description: `조사 결과 (1~${MAX_IMPORT_ITEMS}건)` },
            },
            required: ["partitionId", "items"],
        },
    },
];

async function requirePartition(tokenInfo: ApiTokenInfo, partitionId: unknown, permission: "read" | "update") {
    const id = num(partitionId);
    if (!id) throw new McpError("partitionId가 필요합니다. list_partitions로 확인하세요.");
    if (!(await checkTokenAccess(tokenInfo, id, permission))) throw new McpError(`파티션 ${id}에 ${permission} 권한이 없습니다.`);
    return id;
}

async function loadRule(tokenInfo: ApiTokenInfo, ruleId: unknown, permission: "read" | "update") {
    const id = num(ruleId);
    if (!id) throw new McpError("ruleId가 필요합니다. list_cold_mail_rules로 확인하세요.");
    const [rule] = await db.select().from(emailAutoPersonalizedLinks)
        .where(and(eq(emailAutoPersonalizedLinks.id, id), eq(emailAutoPersonalizedLinks.orgId, tokenInfo.orgId))).limit(1);
    if (!rule) throw new McpError(`규칙 ${id}를 찾을 수 없습니다.`);
    await requirePartition(tokenInfo, rule.partitionId, permission);
    return rule;
}

function contentPatch(args: Record<string, unknown>) {
    const patch: Record<string, unknown> = {};
    for (const key of ["name", "prompt", "tone", "ctaUrl", "model"] as const) {
        if (args[key] !== undefined) patch[key] = str(args[key]) ?? null;
    }
    if (args.followups !== undefined) {
        const parsed = followupSchema.safeParse(args.followups);
        if (!parsed.success) throw new McpError("followups는 [{delayDays: 1~60, onClicked?: {prompt}, onNotClicked?: {prompt}}] 형식으로 1~5단계여야 합니다.");
        patch.followupConfig = parsed.data;
    }
    return patch;
}

const ruleView = (r: typeof emailAutoPersonalizedLinks.$inferSelect) => ({
    id: r.id,
    name: r.name,
    partitionId: r.partitionId,
    state: r.isActive ? "켜짐" : r.isDraft ? "초안" : "꺼짐",
    prompt: r.prompt,
    tone: r.tone,
    model: r.model ?? "기본",
    ctaUrl: r.ctaUrl,
    recipientField: r.recipientField,
    companyField: r.companyField,
    triggerType: r.triggerType,
    followups: r.followupConfig,
    autoResearch: !!r.autoResearch,
    updatedAt: r.updatedAt,
    link: appLink(`/email/ai-auto/${r.id}`),
});

export function createColdmailToolHandlers(): Record<string, ToolHandler> {
    return {
        list_cold_mail_rules: async (args, tokenInfo) => {
            const conds = [eq(workspaces.orgId, tokenInfo.orgId)];
            const partitionId = num(args.partitionId);
            const workspaceId = num(args.workspaceId);
            if (partitionId) conds.push(eq(emailAutoPersonalizedLinks.partitionId, partitionId));
            if (workspaceId) conds.push(eq(partitions.workspaceId, workspaceId));
            const scope = await tokenAccessiblePartitions(tokenInfo);
            if (scope) {
                if (!scope.partitionIds.length) return ok([]);
                conds.push(inArray(emailAutoPersonalizedLinks.partitionId, scope.partitionIds));
            }
            const rows = await db
                .select({ rule: emailAutoPersonalizedLinks, partitionName: partitions.name, workspaceId: partitions.workspaceId, workspaceName: workspaces.name })
                .from(emailAutoPersonalizedLinks)
                .innerJoin(partitions, eq(partitions.id, emailAutoPersonalizedLinks.partitionId))
                .innerJoin(workspaces, eq(workspaces.id, partitions.workspaceId))
                .where(and(...conds))
                .orderBy(workspaces.name, emailAutoPersonalizedLinks.id);
            return ok(rows.map((r) => ({ ...ruleView(r.rule), partitionName: r.partitionName, workspaceId: r.workspaceId, workspaceName: r.workspaceName })));
        },

        create_cold_mail_rule_draft: async (args, tokenInfo) => {
            const base = args.copyFromRuleId !== undefined ? await loadRule(tokenInfo, args.copyFromRuleId, "read") : null;
            const partitionId = await requirePartition(tokenInfo, args.partitionId ?? base?.partitionId, "update");
            const input = {
                ...(base ? {
                    productId: base.productId, recipientField: base.recipientField, companyField: base.companyField, ctaUrl: base.ctaUrl,
                    prompt: base.prompt, tone: base.tone, model: base.model, format: base.format, triggerType: base.triggerType,
                    triggerCondition: base.triggerCondition, autoResearch: base.autoResearch, useSignaturePersona: base.useSignaturePersona,
                    useUnsubscribe: base.useUnsubscribe, followupConfig: base.followupConfig, preventDuplicate: base.preventDuplicate,
                    senderProfileId: base.senderProfileId, senderProfileIds: base.senderProfileIds, signatureId: base.signatureId, assetIds: base.assetIds,
                    name: base.name ? `${base.name} (사본)` : null,
                } : {}),
                ...(str(args.recipientField) ? { recipientField: str(args.recipientField) } : {}),
                ...(str(args.companyField) ? { companyField: str(args.companyField) } : {}),
                ...contentPatch(args),
                partitionId,
                isDraft: 1,
                isActive: 0,
            };
            const result = await createAiColdMailRule(tokenInfo.orgId, input);
            if (!result.ok) throw new McpError(result.error);
            return ok({ created: ruleView(result.rule), note: "초안(꺼짐)으로 만들었습니다. 사람이 화면에서 확인하고 켜야 메일이 나갑니다." });
        },

        update_cold_mail_rule_draft: async (args, tokenInfo) => {
            const rule = await loadRule(tokenInfo, args.ruleId, "update");
            if (rule.isActive) throw new McpError("켜진 규칙은 MCP로 고칠 수 없습니다. create_cold_mail_rule_draft에 copyFromRuleId를 주어 새 버전을 초안으로 만드세요.");
            const [experiment] = await db.select({ id: emailCopyExperiments.id }).from(emailCopyExperiments)
                .where(and(eq(emailCopyExperiments.ruleId, rule.id), eq(emailCopyExperiments.orgId, tokenInfo.orgId), inArray(emailCopyExperiments.state, ACTIVE_EXPERIMENT_STATES)))
                .limit(1);
            if (experiment) throw new McpError("이 규칙에 진행 중인 AB 실험이 있어 고칠 수 없습니다. 새 버전을 초안으로 만드세요.");
            const patch = contentPatch(args);
            if (!Object.keys(patch).length) throw new McpError("바꿀 값(name, prompt, tone, ctaUrl, model, followups)을 하나 이상 주세요.");
            const [updated] = await db.update(emailAutoPersonalizedLinks).set({ ...patch, updatedAt: new Date() })
                .where(and(eq(emailAutoPersonalizedLinks.id, rule.id), eq(emailAutoPersonalizedLinks.isActive, 0))).returning();
            if (!updated) throw new McpError("그 사이 규칙이 켜져서 고치지 않았습니다.");
            return ok(ruleView(updated));
        },

        preview_cold_mail: async (args, tokenInfo) => {
            const actor = await requireTokenAdmin(tokenInfo);
            const rule = await loadRule(tokenInfo, args.ruleId, "read");
            const models = Array.isArray(args.models) && args.models.length ? args.models.map(String) : [rule.model || DEFAULT_MODEL_ID];
            if (models.length > 3) throw new McpError("모델은 한 번에 3개까지 비교할 수 있습니다.");
            const recordId = num(args.recordId);
            if (recordId) await requireRecord(tokenInfo, recordId, "read");
            const result = await runModelLabPreview({ orgId: tokenInfo.orgId, userId: actor.userId, ruleId: rule.id, recordId, models });
            if (!result.ok) throw new McpError(result.error);
            return ok({ ...result, note: "미리보기입니다. 발송되지 않았습니다." });
        },

        get_cold_mail_stats: async (args, tokenInfo) => {
            const ruleIds = Array.isArray(args.ruleIds) ? args.ruleIds.map(Number).filter((n) => Number.isInteger(n) && n > 0).slice(0, 30) : [];
            const workspaceId = num(args.workspaceId);
            const orgWide = tokenInfo.scopes.some((sc) => sc.scopeType === "org" && sc.permissions.read);
            // 조직 전체 토큰이 아니면 사업부나 규칙을 정해야 한다 — 범위 밖 숫자가 섞이지 않게
            if (!orgWide && !workspaceId && !ruleIds.length) throw new McpError("이 토큰은 조직 전체 권한이 없어 workspaceId나 ruleIds를 정해야 합니다.");
            if (workspaceId) {
                if (orgWide) {
                    const [ws] = await db.select({ id: workspaces.id }).from(workspaces).where(and(eq(workspaces.id, workspaceId), eq(workspaces.orgId, tokenInfo.orgId)));
                    if (!ws) throw new McpError("사업부를 찾을 수 없습니다.");
                } else if (!ruleIds.length) await requireWorkspace(tokenInfo, workspaceId, "read");
            }
            if (ruleIds.length) for (const id of ruleIds) await loadRule(tokenInfo, id, "read");
            const sp = new URLSearchParams({ from: String(args.from ?? ""), to: String(args.to ?? ""), view: "kpi", axis: str(args.compareBy) ?? "campaign" });
            if (workspaceId) sp.set("workspaceId", String(workspaceId));
            if (ruleIds.length) sp.set("campaign", ruleIds.map((id) => `ai:${id}`).join(","));
            const q = parseStatsQuery(sp, new Date());
            if (!q.ok) throw new McpError(q.error);
            const [kpi, compare] = await Promise.all([
                readKpi(tokenInfo.orgId, q),
                str(args.compareBy) ? readCompare(tokenInfo.orgId, q, q.axis) : Promise.resolve(null),
            ]);
            return ok({ period: { from: q.from, to: q.to }, kpi, compare });
        },

        list_company_research_targets: async (args, tokenInfo) => {
            const partitionId = await requirePartition(tokenInfo, args.partitionId, "read");
            const limit = Math.min(Math.max(num(args.limit) ?? 50, 1), MAX_TARGETS);
            return ok(await listResearchTargets(tokenInfo.orgId, partitionId, limit));
        },

        save_company_research: async (args, tokenInfo) => {
            const partitionId = await requirePartition(tokenInfo, args.partitionId, "update");
            // 조사 보관함은 조직 공용이라 다른 사업부 메일에도 쓰인다 — 리드젠 파티션 + 그 사업부 전체 권한이 있어야 넣는다
            const [p] = await db.select({ category: partitions.category, workspaceId: partitions.workspaceId }).from(partitions).where(eq(partitions.id, partitionId));
            if (categoryOf(p?.category) !== "cold") throw new McpError("회사 조사는 리드젠(콜드메일 대상) 파티션으로만 넣을 수 있습니다.");
            await requireWorkspace(tokenInfo, p.workspaceId, "update");
            if (!Array.isArray(args.items) || !args.items.length || args.items.length > MAX_IMPORT_ITEMS) {
                throw new McpError(`items는 1~${MAX_IMPORT_ITEMS}건 배열이어야 합니다.`);
            }
            const { valid, skipped } = parseResearchItems(args.items, new Date());
            const saved = await saveCompanyResearch(tokenInfo.orgId, valid, "import");
            return ok({ saved, skipped });
        },
    };
}
