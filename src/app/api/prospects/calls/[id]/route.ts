import { NextRequest } from "next/server";
import { z } from "zod";
import { actorOf, fail, handleError, ok, signedIn } from "@/lib/prospects/api";
import { completeCall, setCallDone, updateCall } from "@/lib/prospects/calls";
import { CALL_RESULTS, type CallResult } from "@/lib/prospects/rules";

const schema = z.object({
    complete: z.object({
        result: z.enum(Object.keys(CALL_RESULTS) as [CallResult, ...CallResult[]], { message: "통화 결과를 골라 주세요." }),
        note: z.string().max(5000).default(""),
        nextDueAt: z.string().datetime().nullable().default(null),
    }).optional(),
    dueAt: z.string().datetime().optional(),
    cancel: z.literal(true).optional(),
    /** 기업 창 체크박스 — 결과 없이 완료·되돌리기 */
    done: z.boolean().optional(),
});

/** 전화 완료(결과 필수) · 체크로 완료/되돌리기 · 기한 바꾸기 · 지우기 */
export async function PATCH(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
    const s = await signedIn(req);
    if ("error" in s) return s.error;
    const id = Number((await params).id);
    if (!Number.isSafeInteger(id) || id <= 0) return fail("전화를 확인해 주세요.");
    try {
        const input = schema.parse(await req.json().catch(() => null));
        if (input.complete) {
            const { result, note, nextDueAt } = input.complete;
            if (CALL_RESULTS[result].connected && !note.trim()) return fail("통화 내용을 적어 주세요.");
            return ok(await completeCall(s.user.orgId, id, { result, note, nextDueAt: nextDueAt ? new Date(nextDueAt) : null }, actorOf(s.user)));
        }
        if (input.done !== undefined) return ok(await setCallDone(s.user.orgId, id, input.done, actorOf(s.user)));
        return ok(await updateCall(s.user.orgId, id, { dueAt: input.dueAt ? new Date(input.dueAt) : undefined, cancel: input.cancel }));
    } catch (error) {
        return handleError(error, "저장하지 못했어요.");
    }
}
