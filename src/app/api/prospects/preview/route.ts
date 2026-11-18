import { NextRequest } from "next/server";
import { guard, handleError, ok } from "@/lib/prospects/api";
import { definitionSchema } from "@/lib/prospects/rules";
import { previewDefinition } from "@/lib/prospects/service";

export async function POST(req: NextRequest) {
    const body = await req.json().catch(() => null);
    const g = await guard(req, body?.workspaceId);
    if ("error" in g) return g.error;
    try {
        return ok(await previewDefinition(g.user.orgId, g.workspaceId, definitionSchema.parse(body?.definition)));
    } catch (error) {
        return handleError(error, "미리 돌려보지 못했어요.");
    }
}
