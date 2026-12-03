import { and, eq } from "drizzle-orm";
import { ZodError } from "zod";
import { db, prospectCalls } from "@/lib/db";
import { completeCall, listCalls } from "@/lib/prospects/calls";
import { CALL_RESULTS, definitionText, type CallResult } from "@/lib/prospects/rules";
import { benefitResults, prospectListsByRule, ruleResults } from "@/lib/prospects/service";
import { createRule, getSettings, listRules, ProspectRuleError } from "@/lib/prospects/store";
import { ok, type ToolHandler } from "./types";
import { McpError, appLink, num, requireWorkspace, str, tokenActor } from "./scope";
import { parseDay } from "./lead-tools";

/**
 * 잠재리드(너처링) MCP 도구.
 * 규칙은 MCP로 「꺼진 채」만 만든다 — 켜면 메일·전화가 나가므로 켜기는 사람이 화면(잠재리드너처링)에서 한다.
 * 전화 완료는 화면의 「전화 완료」와 같다: 통화 결과 + 내용이 그 기업 댓글(통화)로 남는다.
 */

const CONDITION_HELP = [
    "visits{min} 방문 횟수", "pageviews{min} 본 페이지 수", "page{match,min} 주소·제목에 match가 든 페이지를 min번",
    "duration{minSeconds} 머문 시간", "inactive{minDays} 마지막 방문 후 경과", "returned{gapDays,withinDays} 오래 쉬다 다시 옴",
    "opened{source:auto|cold|all,min} 메일 열람", "clicked{source,min} 메일 클릭", "unopened{days} 메일을 받고 안 열음",
].join("; ");
const ACTION_HELP = [
    "email{format:text|html, subject, body, benefitId?} 직접 쓴 메일 ({{회사}} {{담당자}} {{혜택}} 사용 가능)",
    "aiEmail{prompt, benefitId?} AI가 방문 기록을 보고 쓰는 메일",
    "call{dueDays, findPhone, script} 전화ToDo에 올리기",
].join("; ");

export const PROSPECT_TOOL_DEFINITIONS = [
    {
        name: "list_prospect_rules",
        description: "사업부의 잠재리드 규칙(무엇을 한 기업을 잠재리드로 보고 무엇을 할지) 목록. 켜짐 여부·조건·행동·가설·비교군 비율.",
        inputSchema: { type: "object" as const, properties: { workspaceId: { type: "number", description: "사업부" } }, required: ["workspaceId"] },
    },
    {
        name: "create_prospect_rule_draft",
        description: `잠재리드 규칙을 꺼진 채로 만든다 (켜기는 사람이 화면에서). definition = {match:"all"|"any", conditions:[...], actions:[...]}. 조건 type: ${CONDITION_HELP}. 행동 type: ${ACTION_HELP}.`,
        inputSchema: {
            type: "object" as const,
            properties: {
                workspaceId: { type: "number", description: "사업부" },
                name: { type: "string", description: "규칙 이름" },
                hypothesis: { type: "string", description: "가설 — 이렇게 하면 무엇이 좋아질 것이다 (성과 판단 기준)" },
                definition: { type: "object", description: "조건과 행동" },
                minGapDays: { type: "number", description: "같은 기업에 자동 연락 사이 최소 간격(일)" },
                includeExisting: { type: "boolean", description: "켤 때 이미 조건에 맞던 기업도 대상으로" },
            },
            required: ["workspaceId", "name", "hypothesis", "definition", "minGapDays"],
        },
    },
    {
        name: "list_prospects",
        description: "잠재리드리스트 — 규칙마다 지금 조건에 맞는 기업(회사·담당자·이메일·전화·최근 방문·최근 연락). ruleId를 주면 그 규칙만.",
        inputSchema: {
            type: "object" as const,
            properties: {
                workspaceId: { type: "number", description: "사업부" },
                ruleId: { type: "number", description: "규칙 ID" },
                limit: { type: "number", description: "규칙별 최대 기업 수 (기본 30)" },
            },
            required: ["workspaceId"],
        },
    },
    {
        name: "get_prospect_results",
        description: "너처링성과분석 — 규칙별로 받은 곳 vs 일부러 안 보낸 곳(비교군)의 신청률(30일)·재방문(7일)·회신·수신거부와 판단(TRUE/FALSE/보류/데이터 모으는 중), 혜택별 효과. 성과를 말할 때는 이 숫자를 그대로 인용한다.",
        inputSchema: { type: "object" as const, properties: { workspaceId: { type: "number", description: "사업부" } }, required: ["workspaceId"] },
    },
    {
        name: "list_prospect_calls",
        description: "전화ToDo — 사업부의 남은 전화(기한순)와 최근 30일 완료한 전화. 기업 정보·방문 페이지·스크립트 포함.",
        inputSchema: {
            type: "object" as const,
            properties: {
                workspaceId: { type: "number", description: "사업부" },
                status: { type: "string", enum: ["todo", "done"], description: "남은 전화만/완료만 (기본 todo)" },
            },
            required: ["workspaceId"],
        },
    },
    {
        name: "complete_prospect_call",
        description: `전화ToDo 완료 — 통화 결과와 통화 내용을 그 기업 댓글(통화)로 남긴다. result: ${Object.entries(CALL_RESULTS).map(([k, v]) => `${k}=${v.label}`).join(", ")}. nextDueDate를 주면 그날 다시 전화를 올린다.`,
        inputSchema: {
            type: "object" as const,
            properties: {
                callId: { type: "number", description: "전화 ID (list_prospect_calls)" },
                result: { type: "string", enum: Object.keys(CALL_RESULTS), description: "통화 결과" },
                note: { type: "string", description: "통화 내용 요약" },
                nextDueDate: { type: "string", description: "다시 전화할 날 YYYY-MM-DD (선택)" },
            },
            required: ["callId", "result", "note"],
        },
    },
];

export function createProspectToolHandlers(): Record<string, ToolHandler> {
    return {
        list_prospect_rules: async (args, tokenInfo) => {
            const ws = await requireWorkspace(tokenInfo, args.workspaceId, "read");
            const [rules, settings] = await Promise.all([listRules(ws.id), getSettings(ws.id)]);
            return ok(rules.map((r) => ({
                id: r.id, name: r.name, enabled: r.enabled, hypothesis: r.hypothesis, text: definitionText(r.definition, settings.benefits),
                definition: r.definition, minGapDays: r.minGapDays, holdoutPct: r.holdoutPct, enabledBy: r.enabledByName, startedAt: r.startedAt,
            })));
        },

        create_prospect_rule_draft: async (args, tokenInfo) => {
            const ws = await requireWorkspace(tokenInfo, args.workspaceId, "update");
            const actor = await tokenActor(tokenInfo);
            try {
                const rule = await createRule(tokenInfo.orgId, ws.id, {
                    name: args.name, hypothesis: args.hypothesis, definition: args.definition, minGapDays: args.minGapDays, includeExisting: args.includeExisting ?? false,
                }, { userId: actor.userId });
                const settings = await getSettings(ws.id);
                return ok({ id: rule.id, name: rule.name, enabled: false, text: definitionText(rule.definition, settings.benefits), link: appLink("/leadgen/prospects/automation"), note: "꺼진 채로 만들었습니다. 사람이 화면에서 확인하고 켜야 동작합니다." });
            } catch (e) {
                if (e instanceof ZodError) throw new McpError(`규칙 형식이 맞지 않습니다: ${e.issues.map((i) => `${i.path.join(".")} ${i.message}`).join(" / ")}`);
                throw e;
            }
        },

        list_prospects: async (args, tokenInfo) => {
            const ws = await requireWorkspace(tokenInfo, args.workspaceId, "read");
            const data = await prospectListsByRule(tokenInfo.orgId, ws.id);
            const limit = Math.min(Math.max(num(args.limit) ?? 30, 1), 200);
            const byId = new Map(data.rows.map((r) => [r.recordId, r]));
            const ruleId = num(args.ruleId);
            const rules = data.rules.filter((r) => !ruleId || r.id === ruleId);
            return ok({
                asOf: data.asOf,
                rules: rules.map((r) => ({
                    ruleId: r.id, name: r.name, enabled: r.enabled, total: r.recordIds.length,
                    companies: r.recordIds.slice(0, limit).map((id) => byId.get(id)).filter(Boolean),
                })),
                blockedCount: data.blocked.length,
                link: appLink("/leadgen/prospects"),
            });
        },

        get_prospect_results: async (args, tokenInfo) => {
            const ws = await requireWorkspace(tokenInfo, args.workspaceId, "read");
            const [rules, benefits] = await Promise.all([ruleResults(tokenInfo.orgId, ws.id), benefitResults(tokenInfo.orgId, ws.id)]);
            return ok({
                rules: rules.filter((r) => r.started).map((r) => ({
                    id: r.id, name: r.name, enabled: r.enabled, hypothesis: r.hypothesis, text: r.text, verdict: r.verdict,
                    treat: r.treat, hold: r.hold, effect: r.effect, startedAt: r.startedAt, aiReview: r.aiReview?.text ?? null, note: r.note,
                })),
                benefits,
                guide: "treat=규칙을 받은 기업, hold=일부러 안 보낸 비교군. 판단은 양쪽 모두 30일 지난 기업이 10곳 이상일 때 난다.",
                link: appLink("/leadgen/prospects/analysis"),
            });
        },

        list_prospect_calls: async (args, tokenInfo) => {
            const ws = await requireWorkspace(tokenInfo, args.workspaceId, "read");
            const status = args.status === "done" ? "done" : "todo";
            const rows = (await listCalls(tokenInfo.orgId, ws.id)).filter((c) => c.status === status);
            return ok({ count: rows.length, calls: rows, link: appLink("/leadgen/prospects/calls") });
        },

        complete_prospect_call: async (args, tokenInfo) => {
            const id = num(args.callId);
            if (!id) throw new McpError("callId가 필요합니다. list_prospect_calls로 확인하세요.");
            const [call] = await db.select({ workspaceId: prospectCalls.workspaceId }).from(prospectCalls)
                .where(and(eq(prospectCalls.id, id), eq(prospectCalls.orgId, tokenInfo.orgId))).limit(1);
            if (!call) throw new McpError("전화를 찾을 수 없습니다.");
            await requireWorkspace(tokenInfo, call.workspaceId, "update");
            const result = str(args.result) as CallResult | undefined;
            if (!result || !(result in CALL_RESULTS)) throw new McpError(`result는 ${Object.keys(CALL_RESULTS).join(", ")} 중 하나입니다.`);
            const nextRaw = str(args.nextDueDate);
            const nextDueAt = nextRaw ? parseDay(nextRaw) : null;
            if (nextRaw && !nextDueAt) throw new McpError("nextDueDate는 YYYY-MM-DD 형식으로 주세요.");
            const actor = await tokenActor(tokenInfo);
            try {
                const done = await completeCall(tokenInfo.orgId, id, { result, note: String(args.note ?? ""), nextDueAt }, actor);
                return ok({ callId: done.id, result: CALL_RESULTS[result].label, memoId: done.memoId, nextDueAt });
            } catch (e) {
                if (e instanceof ProspectRuleError) throw new McpError(e.message);
                throw e;
            }
        },
    };
}
