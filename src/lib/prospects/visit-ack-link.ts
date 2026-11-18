/**
 * 기존 방문 감사 메일 ↔ 잠재리드 「첫 방문 감사」 규칙.
 * 방문 감사 메일을 이미 보내는 사업부는 그 규칙이 이 기능을 가리킨다(builtin = visit_ack).
 * 규칙을 끄면 새 감사 메일을 예약하지 않고, 켜져 있으면 비교군 비율만큼은 보내지 않고 기록만 남긴다.
 */
import type { queryClient } from "../db";

type Conn = Awaited<ReturnType<typeof queryClient.reserve>>;
export const VISIT_ACK_BUILTIN = "visit_ack";

export async function visitAckRule(conn: Conn, workspaceId: number) {
    const [rule] = await conn<{ id: number; org_id: string; enabled: boolean; holdout_pct: number }[]>`
        SELECT id, org_id, enabled, holdout_pct FROM prospect_rules
        WHERE workspace_id = ${workspaceId} AND builtin = ${VISIT_ACK_BUILTIN} AND deleted_at IS NULL ORDER BY id LIMIT 1`;
    return rule ?? null;
}

/** 감사 메일을 예약할 기업을 받음·비교군으로 나눠 기록한다. 비교군이면 true (감사 메일을 보내지 않는다) */
export async function assignVisitAck(conn: Conn, rule: { id: number; org_id: string; holdout_pct: number }, workspaceId: number, recordId: number, now: Date, random = Math.random) {
    const hold = random() * 100 < rule.holdout_pct;
    const [row] = await conn<{ arm: string }[]>`
        INSERT INTO prospect_rule_runs (org_id, workspace_id, rule_id, record_id, arm, status, matched_at, done_at, detail)
        VALUES (${rule.org_id}, ${workspaceId}, ${rule.id}, ${recordId}, ${hold ? "hold" : "treat"}, ${hold ? "held" : "done"},
            ${now.toISOString()}, ${now.toISOString()}, ${JSON.stringify({ notes: [hold ? "비교군이라 감사 메일 안 보냄" : "방문 감사 메일 예약"] })}::jsonb)
        ON CONFLICT (rule_id, record_id) DO UPDATE SET rule_id = EXCLUDED.rule_id
        RETURNING arm`;
    return row?.arm === "hold";
}
