import { NextRequest } from "next/server";
import { guard, handleError, ok } from "@/lib/prospects/api";
import { benefitResults } from "@/lib/prospects/service";

export async function GET(req: NextRequest) {
    const g = await guard(req, req.nextUrl.searchParams.get("workspaceId"));
    if ("error" in g) return g.error;
    try {
        return ok(await benefitResults(g.user.orgId, g.workspaceId));
    } catch (error) {
        return handleError(error, "혜택 효과를 불러오지 못했어요.");
    }
}
