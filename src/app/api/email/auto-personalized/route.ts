import { NextRequest, NextResponse } from "next/server";
import { db, emailAutoPersonalizedLinks, emailTemplateLinks, partitions, workspaces, products } from "@/lib/db";
import { eq, and, sql } from "drizzle-orm";
import { getActiveUserFromNextRequest } from "@/lib/auth";
import { createAiColdMailRule } from "@/lib/email-ai-rules";

export async function GET(req: NextRequest) {
    const user = await getActiveUserFromNextRequest(req);
    if (!user) {
        return NextResponse.json({ success: false, error: "인증이 필요합니다." }, { status: 401 });
    }

    try {
        const partitionIdParam = req.nextUrl.searchParams.get("partitionId");
        const partitionId = partitionIdParam ? Number(partitionIdParam) : null;

        const selectFields = {
            id: emailAutoPersonalizedLinks.id,
            orgId: emailAutoPersonalizedLinks.orgId,
            name: emailAutoPersonalizedLinks.name,
            partitionId: emailAutoPersonalizedLinks.partitionId,
            productId: emailAutoPersonalizedLinks.productId,
            productName: products.name,
            recipientField: emailAutoPersonalizedLinks.recipientField,
            companyField: emailAutoPersonalizedLinks.companyField,
            ctaUrl: emailAutoPersonalizedLinks.ctaUrl,
            prompt: emailAutoPersonalizedLinks.prompt,
            tone: emailAutoPersonalizedLinks.tone,
            model: emailAutoPersonalizedLinks.model,
            format: emailAutoPersonalizedLinks.format,
            triggerType: emailAutoPersonalizedLinks.triggerType,
            triggerCondition: emailAutoPersonalizedLinks.triggerCondition,
            autoResearch: emailAutoPersonalizedLinks.autoResearch,
            useSignaturePersona: emailAutoPersonalizedLinks.useSignaturePersona,
            useUnsubscribe: emailAutoPersonalizedLinks.useUnsubscribe,
            followupConfig: emailAutoPersonalizedLinks.followupConfig,
            senderProfileId: emailAutoPersonalizedLinks.senderProfileId,
            senderProfileIds: emailAutoPersonalizedLinks.senderProfileIds,
            signatureId: emailAutoPersonalizedLinks.signatureId,
            assetIds: emailAutoPersonalizedLinks.assetIds,
            preventDuplicate: emailAutoPersonalizedLinks.preventDuplicate,
            isActive: emailAutoPersonalizedLinks.isActive,
            isDraft: emailAutoPersonalizedLinks.isDraft,
            needsReview: emailAutoPersonalizedLinks.needsReview,
            // 진행 중인 AB 테스트(사람이 켠 지시사항 비교 또는 자동 준비 실험)가 있는가 — 목록의 'AB 테스트' 표시
            abTestActive: sql<boolean>`EXISTS (SELECT 1 FROM email_copy_experiments e WHERE e.rule_id = ${emailAutoPersonalizedLinks.id}
                AND e.org_id = ${emailAutoPersonalizedLinks.orgId}
                AND e.state IN ('running','paused','enrollment_closed','observing','decision_ready','data_check','insufficient_sample'))`,
            // 옮겨 오기 전 고정 본문 규칙이 아직 켜져 있으면 그 규칙으로 계속 나간다
            sourceTemplateActive: sql<number | null>`(SELECT ${emailTemplateLinks.isActive} FROM ${emailTemplateLinks} WHERE ${emailTemplateLinks.id} = ${emailAutoPersonalizedLinks.sourceTemplateLinkId})`,
            createdAt: emailAutoPersonalizedLinks.createdAt,
            updatedAt: emailAutoPersonalizedLinks.updatedAt,
        };

        if (partitionId) {
            const [partition] = await db
                .select()
                .from(partitions)
                .innerJoin(workspaces, eq(workspaces.id, partitions.workspaceId))
                .where(and(eq(partitions.id, partitionId), eq(workspaces.orgId, user.orgId)))
                .limit(1);

            if (!partition) {
                return NextResponse.json({ success: false, error: "파티션을 찾을 수 없습니다." }, { status: 404 });
            }

            const links = await db
                .select(selectFields)
                .from(emailAutoPersonalizedLinks)
                .leftJoin(products, eq(products.id, emailAutoPersonalizedLinks.productId))
                .where(eq(emailAutoPersonalizedLinks.partitionId, partitionId));

            return NextResponse.json({ success: true, data: links });
        }

        // 전체 조회
        const links = await db
            .select({ ...selectFields, partitionName: partitions.name })
            .from(emailAutoPersonalizedLinks)
            .leftJoin(products, eq(products.id, emailAutoPersonalizedLinks.productId))
            .innerJoin(partitions, eq(partitions.id, emailAutoPersonalizedLinks.partitionId))
            .innerJoin(workspaces, eq(workspaces.id, partitions.workspaceId))
            .where(eq(workspaces.orgId, user.orgId));

        return NextResponse.json({ success: true, data: links });
    } catch (error) {
        console.error("Auto personalized links fetch error:", error);
        return NextResponse.json({ success: false, error: "서버 오류가 발생했습니다." }, { status: 500 });
    }
}

export async function POST(req: NextRequest) {
    const user = await getActiveUserFromNextRequest(req);
    if (!user) {
        return NextResponse.json({ success: false, error: "인증이 필요합니다." }, { status: 401 });
    }

    try {
        const result = await createAiColdMailRule(user.orgId, await req.json());
        if (!result.ok) return NextResponse.json({ success: false, error: result.error }, { status: result.status });
        const created = result.rule;

        return NextResponse.json({ success: true, data: created }, { status: 201 });
    } catch (error) {
        console.error("Auto personalized link create error:", error);
        return NextResponse.json({ success: false, error: "서버 오류가 발생했습니다." }, { status: 500 });
    }
}
