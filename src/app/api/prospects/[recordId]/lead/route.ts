import { NextRequest } from "next/server";
import { fail, guard, handleError, ok } from "@/lib/prospects/api";
import { moveToLead } from "@/lib/prospects/calls";

/** 리드관리로 옮기기 — 그 사업부 리드함에 리드를 만들고 통화 댓글을 함께 옮긴다 */
export async function POST(req: NextRequest, { params }: { params: Promise<{ recordId: string }> }) {
    const body = await req.json().catch(() => null);
    const g = await guard(req, body?.workspaceId);
    if ("error" in g) return g.error;
    const recordId = Number((await params).recordId);
    if (!Number.isSafeInteger(recordId) || recordId <= 0) return fail("기업을 확인해 주세요.");
    try {
        return ok(await moveToLead(g.user, g.user.name ?? g.user.email, g.workspaceId, recordId));
    } catch (error) {
        return handleError(error, "리드관리로 옮기지 못했어요.");
    }
}
