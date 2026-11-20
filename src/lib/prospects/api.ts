/** 잠재리드 API 공통 — 로그인·사업부 확인·오류 응답 */
import { NextRequest, NextResponse } from "next/server";
import { ZodError } from "zod";
import { getActiveUserFromNextRequest } from "../auth";
import { ProspectRuleError, workspaceOrg } from "./store";
import { ProspectAiError } from "./ai-design";

export type ApiUser = NonNullable<Awaited<ReturnType<typeof getActiveUserFromNextRequest>>>;
export const fail = (error: string, status = 400) => NextResponse.json({ success: false, error }, { status });
export const ok = <T,>(data: T) => NextResponse.json({ success: true, data });

/** 로그인과 사업부(조직 소속)를 확인한다. manage=true면 멤버 권한은 막는다 (규칙·설정 바꾸기) */
export async function guard(req: NextRequest, workspaceId: unknown, opts: { manage?: boolean } = {}) {
    const user = await getActiveUserFromNextRequest(req);
    if (!user) return { error: fail("인증이 필요합니다.", 401) } as const;
    const ws = Number(workspaceId);
    if (!Number.isSafeInteger(ws) || ws <= 0 || !(await workspaceOrg(ws, user.orgId))) return { error: fail("사업부를 확인해 주세요.") } as const;
    if (opts.manage && user.role === "member") return { error: fail("관리자만 바꿀 수 있어요.", 403) } as const;
    return { user, workspaceId: ws } as const;
}

/** 로그인만 확인 (전화 한 건처럼 대상이 조직을 스스로 확인하는 요청) */
export async function signedIn(req: NextRequest) {
    const user = await getActiveUserFromNextRequest(req);
    return user ? ({ user } as const) : ({ error: fail("인증이 필요합니다.", 401) } as const);
}
export const actorOf = (user: ApiUser) => ({ userId: user.userId, name: user.name ?? user.email });

export function handleError(error: unknown, fallback: string) {
    if (error instanceof ZodError) return fail(error.issues[0]?.message ?? "입력값을 확인해 주세요.");
    if (error instanceof ProspectAiError) return fail(error.message, error.status);
    if (error instanceof ProspectRuleError) return fail(error.message);
    console.error("[prospects]", error);
    return fail(fallback, 500);
}
