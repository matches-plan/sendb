import { NextRequest } from "next/server";
import { z } from "zod";
import { actorOf, guard, handleError, ok } from "@/lib/prospects/api";
import { addCall, listCalls } from "@/lib/prospects/calls";

/** 전화ToDo 목록 — 남은 전화 + 최근 30일 완료 */
export async function GET(req: NextRequest) {
    const g = await guard(req, req.nextUrl.searchParams.get("workspaceId"));
    if ("error" in g) return g.error;
    try {
        return ok({ asOf: new Date().toISOString(), calls: await listCalls(g.user.orgId, g.workspaceId) });
    } catch (error) {
        return handleError(error, "전화ToDo를 불러오지 못했어요.");
    }
}

const addSchema = z.object({ workspaceId: z.number(), recordId: z.number().int().positive(), dueAt: z.string().datetime() });

/** 기업 창에서 전화할 일 올리기 */
export async function POST(req: NextRequest) {
    const body = await req.json().catch(() => null);
    const g = await guard(req, body?.workspaceId);
    if ("error" in g) return g.error;
    try {
        const input = addSchema.parse(body);
        return ok(await addCall(g.user.orgId, g.workspaceId, input.recordId, new Date(input.dueAt), actorOf(g.user)));
    } catch (error) {
        return handleError(error, "전화ToDo에 올리지 못했어요.");
    }
}
