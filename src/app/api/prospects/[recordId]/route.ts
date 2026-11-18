import { NextRequest } from "next/server";
import { z } from "zod";
import { fail, guard, handleError, ok } from "@/lib/prospects/api";
import { prospectDetail } from "@/lib/prospects/service";
import { saveState } from "@/lib/prospects/store";

type Ctx = { params: Promise<{ recordId: string }> };
const recordOf = async (params: Ctx["params"]) => {
    const id = Number((await params).recordId);
    return Number.isSafeInteger(id) && id > 0 ? id : null;
};

export async function GET(req: NextRequest, { params }: Ctx) {
    const g = await guard(req, req.nextUrl.searchParams.get("workspaceId"));
    if ("error" in g) return g.error;
    const recordId = await recordOf(params);
    if (!recordId) return fail("기업을 확인해 주세요.");
    try {
        const data = await prospectDetail(g.user.orgId, g.workspaceId, recordId);
        return data ? ok(data) : fail("방문 기록이 있는 기업이 아니에요.", 404);
    } catch (error) {
        return handleError(error, "기업 정보를 불러오지 못했어요.");
    }
}

const patchSchema = z.object({
    workspaceId: z.number(),
    followup: z.enum(["new", "planned", "contacted", "consulting", "closed"]).optional(),
    dueAt: z.string().datetime().nullable().optional(),
    note: z.string().max(2000).optional(),
    paused: z.boolean().optional(),
    phone: z.string().trim().max(40).optional(),
});

export async function PATCH(req: NextRequest, { params }: Ctx) {
    const body = await req.json().catch(() => null);
    const g = await guard(req, body?.workspaceId);
    if ("error" in g) return g.error;
    const recordId = await recordOf(params);
    if (!recordId) return fail("기업을 확인해 주세요.");
    try {
        const { workspaceId: _ws, dueAt, phone, ...rest } = patchSchema.parse(body);
        const state = await saveState(g.user.orgId, g.workspaceId, recordId, {
            ...rest,
            ...(dueAt !== undefined ? { dueAt: dueAt ? new Date(dueAt) : null } : {}),
            ...(phone !== undefined ? { phone: phone || null, phoneSource: phone ? "직접 입력" : null, phoneStatus: phone ? "manual" : null } : {}),
            updatedByName: g.user.name ?? g.user.email,
        });
        return ok(state);
    } catch (error) {
        return handleError(error, "저장하지 못했어요.");
    }
}
