/**
 * 규칙별 효과 — 규칙에 걸린 기업 중 받은 곳(treat)과 일부러 안 보낸 곳(hold, 비교군)을 같은 지표로 비교한다.
 * 신청률은 걸린 뒤 30일이 지난 기업만 센다. 95% 구간(콜드메일 AB 테스트와 같은 계산)으로 판정한다.
 */
import { queryClient } from "../db";
import { differenceInterval } from "../email-experiments/rules";
import { loadProspects } from "./profiles";
import { CONNECTED_RESULTS, type ProspectDefinition, type ProspectProfile } from "./rules";

type Conn = typeof queryClient | Awaited<ReturnType<typeof queryClient.reserve>>;
const DAY_MS = 86_400_000;
export const OUTCOME_DAYS = 30;
export const REVISIT_DAYS = 7;
export const DECIDE_MIN_PER_ARM = 10;
export const INSUFFICIENT_AFTER_DAYS = 60;

import type { Verdict } from "./rules";
export { VERDICT_LABELS, type Verdict } from "./rules";

export interface ArmResult {
    /** 걸린 기업 수 (기다리는 중 제외) */
    total: number;
    /** 30일이 지난 기업 수 — 신청률 분모 */
    matured: number;
    applied: number;
    revisited: number;
    replied: number;
    unsubscribed: number;
    emails: number;
}
export interface RuleResult {
    ruleId: number;
    treat: ArmResult;
    hold: ArmResult;
    waiting: number;
    /** 받은 곳 신청률 − 안 받은 곳 신청률의 95% 구간 */
    effect: { difference: number; low: number; high: number } | null;
    verdict: Verdict;
}

interface RunRow { id: number; rule_id: number; record_id: number; arm: string; status: string; matched_at: Date; }

/** 전화하는 규칙 — 받은 곳은 실제로 통화가 된 기업만 센다 (전화ToDo에서 사람이 결과를 남긴 것) */
export const isCallRule = (d: ProspectDefinition) => d.actions.some((a) => a.type === "call");

export async function computeResults(conn: Conn, opts: {
    orgId: string; workspaceId: number; rules: { id: number; startedAt: Date | null; verdict: string; callOnly?: boolean }[]; now?: Date;
}): Promise<RuleResult[]> {
    const now = opts.now ?? new Date();
    const ids = opts.rules.map((r) => r.id);
    if (!ids.length) return [];
    const runs = await conn<RunRow[]>`SELECT id, rule_id, record_id, arm, status, matched_at FROM prospect_rule_runs
        WHERE workspace_id = ${opts.workspaceId} AND org_id = ${opts.orgId} AND rule_id = ANY(${ids})`;
    const called = new Set((await conn<{ run_id: number }[]>`SELECT DISTINCT run_id FROM prospect_calls
        WHERE workspace_id = ${opts.workspaceId} AND status = 'done' AND result = ANY(${CONNECTED_RESULTS as string[]}) AND run_id IS NOT NULL`).map((r) => r.run_id));
    const recordIds = [...new Set(runs.map((r) => r.record_id))];
    const earliest = runs.reduce((min, r) => Math.min(min, new Date(r.matched_at).getTime()), now.getTime());
    const profiles = recordIds.length
        ? await loadProspects(conn, { orgId: opts.orgId, workspaceId: opts.workspaceId, since: new Date(earliest - 400 * DAY_MS), now, recordIds })
        : [];
    const byRecord = new Map(profiles.map((p) => [p.recordId, p]));
    const emails = [...new Set(profiles.map((p) => p.email.toLowerCase()).filter(Boolean))];
    const [replies, unsubs, sends] = await Promise.all([
        emails.length ? conn<{ email: string; at: Date }[]>`SELECT LOWER(contact_email) AS email, received_at AS at FROM email_replies
            WHERE org_id = ${opts.orgId} AND workspace_id = ${opts.workspaceId} AND kind = 'human' AND LOWER(contact_email) = ANY(${emails})` : [],
        emails.length ? conn<{ email: string; at: Date }[]>`SELECT LOWER(email) AS email, unsubscribed_at AS at FROM email_unsubscribes
            WHERE org_id = ${opts.orgId} AND (workspace_id = ${opts.workspaceId} OR workspace_id IS NULL) AND LOWER(email) = ANY(${emails})` : [],
        recordIds.length ? conn<{ record_id: number; n: number }[]>`SELECT record_id, COUNT(*)::int AS n FROM email_send_logs
            WHERE org_id = ${opts.orgId} AND trigger_type = 'prospect' AND status IN ('sent', 'uncertain') AND record_id = ANY(${recordIds}) GROUP BY record_id` : [],
    ]);
    const after = (list: { email: string; at: Date }[], email: string, from: number, days: number) =>
        list.some((x) => x.email === email && new Date(x.at).getTime() >= from && new Date(x.at).getTime() <= from + days * DAY_MS);
    const sendCount = new Map(sends.map((s) => [s.record_id, Number(s.n)]));

    return opts.rules.map((rule) => {
        const mine = runs.filter((r) => r.rule_id === rule.id);
        const arm = (name: "treat" | "hold"): ArmResult => {
            const rows = mine.filter((r) => r.arm === name && r.status !== "waiting" && (name === "hold" || !rule.callOnly || called.has(r.id)));
            const out: ArmResult = { total: rows.length, matured: 0, applied: 0, revisited: 0, replied: 0, unsubscribed: 0, emails: 0 };
            for (const r of rows) {
                const p = byRecord.get(r.record_id);
                const from = new Date(r.matched_at).getTime();
                const email = p?.email.toLowerCase() ?? "";
                if (now.getTime() - from >= OUTCOME_DAYS * DAY_MS) {
                    out.matured++;
                    if (p && appliedWithin(p, from, OUTCOME_DAYS)) out.applied++;
                }
                if (p && p.visitTimes.some((t) => Date.parse(t) > from + 60_000 && Date.parse(t) <= from + REVISIT_DAYS * DAY_MS)) out.revisited++;
                if (email && after(replies, email, from, OUTCOME_DAYS)) out.replied++;
                if (email && after(unsubs, email, from, OUTCOME_DAYS)) out.unsubscribed++;
                out.emails += sendCount.get(r.record_id) ?? 0;
            }
            return out;
        };
        const treat = arm("treat"), hold = arm("hold");
        const effect = treat.matured && hold.matured ? differenceInterval(hold.applied, hold.matured, treat.applied, treat.matured) : null;
        return { ruleId: rule.id, treat, hold, waiting: mine.filter((r) => r.status === "waiting").length, effect, verdict: judge(rule, treat, hold, effect, now) };
    });
}

function appliedWithin(p: ProspectProfile, from: number, days: number) {
    if (!p.appliedAt) return false;
    const at = Date.parse(p.appliedAt);
    return at >= from && at <= from + days * DAY_MS;
}

function judge(rule: { startedAt: Date | null; verdict: string }, treat: ArmResult, hold: ArmResult, effect: RuleResult["effect"], now: Date): Verdict {
    if (effect && treat.matured >= DECIDE_MIN_PER_ARM && hold.matured >= DECIDE_MIN_PER_ARM) {
        if (effect.low > 0) return "effective";
        if (effect.high < 0) return "ineffective";
    }
    if (rule.verdict === "effective" || rule.verdict === "ineffective") return rule.verdict;
    if (rule.startedAt && now.getTime() - new Date(rule.startedAt).getTime() >= INSUFFICIENT_AFTER_DAYS * DAY_MS) return "insufficient";
    return "testing";
}
