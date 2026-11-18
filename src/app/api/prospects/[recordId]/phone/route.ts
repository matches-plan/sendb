import { NextRequest } from "next/server";
import { queryClient } from "@/lib/db";
import { fail, guard, handleError, ok } from "@/lib/prospects/api";
import { loadProspects } from "@/lib/prospects/profiles";
import { findCompanyPhone } from "@/lib/prospects/phone";

export async function POST(req: NextRequest, { params }: { params: Promise<{ recordId: string }> }) {
    const body = await req.json().catch(() => null);
    const g = await guard(req, body?.workspaceId);
    if ("error" in g) return g.error;
    const recordId = Number((await params).recordId);
    try {
        const [profile] = await loadProspects(queryClient, { orgId: g.user.orgId, workspaceId: g.workspaceId, since: new Date(Date.now() - 400 * 86_400_000), recordIds: [recordId] });
        if (!profile) return fail("방문 기록이 있는 기업이 아니에요.", 404);
        const result = await findCompanyPhone(g.user.orgId, profile, g.user.userId);
        return ok(result);
    } catch (error) {
        return handleError(error, "전화번호를 찾지 못했어요.");
    }
}
