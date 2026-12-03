import { and, asc, count, eq, inArray } from "drizzle-orm";
import { db, fieldDefinitions, organizationMembers, partitions, webFormFields, webForms, workspaces } from "@/lib/db";
import { checkTokenAccess, tokenAccessiblePartitions } from "@/lib/auth";
import type { ApiTokenInfo } from "@/lib/auth";
import { partitionFieldsWhere } from "@/lib/partition-fields";
import { createSalesLead } from "@/lib/sales/leads";
import { createMeeting, listMeetings, parseMeetingInput } from "@/lib/sales/meetings";
import { InvalidFormFields } from "@/lib/web-form-fields";
import { createWebForm, updateWebForm, type WebFormPatch } from "@/lib/web-forms";
import { ok, type ToolHandler } from "./types";
import { McpError, appLink, categoryOf, num, parseKst, requireRecord, requireWorkspace, str, tokenActor } from "./scope";
import { summarizeData } from "./lead-tools";

/**
 * 영업(밖에서 만난 B2B 상대)과 웹 폼 MCP 도구, 파티션 필드 조회.
 * 웹 폼은 MCP로 만들면 「비공개(isActive=0)」로 시작한다 — 공개는 사람이 화면에서 확인한 뒤.
 */

const FORM_FIELD_TYPES = ["text", "email", "phone", "textarea", "select", "checkbox", "date"];

export const SALES_FORM_TOOL_DEFINITIONS = [
    {
        name: "list_partition_fields",
        description: "파티션의 필드(칸) 목록 — key·이름·종류·필수·선택지. create_record의 data key, 웹 폼 문항의 linkedFieldKey를 정할 때 본다.",
        inputSchema: { type: "object" as const, properties: { partitionId: { type: "number", description: "파티션 ID" } }, required: ["partitionId"] },
    },
    {
        name: "create_sales_lead",
        description: "영업 상대(행사·미팅 등 밖에서 만난 사람)를 영업에 추가한다. 먼저 find_records(category='sales')로 이미 있는지 확인한다. 같은 회사 사람은 companyName을 똑같이 쓴다.",
        inputSchema: {
            type: "object" as const,
            properties: {
                workspaceIds: { type: "array", items: { type: "number" }, description: "관련 사업부 (첫 번째가 등록 사업부)" },
                companyName: { type: "string", description: "회사명 ((주) 없이)" },
                name: { type: "string", description: "이름" },
                contactTitle: { type: "string", description: "직함" },
                phone: { type: "string", description: "전화번호" },
                email: { type: "string", description: "이메일" },
                address: { type: "string", description: "회사 주소" },
                profileNote: { type: "string", description: "어디서 만났고 어떤 사람인지" },
                ownerUserId: { type: "string", description: "담당자 userId ('me' 가능, 기본 토큰 주인)" },
            },
            required: ["workspaceIds", "companyName", "name"],
        },
    },
    {
        name: "add_sales_meeting",
        description: "영업 상대와의 미팅 기록 — 날짜·제목·참석자·메모·녹취 원문·요약·할 일(액션플랜). 할 일 기한은 영업ToDo에 올라가고 가장 가까운 기한이 다음 연락일이 된다.",
        inputSchema: {
            type: "object" as const,
            properties: {
                recordId: { type: "number", description: "영업 상대 레코드 ID" },
                metAt: { type: "string", description: "미팅 날짜시간 ISO 또는 YYYY-MM-DD" },
                title: { type: "string", description: "제목" },
                attendees: { type: "string", description: "참석자" },
                notes: { type: "string", description: "메모" },
                transcript: { type: "string", description: "녹취 원문" },
                summary: { type: "string", description: "요약" },
                actionItems: { type: "array", items: { type: "object" }, description: "[{content, dueDate: YYYY-MM-DD, ownerUserId?}] 최대 20" },
                linkedRecordIds: { type: "array", items: { type: "number" }, description: "함께 참석한 같은 회사 영업 상대들" },
            },
            required: ["recordId", "metAt"],
        },
    },
    {
        name: "list_sales_meetings",
        description: "영업 상대의 미팅 기록과 남은 할 일.",
        inputSchema: { type: "object" as const, properties: { recordId: { type: "number", description: "영업 상대 레코드 ID" } }, required: ["recordId"] },
    },
    {
        name: "list_web_forms",
        description: "웹 폼(신청서) 목록 — 연결된 리드관리 파티션, 공개 여부, 공개 주소, 문항 수.",
        inputSchema: { type: "object" as const, properties: { workspaceId: { type: "number", description: "사업부" } } },
    },
    {
        name: "get_web_form",
        description: "웹 폼 하나의 설정과 문항 전체 (문항 id 포함 — update_web_form에서 기존 문항을 유지하려면 id를 그대로 보낸다).",
        inputSchema: { type: "object" as const, properties: { formId: { type: "number", description: "폼 ID" } }, required: ["formId"] },
    },
    {
        name: "create_web_form",
        description: `웹 폼을 만든다. 제출하면 리드관리 파티션에 리드로 쌓인다. 비공개로 시작한다(사람이 화면에서 보고 공개). 문항 fieldType: ${FORM_FIELD_TYPES.join(", ")}. 문항의 linkedFieldKey는 list_partition_fields의 key — 없으면 그 답은 저장되지 않는다.`,
        inputSchema: {
            type: "object" as const,
            properties: {
                partitionId: { type: "number", description: "리드관리 파티션 ID" },
                name: { type: "string", description: "관리용 이름" },
                title: { type: "string", description: "폼 제목 (방문자에게 보임)" },
                description: { type: "string", description: "폼 설명" },
                fields: { type: "array", items: { type: "object" }, description: "[{label, fieldType, linkedFieldKey, isRequired, placeholder?, description?, options?}]" },
                completionTitle: { type: "string", description: "제출 완료 제목" },
                completionMessage: { type: "string", description: "제출 완료 문구" },
                defaultValues: { type: "array", items: { type: "object" }, description: "[{field, value}] 제출 리드에 자동으로 채울 값 (예: 유입경로)" },
            },
            required: ["partitionId", "name", "title", "fields"],
        },
    },
    {
        name: "update_web_form",
        description: "비공개 웹 폼 수정. fields를 주면 그 배열이 문항 전체가 된다(기존 문항은 id 포함, 빠진 문항은 지워짐). 공개 중인 폼은 고칠 수 없고, 공개·비공개도 바꿀 수 없다 — 화면에서.",
        inputSchema: {
            type: "object" as const,
            properties: {
                formId: { type: "number", description: "폼 ID" },
                name: { type: "string" }, title: { type: "string" }, description: { type: "string" },
                completionTitle: { type: "string" }, completionMessage: { type: "string" },
                completionButtonText: { type: "string" }, completionButtonUrl: { type: "string" },
                defaultValues: { type: "array", items: { type: "object" } },
                fields: { type: "array", items: { type: "object" } },
            },
            required: ["formId"],
        },
    },
];

async function partitionRow(tokenInfo: ApiTokenInfo, partitionId: unknown, permission: "read" | "create") {
    const id = num(partitionId);
    if (!id) throw new McpError("partitionId가 필요합니다. list_partitions로 확인하세요.");
    const [row] = await db.select({ partition: partitions, defaultFieldTypeId: workspaces.defaultFieldTypeId })
        .from(partitions).innerJoin(workspaces, eq(workspaces.id, partitions.workspaceId))
        .where(and(eq(partitions.id, id), eq(workspaces.orgId, tokenInfo.orgId))).limit(1);
    if (!row) throw new McpError(`파티션 ${id}를 찾을 수 없습니다.`);
    if (!(await checkTokenAccess(tokenInfo, id, permission))) throw new McpError(`파티션 ${id}에 ${permission} 권한이 없습니다.`);
    return row;
}

/** 담당자로 지정할 사람이 이 조직 구성원인지 — 'me'나 빈 값은 토큰 주인 */
async function memberId(tokenInfo: ApiTokenInfo, raw: unknown, fallback: string) {
    if (!raw || raw === "me") return fallback;
    const id = String(raw);
    if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id)) throw new McpError(`담당자 userId 형식이 아닙니다: ${id}. whoami의 members에서 고르세요.`);
    const [m] = await db.select({ id: organizationMembers.userId }).from(organizationMembers)
        .where(and(eq(organizationMembers.organizationId, tokenInfo.orgId), eq(organizationMembers.userId, id))).limit(1);
    if (!m) throw new McpError(`담당자 ${id}를 찾을 수 없습니다. whoami의 members에서 userId를 고르세요.`);
    return id;
}

async function loadForm(tokenInfo: ApiTokenInfo, formId: unknown) {
    const id = num(formId);
    if (!id) throw new McpError("formId가 필요합니다. list_web_forms로 확인하세요.");
    const [form] = await db.select().from(webForms).where(and(eq(webForms.id, id), eq(webForms.orgId, tokenInfo.orgId))).limit(1);
    if (!form) throw new McpError(`웹 폼 ${id}를 찾을 수 없습니다.`);
    return form;
}

const formView = (f: typeof webForms.$inferSelect) => ({
    id: f.id, name: f.name, title: f.title, description: f.description, partitionId: f.partitionId, workspaceId: f.workspaceId,
    published: !!f.isActive, publicUrl: appLink(`/f/${f.slug}`), editUrl: appLink(`/web-forms/${f.id}`),
    completionTitle: f.completionTitle, completionMessage: f.completionMessage, defaultValues: f.defaultValues,
});

function formPatch(args: Record<string, unknown>): WebFormPatch {
    const patch: WebFormPatch = {};
    for (const k of ["name", "title", "description", "completionTitle", "completionMessage", "completionButtonText", "completionButtonUrl"] as const) {
        if (args[k] === undefined) continue;
        const v = args[k] === null ? "" : String(args[k]);
        if ((k === "name" || k === "title") && !v.trim()) throw new McpError(`${k}는 비울 수 없습니다.`);
        (patch as Record<string, string | null>)[k] = k === "name" || k === "title" ? v : v || null;
    }
    if (args.defaultValues !== undefined) {
        if (!Array.isArray(args.defaultValues) || !args.defaultValues.every((d) => d && typeof d.field === "string" && typeof d.value === "string")) {
            throw new McpError("defaultValues는 [{field, value}] 문자열 배열이어야 합니다.");
        }
        patch.defaultValues = args.defaultValues as { field: string; value: string }[];
    }
    return patch;
}

function checkFields(fields: unknown) {
    if (!Array.isArray(fields) || !fields.length) throw new McpError("fields에 문항을 하나 이상 넣어 주세요.");
    for (const f of fields as Record<string, unknown>[]) {
        const t = f.fieldType ?? "text";
        if (!FORM_FIELD_TYPES.includes(String(t))) throw new McpError(`문항 「${String(f.label)}」의 fieldType은 ${FORM_FIELD_TYPES.join(", ")} 중 하나여야 합니다.`);
    }
}

export function createSalesFormToolHandlers(): Record<string, ToolHandler> {
    return {
        list_partition_fields: async (args, tokenInfo) => {
            const { partition, defaultFieldTypeId } = await partitionRow(tokenInfo, args.partitionId, "read");
            const fields = await db.select({ key: fieldDefinitions.key, label: fieldDefinitions.label, type: fieldDefinitions.fieldType, required: fieldDefinitions.isRequired, options: fieldDefinitions.options })
                .from(fieldDefinitions).where(partitionFieldsWhere(partition.fieldTypeId, defaultFieldTypeId, partition.workspaceId)).orderBy(asc(fieldDefinitions.sortOrder));
            return ok({ partitionId: partition.id, name: partition.name, category: categoryOf(partition.category), fields: fields.map((f) => ({ ...f, required: !!f.required })) });
        },

        create_sales_lead: async (args, tokenInfo) => {
            const wsIds = Array.isArray(args.workspaceIds) ? [...new Set(args.workspaceIds.map(Number).filter((n) => Number.isInteger(n) && n > 0))] : [];
            if (!wsIds.length) throw new McpError("workspaceIds에 사업부를 하나 이상 주세요.");
            for (const [i, id] of wsIds.entries()) await requireWorkspace(tokenInfo, id, i === 0 ? "create" : "read");
            const companyName = str(args.companyName);
            const name = str(args.name);
            if (!companyName || !name) throw new McpError("companyName과 name이 필요합니다.");
            const actor = await tokenActor(tokenInfo);
            const owner = await memberId(tokenInfo, args.ownerUserId, actor.userId);
            const data: Record<string, unknown> = { companyName, name, owner };
            for (const k of ["contactTitle", "phone", "email", "address", "profileNote"] as const) {
                const v = str(args[k]);
                if (v) data[k] = v;
            }
            const created = await createSalesLead(tokenInfo.orgId, wsIds, data);
            return ok({ recordId: created.id, ...summarizeData(created.data as Record<string, unknown>), link: appLink("/sales") });
        },

        add_sales_meeting: async (args, tokenInfo) => {
            const { record, category } = await requireRecord(tokenInfo, args.recordId, "update");
            if (category !== "sales") throw new McpError("영업 상대 레코드에만 미팅을 남길 수 있습니다. 리드라면 add_memo(kind='meeting')를 쓰세요.");
            const actor = await tokenActor(tokenInfo);
            const metAt = parseKst(String(args.metAt ?? ""));
            if (!metAt) throw new McpError("metAt은 YYYY-MM-DD 또는 YYYY-MM-DDTHH:mm(한국 시간)으로 주세요.");
            const items = [];
            for (const i of Array.isArray(args.actionItems) ? (args.actionItems as Record<string, unknown>[]) : []) {
                items.push({ content: i.content, dueDate: i.dueDate, ownerId: await memberId(tokenInfo, i.ownerUserId, actor.userId) });
            }
            // 함께 참석한 사람도 이 토큰이 고칠 수 있는 영업 상대여야 한다 (그 사람 다음 연락일이 바뀐다)
            const linked = Array.isArray(args.linkedRecordIds) ? args.linkedRecordIds : undefined;
            for (const id of linked ?? []) {
                const r = await requireRecord(tokenInfo, id, "update");
                if (r.category !== "sales") throw new McpError(`레코드 ${String(id)}는 영업 상대가 아니라 미팅에 연결할 수 없습니다.`);
            }
            const parsed = parseMeetingInput({
                metAt: metAt.toISOString(),
                title: args.title, attendees: args.attendees, notes: args.notes, transcript: args.transcript, summary: args.summary,
                actionItems: items,
                linkedRecordIds: linked,
            });
            if (!parsed.ok) throw new McpError(parsed.error);
            const meeting = await createMeeting(tokenInfo.orgId, actor.userId, record.id, parsed.value);
            return ok({ meetingId: meeting.id, actionItems: parsed.value.actionItems?.length ?? 0, link: appLink("/sales") });
        },

        list_sales_meetings: async (args, tokenInfo) => {
            const { record } = await requireRecord(tokenInfo, args.recordId, "read");
            return ok(await listMeetings(record.id));
        },

        list_web_forms: async (args, tokenInfo) => {
            const conds = [eq(webForms.orgId, tokenInfo.orgId)];
            const workspaceId = num(args.workspaceId);
            if (workspaceId) conds.push(eq(webForms.workspaceId, workspaceId));
            const scope = await tokenAccessiblePartitions(tokenInfo);
            if (scope) {
                if (!scope.partitionIds.length) return ok([]);
                conds.push(inArray(webForms.partitionId, scope.partitionIds));
            }
            const rows = await db.select({ form: webForms, fieldCount: count(webFormFields.id) })
                .from(webForms).leftJoin(webFormFields, eq(webFormFields.formId, webForms.id))
                .where(and(...conds)).groupBy(webForms.id).orderBy(webForms.id);
            return ok(rows.map((r) => ({ ...formView(r.form), fieldCount: r.fieldCount })));
        },

        get_web_form: async (args, tokenInfo) => {
            const form = await loadForm(tokenInfo, args.formId);
            if (!(await checkTokenAccess(tokenInfo, form.partitionId, "read"))) throw new McpError("이 폼의 파티션에 권한이 없습니다.");
            const fields = await db.select().from(webFormFields).where(eq(webFormFields.formId, form.id)).orderBy(asc(webFormFields.sortOrder));
            return ok({ ...formView(form), fields });
        },

        create_web_form: async (args, tokenInfo) => {
            const { partition } = await partitionRow(tokenInfo, args.partitionId, "create");
            if (categoryOf(partition.category) !== "lead") throw new McpError("웹 폼은 리드관리 파티션으로만 연결할 수 있습니다. list_partitions에서 category가 lead인 파티션을 고르세요.");
            const name = str(args.name);
            const title = str(args.title);
            if (!name || !title) throw new McpError("name과 title이 필요합니다.");
            checkFields(args.fields);
            const actor = await tokenActor(tokenInfo);
            const form = await createWebForm({ orgId: tokenInfo.orgId, partition, name, title, description: str(args.description) ?? null, createdBy: actor.userId, isActive: 0 });
            try {
                const { updated, updatedFields } = await updateWebForm(form.id, formPatch({ ...args, name: undefined, title: undefined, description: undefined }), args.fields);
                return ok({ ...formView(updated), fields: updatedFields, note: "비공개로 만들었습니다. 화면에서 미리 보고 공개하세요." });
            } catch (e) {
                await db.delete(webForms).where(eq(webForms.id, form.id));
                if (e instanceof InvalidFormFields) throw new McpError(e.message);
                throw e;
            }
        },

        update_web_form: async (args, tokenInfo) => {
            const form = await loadForm(tokenInfo, args.formId);
            if (!(await checkTokenAccess(tokenInfo, form.partitionId, "update"))) throw new McpError("이 폼의 파티션에 수정 권한이 없습니다.");
            // 공개 중인 폼은 방문자에게 바로 보이므로 MCP로 고치지 않는다
            if (form.isActive) throw new McpError("공개 중인 폼은 MCP로 고칠 수 없습니다. 화면에서 비공개로 바꾸거나 직접 고쳐 주세요. 새 폼을 초안으로 만들 수는 있습니다.");
            if (args.fields !== undefined) checkFields(args.fields);
            const patch = formPatch(args);
            if (!Object.keys(patch).length && args.fields === undefined) throw new McpError("바꿀 값을 하나 이상 주세요.");
            try {
                const { updated, updatedFields } = await updateWebForm(form.id, patch, args.fields);
                return ok({ ...formView(updated), fields: updatedFields });
            } catch (e) {
                if (e instanceof InvalidFormFields) throw new McpError(e.message);
                throw e;
            }
        },
    };
}
