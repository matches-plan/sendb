-- 잠재리드 자동화: 사업부별 혜택 목록, 규칙(조건·행동·간격·비교군), 규칙 실행 기록, 기업별 상태(번호·처리 상태·자동 연락 멈춤)
CREATE TABLE IF NOT EXISTS "prospect_settings" (
    "workspace_id" integer PRIMARY KEY REFERENCES "workspaces"("id") ON DELETE CASCADE,
    "org_id" uuid NOT NULL REFERENCES "organizations"("id") ON DELETE CASCADE,
    "settings" jsonb NOT NULL DEFAULT '{}'::jsonb,
    "seeded_at" timestamptz,
    "updated_at" timestamptz NOT NULL DEFAULT now()
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "prospect_rules" (
    "id" serial PRIMARY KEY,
    "org_id" uuid NOT NULL REFERENCES "organizations"("id") ON DELETE CASCADE,
    "workspace_id" integer NOT NULL REFERENCES "workspaces"("id") ON DELETE CASCADE,
    "name" text NOT NULL,
    "hypothesis" text NOT NULL DEFAULT '',
    "builtin" text,
    "enabled" boolean NOT NULL DEFAULT false,
    "sort_order" integer NOT NULL DEFAULT 0,
    "definition" jsonb NOT NULL,
    "min_gap_days" integer NOT NULL,
    "holdout_pct" integer NOT NULL DEFAULT 30,
    "include_existing" boolean NOT NULL DEFAULT false,
    "verdict" text NOT NULL DEFAULT 'testing',
    "started_at" timestamptz,
    "enabled_at" timestamptz,
    "enabled_by" uuid,
    "enabled_by_name" text,
    "decided_at" timestamptz,
    "replaced_by" integer,
    "ai_review" jsonb,
    "note" text NOT NULL DEFAULT '',
    "note_by" text,
    "note_at" timestamptz,
    "created_by" uuid,
    "created_at" timestamptz NOT NULL DEFAULT now(),
    "updated_at" timestamptz NOT NULL DEFAULT now(),
    "deleted_at" timestamptz
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "prospect_rules_workspace_idx" ON "prospect_rules" ("workspace_id", "sort_order");
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "prospect_rule_runs" (
    "id" serial PRIMARY KEY,
    "org_id" uuid NOT NULL REFERENCES "organizations"("id") ON DELETE CASCADE,
    "workspace_id" integer NOT NULL REFERENCES "workspaces"("id") ON DELETE CASCADE,
    "rule_id" integer NOT NULL REFERENCES "prospect_rules"("id") ON DELETE CASCADE,
    "record_id" integer NOT NULL REFERENCES "records"("id") ON DELETE CASCADE,
    "arm" text NOT NULL,
    "status" text NOT NULL DEFAULT 'waiting',
    "matched_at" timestamptz NOT NULL DEFAULT now(),
    "done_at" timestamptz,
    "send_log_id" integer,
    "detail" jsonb NOT NULL DEFAULT '{}'::jsonb,
    CONSTRAINT "prospect_rule_runs_rule_record_uq" UNIQUE ("rule_id", "record_id")
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "prospect_rule_runs_record_idx" ON "prospect_rule_runs" ("workspace_id", "record_id");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "prospect_rule_runs_waiting_idx" ON "prospect_rule_runs" ("workspace_id", "status");
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "prospect_states" (
    "workspace_id" integer NOT NULL REFERENCES "workspaces"("id") ON DELETE CASCADE,
    "record_id" integer NOT NULL REFERENCES "records"("id") ON DELETE CASCADE,
    "org_id" uuid NOT NULL REFERENCES "organizations"("id") ON DELETE CASCADE,
    "phone" text,
    "phone_source" text,
    "phone_status" text,
    "phone_checked_at" timestamptz,
    "paused" boolean NOT NULL DEFAULT false,
    -- 「리드관리로 옮기기」로 만든 리드
    "lead_record_id" integer REFERENCES "records"("id") ON DELETE SET NULL,
    "moved_at" timestamptz,
    "moved_by_name" text,
    "updated_by_name" text,
    "updated_at" timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY ("workspace_id", "record_id")
);
--> statement-breakpoint
-- 전화ToDo — 전화 규칙(또는 다시 전화하기)이 만든 전화 한 건. 사람이 전화하고 결과를 남겨야 완료된다
CREATE TABLE IF NOT EXISTS "prospect_calls" (
    "id" serial PRIMARY KEY,
    "org_id" uuid NOT NULL REFERENCES "organizations"("id") ON DELETE CASCADE,
    "workspace_id" integer NOT NULL REFERENCES "workspaces"("id") ON DELETE CASCADE,
    "record_id" integer NOT NULL REFERENCES "records"("id") ON DELETE CASCADE,
    "rule_id" integer REFERENCES "prospect_rules"("id") ON DELETE SET NULL,
    "run_id" integer REFERENCES "prospect_rule_runs"("id") ON DELETE SET NULL,
    "due_at" timestamptz NOT NULL,
    "script" text NOT NULL DEFAULT '',
    -- todo | done | canceled
    "status" text NOT NULL DEFAULT 'todo',
    -- interested | later | not_interested | no_answer | wrong_number
    "result" text,
    "memo_id" integer,
    "done_at" timestamptz,
    "done_by" uuid,
    "done_by_name" text,
    "created_by_name" text,
    "created_at" timestamptz NOT NULL DEFAULT now()
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "prospect_calls_workspace_idx" ON "prospect_calls" ("workspace_id", "status", "due_at");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "prospect_calls_record_idx" ON "prospect_calls" ("workspace_id", "record_id");
--> statement-breakpoint
-- 리드관리 기본 칸에 「이벤트」 — 잠재리드 자동 메일로 받은 혜택(예: 20% 할인)을 신청한 리드에 적는다.
-- 같은 key(event)나 라벨(이벤트) 칸이 이미 있는 속성 타입은 그대로 둔다. 여러 번 실행해도 결과가 같다.
INSERT INTO "field_definitions" ("field_type_id", "key", "label", "field_type", "sort_order")
SELECT ft.id, 'event', '이벤트', 'text', COALESCE((SELECT MAX(f.sort_order) FROM field_definitions f WHERE f.field_type_id = ft.id), 0) + 1
FROM field_types ft
WHERE (ft.category = 'lead' OR EXISTS (SELECT 1 FROM partitions p WHERE p.field_type_id = ft.id AND p.category = 'lead'))
  AND NOT EXISTS (SELECT 1 FROM field_definitions f WHERE f.field_type_id = ft.id AND (f.key = 'event' OR btrim(f.label) = '이벤트'));
