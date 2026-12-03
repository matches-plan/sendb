import { NextRequest, NextResponse } from "next/server";
import { db, webForms, webFormFields } from "@/lib/db";
import { eq, and, asc } from "drizzle-orm";
import { InvalidFormFields } from "@/lib/web-form-fields";
import { updateWebForm } from "@/lib/web-forms";
import { getActiveUserFromNextRequest } from "@/lib/auth";
import { requirePartitionAccess } from "@/lib/partition-access";

export async function GET(
    req: NextRequest,
    { params }: { params: Promise<{ id: string }> }
) {
    const user = await getActiveUserFromNextRequest(req);
    if (!user) {
        return NextResponse.json({ success: false, error: "인증이 필요합니다." }, { status: 401 });
    }

    const { id: idStr } = await params;
    const formId = Number(idStr);
    if (!formId) {
        return NextResponse.json({ success: false, error: "폼 ID가 필요합니다." }, { status: 400 });
    }

    try {
        const [form] = await db
            .select()
            .from(webForms)
            .where(and(eq(webForms.id, formId), eq(webForms.orgId, user.orgId)));

        if (!form) {
            return NextResponse.json({ success: false, error: "폼을 찾을 수 없습니다." }, { status: 404 });
        }

        const fields = await db
            .select()
            .from(webFormFields)
            .where(eq(webFormFields.formId, formId))
            .orderBy(asc(webFormFields.sortOrder));

        return NextResponse.json({ success: true, data: { ...form, fields } });
    } catch (error) {
        console.error("Web form fetch error:", error);
        return NextResponse.json({ success: false, error: "서버 오류가 발생했습니다." }, { status: 500 });
    }
}

export async function PUT(
    req: NextRequest,
    { params }: { params: Promise<{ id: string }> }
) {
    const user = await getActiveUserFromNextRequest(req);
    if (!user) {
        return NextResponse.json({ success: false, error: "인증이 필요합니다." }, { status: 401 });
    }

    const { id: idStr } = await params;
    const formId = Number(idStr);
    if (!formId) {
        return NextResponse.json({ success: false, error: "폼 ID가 필요합니다." }, { status: 400 });
    }

    const {
        name, title, description,
        completionTitle, completionMessage,
        completionButtonText, completionButtonUrl,
        coverImageUrl, coverColor,
        defaultValues, isActive,
        fields, partitionId,
    } = await req.json();

    try {
        const [existing] = await db
            .select()
            .from(webForms)
            .where(and(eq(webForms.id, formId), eq(webForms.orgId, user.orgId)));

        if (!existing) {
            return NextResponse.json({ success: false, error: "폼을 찾을 수 없습니다." }, { status: 404 });
        }

        // 리드가 쌓일 파티션 변경 — 내 조직의 리드관리 파티션이고 생성 권한이 있어야 한다. 워크스페이스는 파티션의 것을 쓴다.
        // 이미 들어온 리드는 원래 파티션에 그대로 있고, 바꾼 뒤 제출분부터 새 파티션에 쌓인다.
        let destination: { partitionId: number; workspaceId: number } | null = null;
        if (partitionId !== undefined && Number(partitionId) !== existing.partitionId) {
            const access = await requirePartitionAccess(user, Number(partitionId), "create");
            if (!access.ok) {
                return NextResponse.json({ success: false, error: access.error }, { status: access.status });
            }
            if (access.partition.category !== "lead") {
                return NextResponse.json({ success: false, error: "웹 폼은 리드관리 파티션으로만 연결할 수 있습니다." }, { status: 400 });
            }
            destination = { partitionId: access.partition.id, workspaceId: access.partition.workspaceId };
        }

        const { updated, updatedFields } = await updateWebForm(formId, {
            name, title, description,
            completionTitle, completionMessage, completionButtonText, completionButtonUrl,
            coverImageUrl, coverColor, defaultValues, isActive,
            ...(destination ?? {}),
        }, fields);

        return NextResponse.json({
            success: true,
            data: { ...updated, fields: updatedFields },
        });
    } catch (error) {
        if (error instanceof InvalidFormFields) return NextResponse.json({ success: false, error: error.message }, { status: 400 });
        console.error("Web form update error:", error);
        return NextResponse.json({ success: false, error: "서버 오류가 발생했습니다." }, { status: 500 });
    }
}

export async function DELETE(
    req: NextRequest,
    { params }: { params: Promise<{ id: string }> }
) {
    const user = await getActiveUserFromNextRequest(req);
    if (!user) {
        return NextResponse.json({ success: false, error: "인증이 필요합니다." }, { status: 401 });
    }

    const { id: idStr } = await params;
    const formId = Number(idStr);
    if (!formId) {
        return NextResponse.json({ success: false, error: "폼 ID가 필요합니다." }, { status: 400 });
    }

    try {
        const [existing] = await db
            .select({ id: webForms.id })
            .from(webForms)
            .where(and(eq(webForms.id, formId), eq(webForms.orgId, user.orgId)));

        if (!existing) {
            return NextResponse.json({ success: false, error: "폼을 찾을 수 없습니다." }, { status: 404 });
        }

        await db.delete(webForms).where(eq(webForms.id, formId));

        return NextResponse.json({ success: true, message: "폼이 삭제되었습니다." });
    } catch (error) {
        console.error("Web form delete error:", error);
        return NextResponse.json({ success: false, error: "서버 오류가 발생했습니다." }, { status: 500 });
    }
}
