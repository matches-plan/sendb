import { NextRequest } from "next/server";
import { fail, guard, handleError, ok } from "@/lib/prospects/api";
import { reorderRules } from "@/lib/prospects/store";

export async function POST(req: NextRequest) {
    const body = await req.json().catch(() => null);
    const g = await guard(req, body?.workspaceId, { manage: true });
    if ("error" in g) return g.error;
    const ids = Array.isArray(body?.ids) ? body.ids.map(Number).filter((n: number) => Number.isSafeInteger(n)) : null;
    if (!ids?.length) return fail("순서를 확인해 주세요.");
    try {
        await reorderRules(g.user.orgId, g.workspaceId, ids);
        return ok(null);
    } catch (error) {
        return handleError(error, "순서를 저장하지 못했어요.");
    }
}
