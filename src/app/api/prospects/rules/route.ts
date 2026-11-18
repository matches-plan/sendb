import { NextRequest } from "next/server";
import { guard, handleError, ok } from "@/lib/prospects/api";
import { canControl, createRule, ensureSeeded, getSettings, listRules } from "@/lib/prospects/store";
import { visitAckSample } from "@/lib/prospects/service";

export async function GET(req: NextRequest) {
    const g = await guard(req, req.nextUrl.searchParams.get("workspaceId"));
    if ("error" in g) return g.error;
    try {
        await ensureSeeded(g.user.orgId, g.workspaceId);
        const [rules, settings] = await Promise.all([listRules(g.workspaceId), getSettings(g.workspaceId)]);
        const sample = rules.some((r) => r.builtin) ? await visitAckSample(g.user.orgId, g.workspaceId) : null;
        return ok({ rules: rules.map((r) => ({ ...r, canControl: canControl(r, g.user.userId) })), settings, visitAckSample: sample });
    } catch (error) {
        return handleError(error, "규칙을 불러오지 못했어요.");
    }
}

export async function POST(req: NextRequest) {
    const body = await req.json().catch(() => null);
    const g = await guard(req, body?.workspaceId, { manage: true });
    if ("error" in g) return g.error;
    try {
        return ok(await createRule(g.user.orgId, g.workspaceId, body?.rule, { userId: g.user.userId }));
    } catch (error) {
        return handleError(error, "규칙을 저장하지 못했어요.");
    }
}
