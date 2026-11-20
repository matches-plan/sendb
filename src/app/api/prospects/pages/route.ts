import { NextRequest } from "next/server";
import { guard, handleError, ok } from "@/lib/prospects/api";
import { prospectOverview } from "@/lib/prospects/service";

/** 잠재리드가 많이 본 페이지 — 규칙 조건 「페이지」 고르기용 */
export async function GET(req: NextRequest) {
    const g = await guard(req, req.nextUrl.searchParams.get("workspaceId"));
    if ("error" in g) return g.error;
    try {
        return ok((await prospectOverview(g.user.orgId, g.workspaceId)).topPages);
    } catch (error) {
        return handleError(error, "페이지를 불러오지 못했어요.");
    }
}
