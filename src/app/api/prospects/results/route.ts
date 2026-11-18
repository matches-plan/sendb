import { NextRequest } from "next/server";
import { guard, handleError, ok } from "@/lib/prospects/api";
import { ruleResults } from "@/lib/prospects/service";
import { ensureSeeded } from "@/lib/prospects/store";

export async function GET(req: NextRequest) {
    const g = await guard(req, req.nextUrl.searchParams.get("workspaceId"));
    if ("error" in g) return g.error;
    try {
        await ensureSeeded(g.user.orgId, g.workspaceId);
        return ok(await ruleResults(g.user.orgId, g.workspaceId));
    } catch (error) {
        return handleError(error, "규칙 결과를 불러오지 못했어요.");
    }
}
