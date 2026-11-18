/** AI로 회사 공개 대표번호 찾기 — 개인 휴대폰(010)은 받지 않는다. 사람이 넣은 번호는 덮어쓰지 않는다 */
import { checkTokenQuota, generateFieldEnrichment, getSearchAiClient, logAiUsage, updateTokenUsage } from "../ai";
import { saveState } from "./store";
import type { ProspectProfile } from "./rules";

export function cleanCompanyPhone(raw: string | undefined): string | null {
    const value = (raw ?? "").trim();
    const digits = value.replace(/\D/g, "");
    if (digits.length < 8 || digits.length > 12) return null;
    if (/^01[016789]/.test(digits)) return null;
    return value.replace(/[^\d+\-() ]/g, "").trim() || null;
}

export async function findCompanyPhone(orgId: string, profile: Pick<ProspectProfile, "workspaceId" | "recordId" | "company" | "email">, userId: string | null) {
    const domain = profile.email.split("@")[1] ?? "";
    const freeMail = /^(gmail|naver|daum|hanmail|kakao|nate|hotmail|outlook|yahoo|icloud)\./i.test(domain);
    const name = profile.company || (!freeMail ? domain : "");
    if (!name) {
        await saveState(orgId, profile.workspaceId, profile.recordId, { phoneStatus: "not_found", phoneCheckedAt: new Date() });
        return { found: false as const, reason: "회사 이름을 몰라 찾지 못했어요." };
    }
    const client = getSearchAiClient();
    if (!client) return { found: false as const, reason: "AI 서비스를 사용할 수 없어요." };
    const quota = await checkTokenQuota(orgId);
    if (!quota.allowed) return { found: false as const, reason: "이번 달 AI 사용량을 넘었어요." };
    const result = await generateFieldEnrichment(client, {
        searchValue: name,
        fields: [
            { key: "phone", label: "회사 대표 전화번호 (회사가 공개한 번호만, 개인 휴대폰 번호 제외)" },
            { key: "source", label: "번호를 확인한 페이지 주소 (URL)" },
        ],
        additionalContext: { 회사명: profile.company, 이메일_도메인: freeMail ? "" : domain },
    });
    const tokens = result.usage.promptTokens + result.usage.completionTokens;
    if (tokens > 0) {
        await updateTokenUsage(orgId, tokens);
        await logAiUsage({ orgId, userId, provider: client.provider, model: client.model, promptTokens: result.usage.promptTokens, completionTokens: result.usage.completionTokens, purpose: "prospect_phone" });
    }
    const phone = cleanCompanyPhone(result.data.phone);
    const source = /^https?:\/\//.test(result.data.source ?? "") ? result.data.source! : (result.sources[0]?.url ?? null);
    const state = await saveState(orgId, profile.workspaceId, profile.recordId, phone
        ? { phone, phoneSource: source, phoneStatus: "found", phoneCheckedAt: new Date() }
        : { phoneStatus: "not_found", phoneCheckedAt: new Date() });
    return phone ? { found: true as const, phone, source, state } : { found: false as const, reason: "공개된 대표번호를 찾지 못했어요.", state };
}
