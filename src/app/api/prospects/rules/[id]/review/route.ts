import { NextRequest } from "next/server";
import { queryClient } from "@/lib/db";
import { getActiveUserFromNextRequest } from "@/lib/auth";
import { fail, guard, handleError, ok } from "@/lib/prospects/api";
import { getRule } from "@/lib/prospects/store";
import { refreshReview } from "@/lib/prospects/review";

export const maxDuration = 60;

/** AI 가설 판단 다시 받기 */
export async function POST(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
    const user = await getActiveUserFromNextRequest(req);
    if (!user) return fail("인증이 필요합니다.", 401);
    const rule = await getRule(Number((await params).id), user.orgId);
    if (!rule) return fail("규칙을 찾지 못했어요.", 404);
    const g = await guard(req, rule.workspaceId);
    if ("error" in g && g.error) return g.error;
    try {
        const review = await refreshReview(queryClient, user.orgId, rule.id, user.userId);
        return review ? ok(review) : fail("아직 판정할 만큼 데이터가 모이지 않았어요.");
    } catch (error) {
        return handleError(error, "AI가 판단하지 못했어요.");
    }
}
