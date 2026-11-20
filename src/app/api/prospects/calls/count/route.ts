import { NextRequest } from "next/server";
import { handleError, ok, signedIn } from "@/lib/prospects/api";
import { dueCallCounts } from "@/lib/prospects/calls";

/** 사업부별 오늘까지 할 전화 수 — 메뉴·사업부 탭 빨간 표시 */
export async function GET(req: NextRequest) {
    const s = await signedIn(req);
    if ("error" in s) return s.error;
    try {
        return ok(await dueCallCounts(s.user.orgId));
    } catch (error) {
        return handleError(error, "전화 수를 불러오지 못했어요.");
    }
}
