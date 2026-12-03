import { createHash } from "node:crypto";
import { and, eq, sql } from "drizzle-orm";
import { ZodError } from "zod";
import { db, crmContacts, crmCustomerEvents } from "@/lib/db";
import { recordCustomerEvent, upsertCompany, upsertContact } from "@/lib/customer-platform/repository";
import { ok, type ToolHandler } from "./types";
import { McpError, num, parseKst, requireWorkspace, str } from "./scope";

/**
 * CRM(이미 이용 중인 고객) MCP 도구 — 고객·이용·구매 기록을 기존 고객 플랫폼 표(crm_contacts·crm_companies·crm_customer_events)에 쌓는다.
 * 새 테이블 없이 「표준 이벤트 이름 + properties 규칙」으로 제품마다 다른 기록을 한 모양으로 맞춘다 (get_guide('customers')).
 * 같은 sourceEventId는 한 번만 저장된다 — 같은 파일을 두 번 올려도 겹치지 않는다.
 */

export const CUSTOMER_EVENT_TYPES = {
    signup: "가입",
    trial_started: "체험 시작",
    login: "접속",
    feature_used: "기능 사용",
    purchase: "구매·결제",
    renewal: "갱신 결제",
    refund: "환불",
    plan_changed: "요금제 변경",
    subscription_canceled: "구독 해지",
    churned: "이탈 확정",
    support_contact: "문의",
    seat_added: "사용자 추가",
} as const;
type CustomerEventType = keyof typeof CUSTOMER_EVENT_TYPES;
const TYPE_LIST = Object.entries(CUSTOMER_EVENT_TYPES).map(([k, v]) => `${k}=${v}`).join(", ");
const MAX_EVENTS = 200;

export const CUSTOMER_TOOL_DEFINITIONS = [
    {
        name: "upsert_customer",
        description: "이용 중인 고객(사람)과 고객사를 등록하거나 갱신한다. externalId는 우리 서비스의 회원 ID처럼 바뀌지 않는 값 — 같은 externalId면 갱신된다. attributes에는 요금제·가입일 같은 현재 상태를 넣는다.",
        inputSchema: {
            type: "object" as const,
            properties: {
                workspaceId: { type: "number", description: "사업부(서비스)" },
                externalId: { type: "string", description: "서비스의 회원 ID" },
                name: { type: "string", description: "이름" },
                email: { type: "string", description: "이메일" },
                phone: { type: "string", description: "전화번호" },
                company: { type: "object", description: "{externalId, name, domain?} 고객사 (회원이 속한 회사)" },
                lifecycleStage: { type: "string", enum: ["lead", "prospect", "customer", "inactive"], description: "기본 customer" },
                attributes: { type: "object", description: "현재 상태 (예: {plan:'basic', signedUpAt:'2026-10-01', seats: 3})" },
            },
            required: ["workspaceId", "externalId", "name"],
        },
    },
    {
        name: "log_customer_events",
        description: `고객의 이용·구매 기록을 한 번에 최대 ${MAX_EVENTS}건 쌓는다. type은 표준 이름만: ${TYPE_LIST}. 제품이 원래 부르던 이름은 rawType에 둔다. sourceEventId(원본 기록 ID)가 같으면 다시 저장하지 않는다. 고객이 없으면 먼저 upsert_customer.`,
        inputSchema: {
            type: "object" as const,
            properties: {
                workspaceId: { type: "number", description: "사업부(서비스)" },
                source: { type: "string", description: "기록을 가져온 제품·시스템 이름 (예: dihaa-admin, toss)" },
                events: {
                    type: "array",
                    items: { type: "object" },
                    description: "[{customerExternalId, type, sourceEventId, occurredAt, rawType?, amount?, currency?, plan?, feature?, properties?}]",
                },
            },
            required: ["workspaceId", "source", "events"],
        },
    },
    {
        name: "find_customers",
        description: "조건에 맞는 고객 찾기 — CRM 너처링 대상 고르기용. hasEvent(이 기록이 있는) / lacksEventSince(이 기록이 최근 N일 없는) / boughtThenCanceledWithinDays(첫 결제 후 N일 안에 해지) 를 조합한다.",
        inputSchema: {
            type: "object" as const,
            properties: {
                workspaceId: { type: "number", description: "사업부(서비스)" },
                hasEvent: { type: "string", description: "이 type의 기록이 있는 고객" },
                lacksEventSince: { type: "object", description: "{type, days} 이 type의 기록이 최근 days일 동안 없는 고객 (예: login 14일 없음)" },
                boughtThenCanceledWithinDays: { type: "number", description: "첫 purchase 후 이 일수 안에 subscription_canceled 한 고객" },
                limit: { type: "number", description: "최대 200 (기본 50)" },
            },
            required: ["workspaceId"],
        },
    },
];

/** 원본 기록 ID로 정해지는 이벤트 ID — 같은 원본은 늘 같은 ID라 두 번 저장되지 않는다 */
function stableEventId(workspaceId: number, source: string, sourceEventId: string) {
    const h = createHash("sha256").update(`${workspaceId}:${source}:${sourceEventId}`).digest("hex");
    return `${h.slice(0, 8)}-${h.slice(8, 12)}-5${h.slice(13, 16)}-${((parseInt(h.slice(16, 18), 16) & 0x3f) | 0x80).toString(16)}${h.slice(18, 20)}-${h.slice(20, 32)}`;
}

function teach(e: unknown): never {
    if (e instanceof ZodError) throw new McpError(`입력 형식이 맞지 않습니다: ${e.issues.map((i) => `${i.path.join(".")} ${i.message}`).join(" / ")}`);
    if (e instanceof Error && e.name === "InboxError") throw new McpError(e.message);
    throw e;
}

const eventTypeOk = (t: unknown): t is CustomerEventType => typeof t === "string" && t in CUSTOMER_EVENT_TYPES;

export function createCustomerToolHandlers(): Record<string, ToolHandler> {
    return {
        upsert_customer: async (args, tokenInfo) => {
            const ws = await requireWorkspace(tokenInfo, args.workspaceId, "update");
            try {
                const company = args.company as { externalId?: string; name?: string; domain?: string } | undefined;
                let companyIds: string[] | undefined;
                if (company?.externalId && company.name) {
                    const c = await upsertCompany(tokenInfo.orgId, { workspaceId: ws.id, externalId: company.externalId, name: company.name, ...(company.domain ? { domain: company.domain } : {}) }, true);
                    companyIds = [c.id];
                }
                const contact = await upsertContact(tokenInfo.orgId, {
                    workspaceId: ws.id,
                    externalId: str(args.externalId),
                    name: str(args.name),
                    ...(str(args.email) ? { email: str(args.email) } : {}),
                    ...(str(args.phone) ? { phone: str(args.phone) } : {}),
                    lifecycleStage: str(args.lifecycleStage) ?? "customer",
                    ...(args.attributes && typeof args.attributes === "object" ? { attributes: args.attributes } : {}),
                    ...(companyIds ? { companyIds } : {}),
                }, true);
                return ok({ customerId: contact.id, externalId: contact.externalId, name: contact.name, companyIds: contact.companyIds });
            } catch (e) {
                teach(e);
            }
        },

        log_customer_events: async (args, tokenInfo) => {
            const ws = await requireWorkspace(tokenInfo, args.workspaceId, "create");
            const source = str(args.source);
            if (!source) throw new McpError("source(기록을 가져온 제품·시스템 이름)가 필요합니다.");
            const events = Array.isArray(args.events) ? (args.events as Record<string, unknown>[]) : [];
            if (!events.length || events.length > MAX_EVENTS) throw new McpError(`events는 1~${MAX_EVENTS}건이어야 합니다.`);
            const contactIds = new Map<string, string | null>();
            let saved = 0, duplicate = 0;
            const skipped: { index: number; reason: string }[] = [];
            for (const [index, ev] of events.entries()) {
                const ext = str(ev.customerExternalId);
                const sourceEventId = str(ev.sourceEventId) ?? (typeof ev.sourceEventId === "number" ? String(ev.sourceEventId) : undefined);
                const at = typeof ev.occurredAt === "string" ? parseKst(ev.occurredAt) : null;
                if (!ext) { skipped.push({ index, reason: "customerExternalId 없음" }); continue; }
                if (!eventTypeOk(ev.type)) { skipped.push({ index, reason: `type은 ${Object.keys(CUSTOMER_EVENT_TYPES).join(", ")} 중 하나` }); continue; }
                if (!sourceEventId) { skipped.push({ index, reason: "sourceEventId 없음 (중복 방지용 원본 ID)" }); continue; }
                if (!at) { skipped.push({ index, reason: "occurredAt 형식 오류" }); continue; }
                if (!contactIds.has(ext)) {
                    const [c] = await db.select({ id: crmContacts.id }).from(crmContacts)
                        .where(and(eq(crmContacts.workspaceId, ws.id), eq(crmContacts.orgId, tokenInfo.orgId), eq(crmContacts.externalId, ext))).limit(1);
                    contactIds.set(ext, c?.id ?? null);
                }
                const contactId = contactIds.get(ext);
                if (!contactId) { skipped.push({ index, reason: `고객 ${ext} 없음 — upsert_customer 먼저` }); continue; }
                const properties: Record<string, unknown> = { ...(ev.properties && typeof ev.properties === "object" ? ev.properties as object : {}), source, sourceEventId };
                for (const k of ["rawType", "plan", "feature", "currency"] as const) if (str(ev[k])) properties[k] = str(ev[k]);
                if (num(ev.amount) !== undefined) properties.amount = num(ev.amount);
                const eventId = stableEventId(ws.id, source, sourceEventId);
                try {
                    const [existing] = await db.select({ id: crmCustomerEvents.id }).from(crmCustomerEvents)
                        .where(and(eq(crmCustomerEvents.workspaceId, ws.id), eq(crmCustomerEvents.eventId, eventId))).limit(1);
                    if (existing) { duplicate++; continue; }
                    await recordCustomerEvent(tokenInfo.orgId, ws.id, contactId,
                        { eventId, name: ev.type, properties, occurredAt: at.toISOString() }, "server");
                    saved++;
                } catch (e) {
                    skipped.push({ index, reason: e instanceof Error ? e.message.slice(0, 120) : "저장 실패" });
                }
            }
            return ok({ saved, duplicate, skipped });
        },

        find_customers: async (args, tokenInfo) => {
            const ws = await requireWorkspace(tokenInfo, args.workspaceId, "read");
            const limit = Math.min(Math.max(num(args.limit) ?? 50, 1), 200);
            const conds = [sql`c.org_id = ${tokenInfo.orgId}`, sql`c.workspace_id = ${ws.id}`];
            const has = str(args.hasEvent);
            if (has) {
                if (!eventTypeOk(has)) throw new McpError(`hasEvent는 ${Object.keys(CUSTOMER_EVENT_TYPES).join(", ")} 중 하나입니다.`);
                conds.push(sql`EXISTS (SELECT 1 FROM crm_customer_events e WHERE e.contact_id = c.id AND e.name = ${has})`);
            }
            const lacks = args.lacksEventSince as { type?: string; days?: number } | undefined;
            if (lacks) {
                if (!eventTypeOk(lacks.type) || !num(lacks.days)) throw new McpError("lacksEventSince는 {type, days} 형식입니다.");
                conds.push(sql`NOT EXISTS (SELECT 1 FROM crm_customer_events e WHERE e.contact_id = c.id AND e.name = ${lacks.type} AND e.occurred_at > now() - make_interval(days => ${num(lacks.days)}))`);
            }
            const within = num(args.boughtThenCanceledWithinDays);
            if (within) {
                conds.push(sql`EXISTS (SELECT 1 FROM crm_customer_events x WHERE x.contact_id = c.id AND x.name = 'subscription_canceled'
                    AND x.occurred_at <= (SELECT min(p.occurred_at) FROM crm_customer_events p WHERE p.contact_id = c.id AND p.name = 'purchase') + make_interval(days => ${within}))`);
            }
            const rows = await db.execute<{ id: string; external_id: string; name: string; email: string | null; lifecycle_stage: string; attributes: unknown; last_event_at: string | null; purchases: number; revenue: number | null }>(sql`
                SELECT c.id, c.external_id, c.name, c.email, c.lifecycle_stage, c.attributes,
                    (SELECT max(e.occurred_at) FROM crm_customer_events e WHERE e.contact_id = c.id) AS last_event_at,
                    (SELECT count(*)::int FROM crm_customer_events e WHERE e.contact_id = c.id AND e.name IN ('purchase', 'renewal')) AS purchases,
                    (SELECT sum(CASE WHEN e.properties->>'amount' ~ '^-?[0-9]+(\\.[0-9]+)?$' THEN (e.properties->>'amount')::numeric END)::float
                       FROM crm_customer_events e WHERE e.contact_id = c.id AND e.name IN ('purchase', 'renewal')) AS revenue
                FROM crm_contacts c
                WHERE ${sql.join(conds, sql` AND `)} AND c.archived_at IS NULL AND NOT c.is_internal
                ORDER BY last_event_at DESC NULLS LAST
                LIMIT ${limit}`);
            return ok({ count: rows.length, customers: rows });
        },
    };
}
