import { NextRequest } from "next/server";
import { guard, handleError, ok } from "@/lib/prospects/api";
import { saveSettings } from "@/lib/prospects/store";

export async function PUT(req: NextRequest) {
    const body = await req.json().catch(() => null);
    const g = await guard(req, body?.workspaceId, { manage: true });
    if ("error" in g) return g.error;
    try {
        return ok(await saveSettings(g.user.orgId, g.workspaceId, body?.settings));
    } catch (error) {
        return handleError(error, "단계 기준을 저장하지 못했어요.");
    }
}
