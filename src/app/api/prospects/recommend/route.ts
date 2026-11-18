import { NextRequest } from "next/server";
import { fail, guard, handleError, ok } from "@/lib/prospects/api";
import { recommendRules } from "@/lib/prospects/ai-design";
import { getSettings } from "@/lib/prospects/store";
import { previewDefinition, prospectList, ruleResults } from "@/lib/prospects/service";
import { VERDICT_LABELS } from "@/lib/prospects/rules";

export const maxDuration = 120;
const pct = (a: number, n: number) => (n ? `${Math.round((a / n) * 1000) / 10}%` : "-");

/** AI 추천 — 끌 규칙·다시 켤 규칙·추가할 규칙 (적용은 화면에서 골라서) */
export async function POST(req: NextRequest) {
    const body = await req.json().catch(() => null);
    const g = await guard(req, body?.workspaceId, { manage: true });
    if ("error" in g) return g.error;
    const prompt = String(body?.prompt ?? "").trim();
    if (prompt.length > 3000) return fail("3000자 안으로 적어 주세요.");
    try {
        const [settings, list, results] = await Promise.all([getSettings(g.workspaceId), prospectList(g.user.orgId, g.workspaceId), ruleResults(g.user.orgId, g.workspaceId)]);
        const open = list.rows.filter((r) => !r.appliedAt);
        const idleSince = Date.now() - 30 * 86_400_000;
        const rec = await recommendRules(g.user.orgId, g.user.userId, {
            prompt,
            benefits: settings.benefits,
            topPages: list.pages.map((p) => ({ path: p.path, title: p.title, views: p.prospects })),
            stats: { total: open.length, repeat: open.filter((r) => r.visits >= 2).length, idle: open.filter((r) => Date.parse(r.lastVisitAt) < idleSince).length },
            rules: results.map((r) => ({
                id: r.id, enabled: r.enabled, builtin: !!r.builtin, name: r.name, hypothesis: r.hypothesis,
                conditions: r.text.conditions, actions: r.text.actions,
                verdict: r.started ? VERDICT_LABELS[r.verdict] : "켠 적 없음",
                treat: `${r.treat.matured}곳 중 신청 ${pct(r.treat.applied, r.treat.matured)}`,
                hold: `${r.hold.matured}곳 중 신청 ${pct(r.hold.applied, r.hold.matured)}`,
                unsub: pct(r.treat.unsubscribed, r.treat.total),
                review: r.aiReview?.text ?? "", note: r.note,
            })),
        });
        const previews = await Promise.all(rec.add.map((a) => previewDefinition(g.user.orgId, g.workspaceId, a.rule.definition)));
        return ok({ ...rec, add: rec.add.map((a, i) => ({ ...a, preview: previews[i] })) });
    } catch (error) {
        return handleError(error, "AI가 추천하지 못했어요.");
    }
}
