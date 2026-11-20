/** 판정이 난 규칙에 AI 가설 판단을 붙인다 (엔진이 판정을 바꿀 때·사람이 다시 받을 때) */
import { queryClient } from "../db";
import { reviewHypothesis } from "./ai-design";
import { computeResults, isCallRule } from "./results";
import { definitionText, resolveSettings, type ProspectDefinition } from "./rules";

type Conn = typeof queryClient | Awaited<ReturnType<typeof queryClient.reserve>>;
export const REVIEWABLE = new Set(["effective", "ineffective", "insufficient"]);

export async function refreshReview(conn: Conn, orgId: string, ruleId: number, userId: string | null) {
    const [rule] = await conn<{ id: number; workspace_id: number; name: string; hypothesis: string; definition: ProspectDefinition | string; verdict: string; started_at: Date | null; note: string }[]>`
        SELECT id, workspace_id, name, hypothesis, definition, verdict, started_at, note FROM prospect_rules WHERE id = ${ruleId} AND org_id = ${orgId}`;
    if (!rule || !REVIEWABLE.has(rule.verdict)) return null;
    const definition = typeof rule.definition === "string" ? (JSON.parse(rule.definition) as ProspectDefinition) : rule.definition;
    const [saved] = await conn<{ settings: unknown }[]>`SELECT settings FROM prospect_settings WHERE workspace_id = ${rule.workspace_id}`;
    const settings = resolveSettings(saved ? (typeof saved.settings === "string" ? JSON.parse(saved.settings) : saved.settings) : null);
    const [result] = await computeResults(conn, { orgId, workspaceId: rule.workspace_id, rules: [{ id: rule.id, startedAt: rule.started_at, verdict: rule.verdict, callOnly: isCallRule(definition) }] });
    const text = definitionText(definition, settings.benefits);
    const review = await reviewHypothesis(orgId, userId, {
        name: rule.name, hypothesis: rule.hypothesis, conditions: text.conditions, actions: text.actions, verdict: rule.verdict,
        treat: result.treat, hold: result.hold, note: rule.note,
    });
    await conn`UPDATE prospect_rules SET ai_review = ${JSON.stringify(review)}::jsonb WHERE id = ${rule.id}`;
    return review;
}
