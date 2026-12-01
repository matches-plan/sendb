import { NextRequest } from "next/server";
import { guard, handleError, ok } from "@/lib/prospects/api";
import { prospectListsByRule } from "@/lib/prospects/service";
import { ensureSeeded } from "@/lib/prospects/store";

/** 잠재리드 목록 — 규칙별 */
export async function GET(req: NextRequest) {
    const g = await guard(req, req.nextUrl.searchParams.get("workspaceId"));
    if ("error" in g) return g.error;
    try {
        await ensureSeeded(g.user.orgId, g.workspaceId);
        return ok(await prospectListsByRule(g.user.orgId, g.workspaceId));
    } catch (error) {
        return handleError(error, "잠재리드 목록을 불러오지 못했어요.");
    }
}
