import { pgTable, serial, uuid, integer, text, jsonb, timestamp, boolean, unique, index, primaryKey } from "drizzle-orm/pg-core";
import { organizations, workspaces, records } from "./schema";
import type { ProspectDefinition, ProspectSettings } from "../prospects/rules";

const at = (name: string) => timestamp(name, { withTimezone: true });
const org = () => uuid("org_id").references(() => organizations.id, { onDelete: "cascade" }).notNull();
const workspace = () => integer("workspace_id").references(() => workspaces.id, { onDelete: "cascade" }).notNull();

/** 잠재리드 사업부 설정 — 혜택 목록 */
export const prospectSettings = pgTable("prospect_settings", {
    workspaceId: integer("workspace_id").primaryKey().references(() => workspaces.id, { onDelete: "cascade" }),
    orgId: org(),
    settings: jsonb("settings").$type<Partial<ProspectSettings>>().default({}).notNull(),
    /** 기본 규칙을 넣은 때 — 한 번만 넣는다 */
    seededAt: at("seeded_at"),
    updatedAt: at("updated_at").defaultNow().notNull(),
});

/** 잠재리드 자동 규칙 — 조건·행동·간격·비교군 비율. 결과가 있는 규칙을 고치면 새 규칙으로 저장하고 replaced_by로 잇는다 */
export const prospectRules = pgTable("prospect_rules", {
    id: serial("id").primaryKey(),
    orgId: org(),
    workspaceId: workspace(),
    name: text("name").notNull(),
    hypothesis: text("hypothesis").default("").notNull(),
    /** visit_ack: 기존 방문 감사 메일이 보내는 규칙 (자동화는 켜기·비교군·결과만) */
    builtin: text("builtin"),
    enabled: boolean("enabled").default(false).notNull(),
    sortOrder: integer("sort_order").default(0).notNull(),
    definition: jsonb("definition").$type<ProspectDefinition>().notNull(),
    minGapDays: integer("min_gap_days").notNull(),
    holdoutPct: integer("holdout_pct").default(30).notNull(),
    /** 켤 때 이미 조건에 맞던 기업도 받는지 (false면 켠 뒤 다시 방문한 기업부터) */
    includeExisting: boolean("include_existing").default(false).notNull(),
    /** testing | effective | ineffective | insufficient */
    verdict: text("verdict").default("testing").notNull(),
    startedAt: at("started_at"),
    /** 마지막으로 켠 때 — 이미 맞던 기업을 뺄 때 기준 */
    enabledAt: at("enabled_at"),
    /** 켠 사람 — 켜진 규칙은 이 사람만 끄고 고칠 수 있다 */
    enabledBy: uuid("enabled_by"),
    enabledByName: text("enabled_by_name"),
    decidedAt: at("decided_at"),
    replacedBy: integer("replaced_by"),
    /** AI가 결과를 보고 쓴 가설 판단 { verdict, text, at } */
    aiReview: jsonb("ai_review").$type<{ verdict: string; text: string; at: string } | null>(),
    /** 사람이 남긴 분석 글 */
    note: text("note").default("").notNull(),
    noteBy: text("note_by"),
    noteAt: at("note_at"),
    createdBy: uuid("created_by"),
    createdAt: at("created_at").defaultNow().notNull(),
    updatedAt: at("updated_at").defaultNow().notNull(),
    deletedAt: at("deleted_at"),
}, (t) => [index("prospect_rules_workspace_idx").on(t.workspaceId, t.sortOrder)]);

/** 규칙이 기업에 걸린 기록 — arm: treat(받음) | hold(비교군), status: waiting | done | skipped | held */
export const prospectRuleRuns = pgTable("prospect_rule_runs", {
    id: serial("id").primaryKey(),
    orgId: org(),
    workspaceId: workspace(),
    ruleId: integer("rule_id").references(() => prospectRules.id, { onDelete: "cascade" }).notNull(),
    recordId: integer("record_id").references(() => records.id, { onDelete: "cascade" }).notNull(),
    arm: text("arm").notNull(),
    status: text("status").default("waiting").notNull(),
    matchedAt: at("matched_at").defaultNow().notNull(),
    doneAt: at("done_at"),
    sendLogId: integer("send_log_id"),
    detail: jsonb("detail").$type<Record<string, unknown>>().default({}).notNull(),
}, (t) => [
    unique("prospect_rule_runs_rule_record_uq").on(t.ruleId, t.recordId),
    index("prospect_rule_runs_record_idx").on(t.workspaceId, t.recordId),
    index("prospect_rule_runs_waiting_idx").on(t.workspaceId, t.status),
]);

/** 기업별 상태 — AI가 찾은 번호, 자동 연락 멈춤, 리드관리로 옮긴 리드 */
export const prospectStates = pgTable("prospect_states", {
    workspaceId: workspace(),
    recordId: integer("record_id").references(() => records.id, { onDelete: "cascade" }).notNull(),
    orgId: org(),
    phone: text("phone"),
    phoneSource: text("phone_source"),
    /** found | not_found | manual */
    phoneStatus: text("phone_status"),
    phoneCheckedAt: at("phone_checked_at"),
    paused: boolean("paused").default(false).notNull(),
    leadRecordId: integer("lead_record_id").references(() => records.id, { onDelete: "set null" }),
    movedAt: at("moved_at"),
    movedByName: text("moved_by_name"),
    updatedByName: text("updated_by_name"),
    updatedAt: at("updated_at").defaultNow().notNull(),
}, (t) => [primaryKey({ columns: [t.workspaceId, t.recordId] })]);

/** 전화ToDo — 전화 한 건. status: todo | done | canceled, result: CALL_RESULTS */
export const prospectCalls = pgTable("prospect_calls", {
    id: serial("id").primaryKey(),
    orgId: org(),
    workspaceId: workspace(),
    recordId: integer("record_id").references(() => records.id, { onDelete: "cascade" }).notNull(),
    ruleId: integer("rule_id").references(() => prospectRules.id, { onDelete: "set null" }),
    runId: integer("run_id").references(() => prospectRuleRuns.id, { onDelete: "set null" }),
    dueAt: at("due_at").notNull(),
    script: text("script").default("").notNull(),
    status: text("status").default("todo").notNull(),
    result: text("result"),
    /** 완료할 때 남긴 통화 댓글 (memos) */
    memoId: integer("memo_id"),
    doneAt: at("done_at"),
    doneBy: uuid("done_by"),
    doneByName: text("done_by_name"),
    createdByName: text("created_by_name"),
    createdAt: at("created_at").defaultNow().notNull(),
}, (t) => [
    index("prospect_calls_workspace_idx").on(t.workspaceId, t.status, t.dueAt),
    index("prospect_calls_record_idx").on(t.workspaceId, t.recordId),
]);
