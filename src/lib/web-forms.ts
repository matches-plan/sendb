import { asc, eq } from "drizzle-orm";
import { nanoid } from "nanoid";
import { db, webFormFields, webForms } from "@/lib/db";
import { saveWebFormFields } from "@/lib/web-form-fields";

/** 화면(POST/PUT /api/web-forms)과 MCP가 같이 쓰는 웹 폼 저장. 권한·파티션(리드관리만) 확인은 호출부 */

export async function createWebForm(params: {
    orgId: string;
    partition: { id: number; workspaceId: number };
    name: string;
    title: string;
    description?: string | null;
    createdBy: string;
    isActive?: number;
}) {
    const [form] = await db
        .insert(webForms)
        .values({
            orgId: params.orgId,
            workspaceId: params.partition.workspaceId,
            partitionId: params.partition.id,
            name: params.name,
            slug: nanoid(8),
            title: params.title,
            description: params.description || null,
            createdBy: params.createdBy,
            ...(params.isActive !== undefined ? { isActive: params.isActive } : {}),
        })
        .returning();
    return form;
}

export type WebFormPatch = Partial<Pick<typeof webForms.$inferInsert,
    "name" | "title" | "description" | "completionTitle" | "completionMessage" | "completionButtonText" | "completionButtonUrl"
    | "coverImageUrl" | "coverColor" | "defaultValues" | "isActive" | "partitionId" | "workspaceId">>;

/** 폼 정보와 문항을 한 트랜잭션으로 저장한다. fields를 주면 그 배열이 문항 전체가 된다(InvalidFormFields를 던질 수 있다) */
export async function updateWebForm(formId: number, patch: WebFormPatch, fields?: unknown) {
    return db.transaction(async (tx) => {
        await tx.select({ id: webForms.id }).from(webForms).where(eq(webForms.id, formId)).for("update");
        const defined = Object.fromEntries(Object.entries(patch).filter(([, v]) => v !== undefined));
        const [updated] = await tx.update(webForms).set({ ...defined, updatedAt: new Date() }).where(eq(webForms.id, formId)).returning();
        const updatedFields = fields === undefined
            ? await tx.select().from(webFormFields).where(eq(webFormFields.formId, formId)).orderBy(asc(webFormFields.sortOrder))
            : await saveWebFormFields(tx, formId, fields);
        return { updated, updatedFields };
    });
}
