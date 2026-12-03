import { NextRequest, NextResponse } from "next/server";
import { records } from "@/lib/db";
import { eq } from "drizzle-orm";
import { deleteRecordsWhere } from "@/lib/record-delete";
import { getActiveUserFromNextRequest } from "@/lib/auth";
import { requireRecordAccess } from "@/lib/partition-access";
import { broadcastToPartition } from "@/lib/sse";
import { updateRecordData } from "@/lib/record-update";

export async function GET(
    req: NextRequest,
    { params }: { params: Promise<{ id: string }> }
) {
    const user = await getActiveUserFromNextRequest(req);
    if (!user) {
        return NextResponse.json({ success: false, error: "인증이 필요합니다." }, { status: 401 });
    }

    const { id } = await params;
    const recordId = Number(id);
    if (!recordId) {
        return NextResponse.json({ success: false, error: "레코드 ID가 필요합니다." }, { status: 400 });
    }

    const access = await requireRecordAccess(user, recordId, "read");
    if (!access.ok) {
        return NextResponse.json({ success: false, error: access.error }, { status: access.status });
    }

    return NextResponse.json({ success: true, data: access.record });
}

export async function PATCH(
    req: NextRequest,
    { params }: { params: Promise<{ id: string }> }
) {
    const user = await getActiveUserFromNextRequest(req);
    if (!user) {
        return NextResponse.json({ success: false, error: "인증이 필요합니다." }, { status: 401 });
    }

    const { id } = await params;
    const recordId = Number(id);
    if (!recordId) {
        return NextResponse.json({ success: false, error: "레코드 ID가 필요합니다." }, { status: 400 });
    }

    const { data: newData } = await req.json();
    if (!newData || typeof newData !== "object") {
        return NextResponse.json({ success: false, error: "수정할 데이터가 필요합니다." }, { status: 400 });
    }

    try {
        const access = await requireRecordAccess(user, recordId, "update");
        if (!access.ok) {
            return NextResponse.json({ success: false, error: access.error }, { status: access.status });
        }
        const updated = await updateRecordData({
            existing: access.record,
            partition: access.partition,
            data: newData as Record<string, unknown>,
            actorId: user.userId,
            sessionId: req.headers.get("x-session-id") ?? undefined,
        });

        return NextResponse.json({ success: true, data: updated });
    } catch (error) {
        console.error("Record update error:", error);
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

    const { id } = await params;
    const recordId = Number(id);
    if (!recordId) {
        return NextResponse.json({ success: false, error: "레코드 ID가 필요합니다." }, { status: 400 });
    }

    try {
        const access = await requireRecordAccess(user, recordId, "delete");
        if (!access.ok) {
            return NextResponse.json({ success: false, error: access.error }, { status: access.status });
        }
        const existing = access.record;

        // 삭제 + 트래커 visitor 연결 해제(방문 기록 보존)를 한 트랜잭션으로 — 일괄·조건 삭제와 같은 함수
        await deleteRecordsWhere(user.orgId, [eq(records.id, recordId)]);

        broadcastToPartition(existing.partitionId, "record:deleted", {
            partitionId: existing.partitionId,
            recordId: existing.id,
        }, req.headers.get("x-session-id") as string);

        return NextResponse.json({ success: true, message: "레코드가 삭제되었습니다." });
    } catch (error) {
        console.error("Record delete error:", error);
        return NextResponse.json({ success: false, error: "서버 오류가 발생했습니다." }, { status: 500 });
    }
}
