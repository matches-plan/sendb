import { createHash } from "node:crypto";
import { compare, hash } from "bcryptjs";
import jwt from "jsonwebtoken";
import type { NextApiRequest } from "next";
import type { NextRequest, NextResponse } from "next/server";
import type { JWTPayload, OrgRole } from "@/types";
import { db, apiTokens, apiTokenScopes, partitions, workspaces, folders, users, organizationMembers } from "@/lib/db";
import { eq, and, gt, or, isNull } from "drizzle-orm";
import type { ApiTokenScope } from "@/lib/db";
import type { DbExec } from "@/lib/db/tx";
import { checkTokenVersion, isTokenVersionAcceptable, hasMinRole } from "./auth-admin-rules";
import { openPrivateValue, sealPrivateValue } from "./secret-box";

const JWT_SECRET: string = (() => {
    const secret = process.env.JWT_SECRET;
    if (!secret) {
        throw new Error("JWT_SECRET 환경 변수가 설정되지 않았습니다.");
    }
    return secret;
})();
const TOKEN_EXPIRY = "30d";
const TOKEN_EXPIRY_MS = 30 * 24 * 60 * 60 * 1000;

export async function hashPassword(password: string): Promise<string> {
    return hash(password, 10);
}

export async function verifyPassword(password: string, hashedPassword: string): Promise<boolean> {
    return compare(password, hashedPassword);
}

export function generateToken(payload: JWTPayload): string {
    return jwt.sign(payload, JWT_SECRET, { expiresIn: TOKEN_EXPIRY });
}

export function verifyToken(token: string): JWTPayload | null {
    try {
        const payload = jwt.verify(token, JWT_SECRET) as JWTPayload;
        // 멤버십을 지웠다가 재생성해도 이전 세션이 부활하지 않게 인스턴스를 구분한다.
        // 이 필드가 없는 기존 JWT는 안전하게 구분할 근거가 없어 재로그인을 요구한다.
        if (!Number.isSafeInteger(payload.membershipId) || payload.membershipId! <= 0) return null;
        return payload;
    } catch {
        return null;
    }
}

export function getTokenExpiry(token: string): number | null {
    try {
        const decoded = jwt.decode(token) as { exp?: number } | null;
        return decoded?.exp ? decoded.exp * 1000 : null;
    } catch {
        return null;
    }
}

export function getTokenExpiryMs(): number {
    return TOKEN_EXPIRY_MS;
}

export function getTokenFromRequest(req: NextApiRequest): string | null {
    const authHeader = req.headers.authorization;
    if (authHeader && authHeader.startsWith("Bearer ")) {
        return authHeader.substring(7);
    }
    const token = req.cookies.token;
    return token || null;
}

export function getUserFromRequest(req: NextApiRequest): JWTPayload | null {
    const token = getTokenFromRequest(req);
    if (!token) return null;
    return verifyToken(token);
}

/**
 * App Router version of getUserFromRequest.
 * Reads JWT from NextRequest cookies or Authorization header.
 */
export function getUserFromNextRequest(req: NextRequest): JWTPayload | null {
    const authHeader = req.headers.get("authorization");
    if (authHeader && authHeader.startsWith("Bearer ")) {
        const token = authHeader.substring(7);
        return verifyToken(token);
    }
    const token = req.cookies.get("token")?.value;
    if (!token) return null;
    return verifyToken(token);
}

/**
 * 활성 계정(users.is_active=1)의 현재 조직 멤버십. 없거나 계정이 비활성이면 undefined.
 * 직원 세션 확인(getActiveUserFromNextRequest·requireAdmin)과 고객 업무 권한(activeCustomerActor)이 같은 질의를 쓴다.
 */
export async function findActiveMembership(orgId: string, userId: string, exec: DbExec = db) {
    const [member] = await exec
        .select({
            membershipId: organizationMembers.id,
            role: organizationMembers.role,
            tokenVersion: organizationMembers.tokenVersion,
            isSuperAdmin: users.isSuperAdmin,
        })
        .from(organizationMembers)
        .innerJoin(users, eq(users.id, organizationMembers.userId))
        .where(
            and(
                eq(organizationMembers.organizationId, orgId),
                eq(organizationMembers.userId, userId),
                eq(users.isActive, 1)
            )
        );
    // 잘못 저장된 역할을 member가 아닌 관리자처럼 해석하는 일반 API를 통과시키지 않는다.
    return member && hasMinRole(member.role, "member") ? member : undefined;
}

/**
 * 세션 확인 범위.
 * - "org"(기본): 토큰의 조직에 지금도 속해 있어야 한다 — 일반 데이터 API
 * - "account": 계정 경로도 발급 멤버십을 확인한다. 제거된 JWT의 조직 전환·프로필 갱신 재발급을 막는다.
 */
export type SessionScope = "org" | "account";

/**
 * 검증된 JWT payload를 DB의 현재 상태로 다시 확인한다. 통과하지 못하면 null.
 *
 * - "org": organization_members(토큰 조직) + users.is_active=1 + token_version 일치.
 *   반환 role은 **DB의 현재 역할**, isSuperAdmin도 DB 값이다 — 강등·제거·비활성화가 다음 요청부터 반영된다.
 * - "account": 같은 검증을 거친다. 발급 조직에서 제거됐다면 다른 조직 사용도 재로그인이 필요하다.
 *
 * DB 오류는 삼키지 않고 던진다 — 일시 장애를 401로 바꾸면 화면이 로그아웃시켜 버린다.
 */
export async function resolveActiveUser(
    payload: JWTPayload,
    scope: SessionScope = "org",
    exec: DbExec = db
): Promise<JWTPayload | null> {
    // 슈퍼관리자 여부는 토큰이 아니라 DB에서 다시 채운다(조직 전환 뒤 토큰에서 빠져도 유지된다)
    const base: JWTPayload = { ...payload };
    delete base.isSuperAdmin;
    // account와 org 모두 동일한 세션 무효화 경계를 사용한다.
    void scope;
    const member = await findActiveMembership(payload.orgId, payload.userId, exec);
    if (!member) return null;
    if (!Number.isSafeInteger(payload.membershipId) || payload.membershipId !== member.membershipId) return null;
    if (!isTokenVersionAcceptable(checkTokenVersion(payload.tokenVersion, member.tokenVersion))) return null;
    return {
        ...base,
        role: member.role as OrgRole,
        ...(member.isSuperAdmin === 1 && { isSuperAdmin: true }),
    };
}

/**
 * 직원 API의 인증 진입점 — getUserFromNextRequest(서명만 확인) 대신 이것을 쓴다.
 * 토큰이 없거나 무효이거나, 제거·비활성·역할 변경(token_version 불일치)이면 null → 호출부는 401.
 * 공개 폼·외부 토큰(api/v1·MCP)·웹훅·추적 등 직원 JWT가 아닌 경로에는 쓰지 않는다.
 */
export async function getActiveUserFromNextRequest(
    req: NextRequest,
    options?: { scope?: SessionScope }
): Promise<JWTPayload | null> {
    const payload = getUserFromNextRequest(req);
    if (!payload) return null;
    return resolveActiveUser(payload, options?.scope ?? "org");
}

/** 새 세션 JWT를 만들어 쿠키에 싣는다. 로그인·조직 전환·생성·초대 수락·조직 삭제 후 전환·프로필 변경이 같은 설정을 쓴다. */
export async function setSessionCookie(response: NextResponse, payload: JWTPayload): Promise<string> {
    // 모든 발급 경로가 실제 저장된 멤버십 ID를 사용한다. 생성 시간이나 임의 버전을 추정하지 않는다.
    const member = await findActiveMembership(payload.orgId, payload.userId);
    if (!member || !Number.isSafeInteger(member.membershipId) || member.membershipId <= 0) {
        throw new Error("현재 조직 멤버십을 확인할 수 없습니다.");
    }
    if (payload.membershipId !== undefined && payload.membershipId !== member.membershipId) {
        throw new Error("멤버십이 변경되었습니다. 다시 로그인해주세요.");
    }
    const current = { ...payload, membershipId: member.membershipId, role: member.role as OrgRole, tokenVersion: member.tokenVersion };
    delete current.isSuperAdmin;
    if (member.isSuperAdmin === 1) current.isSuperAdmin = true;
    const token = generateToken(current);
    response.cookies.set("token", token, {
        path: "/",
        httpOnly: true,
        sameSite: "lax",
        maxAge: Math.floor(TOKEN_EXPIRY_MS / 1000),
        secure: process.env.NODE_ENV === "production",
    });
    return token;
}

const OAUTH_STATE_TTL_MS = 15 * 60 * 1000;
const oauthStateKey = () => createHash("sha256").update("sendb-oauth-state-v1\0" + JWT_SECRET).digest();

/**
 * 외부 OAuth(예: Meta) state를 봉인한다. base64 JSON과 달리 위조·변조할 수 없고 15분 뒤 만료된다.
 * purpose는 서로 다른 연동의 state를 바꿔 쓰지 못하게 하는 구분자다.
 */
export function sealOAuthState(purpose: string, payload: Record<string, unknown>): string {
    return sealPrivateValue(JSON.stringify({ ...payload, issuedAt: Date.now() }), `oauth:${purpose}`, oauthStateKey());
}

/** sealOAuthState로 만든 state를 연다. 위조·다른 용도·만료면 null. */
export function openOAuthState<T extends Record<string, unknown>>(purpose: string, value: string): T | null {
    try {
        const data = JSON.parse(openPrivateValue(value, `oauth:${purpose}`, oauthStateKey())) as T & { issuedAt?: number };
        if (typeof data.issuedAt !== "number" || Date.now() - data.issuedAt > OAUTH_STATE_TTL_MS) return null;
        return data;
    } catch {
        return null;
    }
}

export async function verifyApiToken(token: string, orgId: string): Promise<boolean> {
    try {
        const [apiToken] = await db
            .select()
            .from(apiTokens)
            .where(
                and(
                    eq(apiTokens.token, token),
                    eq(apiTokens.orgId, orgId),
                    eq(apiTokens.isActive, 1),
                    or(isNull(apiTokens.expiresAt), gt(apiTokens.expiresAt, new Date()))
                )
            );

        if (!apiToken) return false;

        await db
            .update(apiTokens)
            .set({ lastUsedAt: new Date() })
            .where(eq(apiTokens.id, apiToken.id));

        return true;
    } catch (error) {
        console.error("API token verification error:", error);
        return false;
    }
}

export function getApiTokenFromRequest(req: NextApiRequest): string | null {
    const authHeader = req.headers.authorization;
    if (authHeader && authHeader.startsWith("Bearer ")) {
        return authHeader.substring(7);
    }
    const apiKey = req.headers["x-api-key"];
    if (apiKey && typeof apiKey === "string") {
        return apiKey;
    }
    return null;
}

export async function authenticateRequest(
    req: NextApiRequest
): Promise<{ type: "jwt"; user: JWTPayload } | { type: "api-token"; orgId: string } | null> {
    const jwtUser = getUserFromRequest(req);
    if (jwtUser) {
        return { type: "jwt", user: jwtUser };
    }

    const apiToken = getApiTokenFromRequest(req);
    if (apiToken) {
        // API 토큰의 경우, orgId를 헤더에서 가져옴
        const orgIdHeader = req.headers["x-org-id"];
        const orgId = orgIdHeader ? String(orgIdHeader) : "";
        if (orgId && await verifyApiToken(apiToken, orgId)) {
            return { type: "api-token", orgId };
        }
    }

    return null;
}

// ============================================
// External API Token Auth (App Router)
// ============================================

export interface ApiTokenInfo {
    id: number;
    orgId: string;
    /** 토큰을 만든 사람 — MCP로 남긴 댓글·기록의 작성자 */
    userId?: string;
    scopes: ApiTokenScope[];
}

export function getApiTokenFromNextRequest(req: NextRequest): string | null {
    const authHeader = req.headers.get("authorization");
    if (authHeader && authHeader.startsWith("Bearer ")) {
        return authHeader.substring(7);
    }
    const apiKey = req.headers.get("x-api-key");
    return apiKey || null;
}

export async function resolveApiToken(tokenStr: string): Promise<ApiTokenInfo | null> {
    try {
        const [apiToken] = await db
            .select()
            .from(apiTokens)
            .where(
                and(
                    eq(apiTokens.token, tokenStr),
                    eq(apiTokens.isActive, 1),
                    or(isNull(apiTokens.expiresAt), gt(apiTokens.expiresAt, new Date()))
                )
            );

        if (!apiToken) return null;

        const scopes = await db
            .select()
            .from(apiTokenScopes)
            .where(eq(apiTokenScopes.tokenId, apiToken.id));

        await db
            .update(apiTokens)
            .set({ lastUsedAt: new Date() })
            .where(eq(apiTokens.id, apiToken.id));

        return { id: apiToken.id, orgId: apiToken.orgId, userId: apiToken.createdBy, scopes };
    } catch (error) {
        console.error("API token resolution error:", error);
        return null;
    }
}

type Permission = "read" | "create" | "update" | "delete";

export async function checkTokenAccess(
    tokenInfo: ApiTokenInfo,
    partitionId: number,
    permission: Permission
): Promise<boolean> {
    const [partition] = await db
        .select({
            folderId: partitions.folderId,
            workspaceId: partitions.workspaceId,
            orgId: workspaces.orgId,
        })
        .from(partitions)
        .innerJoin(workspaces, eq(partitions.workspaceId, workspaces.id))
        .where(eq(partitions.id, partitionId));

    if (!partition) return false;

    // 토큰은 발급 조직 밖으로 나갈 수 없다 — scope 종류와 무관한 공통 경계
    if (partition.orgId !== tokenInfo.orgId) return false;

    return tokenScopeCovers(tokenInfo.scopes, { id: partitionId, ...partition }, permission);
}

/** 토큰 scope 중 하나가 이 파티션 위치를 해당 권한으로 덮는지(조직 경계는 호출부가 이미 확인했다고 본다). */
export function tokenScopeCovers(
    scopes: Pick<ApiTokenScope, "scopeType" | "scopeId" | "permissions">[],
    partition: { id: number; folderId: number | null; workspaceId: number },
    permission: Permission
): boolean {
    for (const scope of scopes) {
        if (!scope.permissions[permission]) continue;

        if (scope.scopeType === "org") return true;
        if (scope.scopeType === "partition" && scope.scopeId === partition.id) return true;
        if (scope.scopeType === "folder" && partition.folderId === scope.scopeId) return true;
        if (scope.scopeType === "workspace" && partition.workspaceId === scope.scopeId) return true;
    }
    return false;
}

/**
 * 토큰으로 접근 가능한 파티션 범위. org scope가 권한을 주면 null(조직 전체 — 추가 조건 없음),
 * 아니면 접근 가능한 파티션 id 목록. 목록형 외부 도구(MCP 목록·로그, v1 파티션 목록)가 IN 조건으로 쓴다.
 */
export async function tokenAccessiblePartitions(
    tokenInfo: ApiTokenInfo,
    permission: Permission = "read"
): Promise<{ partitionIds: number[]; workspaceIds: number[] } | null> {
    if (tokenInfo.scopes.some((scope) => scope.scopeType === "org" && scope.permissions[permission])) return null;
    const rows = await db
        .select({ id: partitions.id, folderId: partitions.folderId, workspaceId: partitions.workspaceId })
        .from(partitions)
        .innerJoin(workspaces, eq(partitions.workspaceId, workspaces.id))
        .where(eq(workspaces.orgId, tokenInfo.orgId));
    const covered = rows.filter((row) => tokenScopeCovers(tokenInfo.scopes, row, permission));
    // 파티션이 아직 없는 워크스페이스도 workspace scope면 목록에 보인다
    const workspaceIds = new Set(covered.map((row) => row.workspaceId));
    for (const scope of tokenInfo.scopes) {
        if (scope.scopeType === "workspace" && scope.permissions[permission]) workspaceIds.add(scope.scopeId);
    }
    return { partitionIds: covered.map((row) => row.id), workspaceIds: [...workspaceIds] };
}

export interface ScopeInput {
    scopeType: string;
    scopeId: number;
    permissions: { read: boolean; create: boolean; update: boolean; delete: boolean };
}

/**
 * 토큰 발급/수정 시 요청된 scope가 유효하고 해당 org에 속하는지 검증한다.
 * 통과하면 저장 가능한 형태(org 스코프는 scopeId를 0으로 정규화)를 돌려주고,
 * 실패하면 사용자에게 보여줄 에러 메시지를 돌려준다.
 */
export async function validateTokenScopes(
    scopes: ScopeInput[],
    orgId: string
): Promise<{ ok: true; scopes: ScopeInput[] } | { ok: false; error: string }> {
    const normalized: ScopeInput[] = [];

    for (const scope of scopes) {
        if (!["org", "workspace", "folder", "partition"].includes(scope.scopeType)) {
            return { ok: false, error: `유효하지 않은 범위 유형: ${scope.scopeType}` };
        }

        // org 스코프는 토큰의 orgId 자체가 범위라 대상 검증이 없다
        if (scope.scopeType === "org") {
            normalized.push({ ...scope, scopeId: 0 });
            continue;
        }

        if (scope.scopeType === "workspace") {
            const [ws] = await db
                .select({ id: workspaces.id })
                .from(workspaces)
                .where(and(eq(workspaces.id, scope.scopeId), eq(workspaces.orgId, orgId)));
            if (!ws) return { ok: false, error: "워크스페이스를 찾을 수 없습니다." };
        } else if (scope.scopeType === "folder") {
            const [f] = await db
                .select({ id: folders.id })
                .from(folders)
                .innerJoin(workspaces, eq(folders.workspaceId, workspaces.id))
                .where(and(eq(folders.id, scope.scopeId), eq(workspaces.orgId, orgId)));
            if (!f) return { ok: false, error: "폴더를 찾을 수 없습니다." };
        } else {
            const [p] = await db
                .select({ id: partitions.id })
                .from(partitions)
                .innerJoin(workspaces, eq(partitions.workspaceId, workspaces.id))
                .where(and(eq(partitions.id, scope.scopeId), eq(workspaces.orgId, orgId)));
            if (!p) return { ok: false, error: "파티션을 찾을 수 없습니다." };
        }

        normalized.push(scope);
    }

    return { ok: true, scopes: normalized };
}
