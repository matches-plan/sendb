import { NextRequest } from "next/server";
import { guard, handleError, ok } from "@/lib/prospects/api";
import { prospectList } from "@/lib/prospects/service";

export async function GET(req: NextRequest) {
    const g = await guard(req, req.nextUrl.searchParams.get("workspaceId"));
    if ("error" in g) return g.error;
    try {
        return ok(await prospectList(g.user.orgId, g.workspaceId));
    } catch (error) {
        return handleError(error, "잠재리드를 불러오지 못했어요.");
    }
}
