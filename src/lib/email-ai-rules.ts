import { and, eq } from "drizzle-orm";
import { db, emailAutoPersonalizedLinks, partitions, products, workspaces } from "@/lib/db";
import { modelUnavailableReason } from "@/lib/ai/client";
import { resolveRuleSenderPool } from "@/lib/email-sender-resolver";

/**
 * AI 콜드메일 규칙 만들기 — 화면(POST /api/email/auto-personalized)과 MCP가 같은 길을 탄다.
 * isDraft면 꺼진 채(isActive=0)로 만든다. MCP는 늘 초안으로만 만든다.
 */
/* eslint-disable @typescript-eslint/no-explicit-any */
export async function createAiColdMailRule(orgId: string, input: unknown) {
    const {
        name,
        partitionId,
        productId,
        recipientField,
        companyField,
        ctaUrl,
        prompt,
        tone,
        model,
        format = "plain",
        triggerType = "on_create",
        triggerCondition,
        autoResearch = 1,
        useSignaturePersona = 0,
        useUnsubscribe = 0,
        followupConfig,
        isActive,
        isDraft,
        preventDuplicate = 0,
        senderProfileId,
        senderProfileIds,
        signatureId,
        assetIds,
    } = input as Record<string, any>;

    const isDraftFlag = isDraft ? 1 : 0;

    // 연결되지 않은 AI 모델로는 규칙을 만들지 않는다 — 만들면 자동 메일이 작성 단계에서 멈춘다
    if (typeof model === "string" && model) {
        const reason = modelUnavailableReason(model);
        if (reason) return { ok: false as const, error: reason, status: 400 };
    }

    if (!partitionId) {
        return { ok: false as const, error: "partitionId는 필수입니다.", status: 400 };
    }

    // draft가 아닐 때만 필수 필드 검증
    if (!isDraftFlag && (!recipientField || !companyField)) {
        return { ok: false as const, error: "recipientField, companyField는 필수입니다.", status: 400 };
    }

    // 파티션 소유권 확인
    const [partition] = await db
        .select()
        .from(partitions)
        .innerJoin(workspaces, eq(workspaces.id, partitions.workspaceId))
        .where(and(eq(partitions.id, partitionId), eq(workspaces.orgId, orgId)))
        .limit(1);

    if (!partition) {
        return { ok: false as const, error: "파티션을 찾을 수 없습니다.", status: 404 };
    }

    // 제품 소유권 확인
    if (productId) {
        const [product] = await db
            .select()
            .from(products)
            .where(and(eq(products.id, productId), eq(products.orgId, orgId)))
            .limit(1);
        if (!product) {
            return { ok: false as const, error: "제품을 찾을 수 없습니다.", status: 404 };
        }
    }

    // 발신 주소 묶음: 이 조직 주소인지 확인하고 senderProfileId를 묶음의 첫 주소로 맞춘다
    const senderPool = await resolveRuleSenderPool(orgId, { senderProfileId, senderProfileIds });
    if (!senderPool.ok) {
        return { ok: false as const, error: senderPool.error, status: 400 };
    }

    const [created] = await db
        .insert(emailAutoPersonalizedLinks)
        .values({
            orgId: orgId,
            name: name || null,
            partitionId,
            productId: productId || null,
            recipientField: recipientField || "",
            companyField: companyField || "",
            ctaUrl: ctaUrl || null,
            prompt: prompt || null,
            tone: tone || null,
            model: model || null,
            format: format || "plain",
            triggerType,
            triggerCondition: triggerCondition || null,
            autoResearch: autoResearch ?? 1,
            useSignaturePersona: useSignaturePersona ?? 0,
            useUnsubscribe: useUnsubscribe ?? 0,
            followupConfig: followupConfig || null,
            // draft는 자동으로 isActive=0
            isActive: isDraftFlag ? 0 : (isActive ?? 1),
            isDraft: isDraftFlag,
            preventDuplicate: preventDuplicate ? 1 : 0,
            senderProfileId: senderPool.value?.senderProfileId ?? null,
            senderProfileIds: senderPool.value?.senderProfileIds ?? null,
            signatureId: signatureId || null,
            assetIds: Array.isArray(assetIds) && assetIds.length > 0 ? assetIds : null,
        })
        .returning();

    return { ok: true as const, rule: created };
}
