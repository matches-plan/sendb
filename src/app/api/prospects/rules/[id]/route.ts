import { NextRequest } from "next/server";
import { fail, guard, handleError, ok, type ApiUser } from "@/lib/prospects/api";
import { deleteRule, getRule, saveRuleNote, setIncludeExisting, setRuleEnabled, updateRule, type ProspectRule } from "@/lib/prospects/store";
import { getActiveUserFromNextRequest } from "@/lib/auth";

type Ctx = { params: Promise<{ id: string }> };
type Loaded = { error: Response } | { error?: undefined; rule: ProspectRule; user: ApiUser };
async function load(req: NextRequest, params: Ctx["params"]): Promise<Loaded> {
    const user = await getActiveUserFromNextRequest(req);
    if (!user) return { error: fail("인증이 필요합니다.", 401) };
    const rule = await getRule(Number((await params).id), user.orgId);
    if (!rule) return { error: fail("규칙을 찾지 못했어요.", 404) };
    const g = await guard(req, rule.workspaceId, { manage: true });
    if ("error" in g && g.error) return { error: g.error };
    return { rule, user: user as ApiUser };
}

export async function PATCH(req: NextRequest, { params }: Ctx) {
    const l = await load(req, params);
    if (l.error) return l.error;
    const body = await req.json().catch(() => null);
    try {
        const actor = { userId: l.user.userId, name: l.user.name ?? l.user.email };
        if (typeof body?.includeExisting === "boolean" && !body?.rule) return ok(await setIncludeExisting(l.rule, body.includeExisting, actor));
        if (typeof body?.note === "string" && !body?.rule) return ok(await saveRuleNote(l.rule, body.note, l.user.name ?? l.user.email));
        if (typeof body?.enabled === "boolean" && !body?.rule) return ok(await setRuleEnabled(l.rule, body.enabled, actor));
        return ok(await updateRule(l.rule, body?.rule, actor));
    } catch (error) {
        return handleError(error, "규칙을 저장하지 못했어요.");
    }
}

export async function DELETE(req: NextRequest, { params }: Ctx) {
    const l = await load(req, params);
    if (l.error) return l.error;
    try {
        await deleteRule(l.rule, { userId: l.user.userId, name: l.user.name ?? l.user.email });
        return ok(null);
    } catch (error) {
        return handleError(error, "규칙을 지우지 못했어요.");
    }
}
