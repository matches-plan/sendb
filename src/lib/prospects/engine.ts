/**
 * 잠재리드 자동화 한 회차.
 * 1) 켜진 규칙마다 조건에 맞는 새 기업을 찾아 받음(treat)·비교군(hold)으로 나눠 기록한다 (규칙 하나는 한 기업에 한 번).
 * 2) 받음 기록을 규칙 순서대로 실행한다. 마지막 자동 메일 후 규칙의 간격(N일)이 안 지났으면 기다린다.
 *    메일은 평일 9~18시에만, 신청·자동 연락 멈춤·수신거부·회신이면 하지 않는다.
 * 3) 규칙별 효과를 계산해 판정을 갱신한다.
 */
import { queryClient } from "../db";
import { EMAIL_TRIM_CHARS } from "../deep-visitor-alert-rules";
import { journeyAlertConfig } from "../customer-journey-alert-config";
import { postGoogleChatText } from "../google-chat";
import { loadProspects } from "./profiles";
import { businessDueAt, definitionMatches, matchedSince, fillVariables, isBusinessTime, resolveSettings, textToHtml, type ProspectAction, type ProspectDefinition, type ProspectProfile, type ProspectSettings } from "./rules";
import { sendProspectEmail, PROSPECT_TRIGGER } from "./send";
import { findCompanyPhone } from "./phone";
import { saveState } from "./store";
import { computeResults } from "./results";
import { REVIEWABLE, refreshReview } from "./review";
import { writeProspectEmail } from "./ai-design";

type Conn = Awaited<ReturnType<typeof queryClient.reserve>>;
const DAY_MS = 86_400_000;
/** 방문 기록을 읽는 기간 — 오래 안 오다 다시 온 기업·종료 단계까지 보려고 길게 */
export const PROSPECT_WINDOW_DAYS = 200;
/** 간격·시간을 기다리다 이만큼 지나면 건너뛴다 */
const MAX_WAIT_DAYS = 14;
const LOCK_KEY = 74_210_118;

interface RuleRow {
    id: number; org_id: string; workspace_id: number; name: string; enabled: boolean; sort_order: number;
    definition: ProspectDefinition | string; min_gap_days: number; holdout_pct: number; include_existing: boolean; builtin: string | null; verdict: string; started_at: Date | null; enabled_at: Date | null;
}
interface RunRow { id: number; rule_id: number; record_id: number; matched_at: Date; detail: Record<string, unknown> | string; }
const json = <T,>(v: T | string): T => (typeof v === "string" ? (JSON.parse(v) as T) : v);

export interface RunStats { workspaces: number; matched: number; held: number; executed: number; emails: number; skipped: number; }
export interface EngineOptions { now?: Date; dryRun?: boolean; random?: () => number; workspaceIds?: number[]; }

export async function runProspectAutomation(opts: EngineOptions = {}): Promise<RunStats> {
    const conn = await queryClient.reserve();
    const stats: RunStats = { workspaces: 0, matched: 0, held: 0, executed: 0, emails: 0, skipped: 0 };
    try {
        const [{ locked }] = await conn<{ locked: boolean }[]>`SELECT pg_try_advisory_lock(${LOCK_KEY}) AS locked`;
        if (!locked) return stats;
        try {
            const targets = await conn<{ org_id: string; workspace_id: number }[]>`
                SELECT DISTINCT org_id, workspace_id FROM prospect_rules WHERE enabled AND deleted_at IS NULL
                  AND (${!opts.workspaceIds} OR workspace_id = ANY(${opts.workspaceIds ?? []}))`;
            for (const t of targets) {
                stats.workspaces++;
                await runWorkspace(conn, t.org_id, t.workspace_id, opts, stats);
            }
        } finally {
            await conn`SELECT pg_advisory_unlock(${LOCK_KEY})`;
        }
        return stats;
    } finally {
        conn.release();
    }
}

async function runWorkspace(conn: Conn, orgId: string, workspaceId: number, opts: EngineOptions, stats: RunStats) {
    const now = opts.now ?? new Date();
    const random = opts.random ?? Math.random;
    const [saved] = await conn<{ settings: unknown }[]>`SELECT settings FROM prospect_settings WHERE workspace_id = ${workspaceId}`;
    const settings = resolveSettings(saved ? json(saved.settings as string) : null);
    const rules = (await conn<RuleRow[]>`SELECT * FROM prospect_rules WHERE workspace_id = ${workspaceId} AND org_id = ${orgId} AND deleted_at IS NULL
        ORDER BY sort_order, id`).map((r) => ({ ...r, definition: json(r.definition) }));
    // 기존 방문 감사 메일이 보내는 규칙(builtin)은 그 기능이 기업을 나누고 보낸다
    const enabled = rules.filter((r) => r.enabled && !r.builtin);
    const profiles = await loadProspects(conn, { orgId, workspaceId, since: new Date(now.getTime() - PROSPECT_WINDOW_DAYS * DAY_MS), now });
    const byRecord = new Map(profiles.map((p) => [p.recordId, p]));
    const paused = new Set((await conn<{ record_id: number }[]>`SELECT record_id FROM prospect_states WHERE workspace_id = ${workspaceId} AND paused`).map((r) => r.record_id));
    const existing = new Set((await conn<{ rule_id: number; record_id: number }[]>`SELECT rule_id, record_id FROM prospect_rule_runs WHERE workspace_id = ${workspaceId}`)
        .map((r) => `${r.rule_id}:${r.record_id}`));

    // 1) 새로 조건에 맞는 기업을 나눠 기록
    for (const rule of enabled) {
        for (const p of profiles) {
            if (p.appliedAt || paused.has(p.recordId) || existing.has(`${rule.id}:${p.recordId}`)) continue;
            if (!definitionMatches(rule.definition, p, now)) continue;
            // 켜기 전부터 조건에 맞던 기업은 (이미 있던 기업도 받기로 하지 않았으면) 빼고, 켠 뒤 새로 맞게 된 기업만 받는다
            if (!rule.include_existing && rule.enabled_at && matchedSince(rule.definition, p, now) < new Date(rule.enabled_at).getTime()) continue;
            const hold = random() * 100 < rule.holdout_pct;
            const detail = { visits: p.visits };
            const [inserted] = await conn<{ id: number }[]>`INSERT INTO prospect_rule_runs (org_id, workspace_id, rule_id, record_id, arm, status, matched_at, done_at, detail)
                VALUES (${orgId}, ${workspaceId}, ${rule.id}, ${p.recordId}, ${hold ? "hold" : "treat"}, ${hold ? "held" : "waiting"},
                    ${now.toISOString()}, ${hold ? now.toISOString() : null}, ${JSON.stringify(detail)}::jsonb)
                ON CONFLICT (rule_id, record_id) DO NOTHING RETURNING id`;
            if (!inserted) continue;
            existing.add(`${rule.id}:${p.recordId}`);
            stats.matched++;
            if (hold) stats.held++;
        }
    }

    // 2) 받음 기록 실행 (규칙 순서 → 먼저 걸린 순)
    const order = new Map(rules.map((r, i) => [r.id, i]));
    const waiting = (await conn<RunRow[]>`SELECT id, rule_id, record_id, matched_at, detail FROM prospect_rule_runs
        WHERE workspace_id = ${workspaceId} AND org_id = ${orgId} AND status = 'waiting' ORDER BY matched_at, id`)
        .sort((a, b) => (order.get(a.rule_id) ?? 0) - (order.get(b.rule_id) ?? 0));
    for (const run of waiting) {
        const rule = rules.find((r) => r.id === run.rule_id);
        const p = byRecord.get(run.record_id);
        const skip = async (reason: string) => {
            stats.skipped++;
            await conn`UPDATE prospect_rule_runs SET status = 'skipped', done_at = ${now.toISOString()},
                detail = detail || ${JSON.stringify({ reason })}::jsonb WHERE id = ${run.id}`;
        };
        if (!rule || !rule.enabled || rule.builtin) { await skip("규칙 꺼짐"); continue; }
        if (!p) { await skip("방문 기록을 찾지 못함"); continue; }
        if (p.appliedAt) { await skip("신청함"); continue; }
        if (paused.has(p.recordId)) { await skip("자동 연락 멈춤"); continue; }
        if (now.getTime() - new Date(run.matched_at).getTime() > MAX_WAIT_DAYS * DAY_MS) { await skip("14일 동안 보낼 수 없었음"); continue; }
        const [last] = await conn<{ at: Date | null }[]>`SELECT MAX(sent_at) AS at FROM email_send_logs
            WHERE org_id = ${orgId} AND record_id = ${p.recordId} AND trigger_type = ${PROSPECT_TRIGGER} AND status IN ('sent', 'uncertain')`;
        if (last?.at && now.getTime() - new Date(last.at).getTime() < rule.min_gap_days * DAY_MS) continue;
        const hasEmail = rule.definition.actions.some((a) => a.type === "email" || a.type === "aiEmail");
        if (hasEmail && !isBusinessTime(now)) continue;

        const detail = json(run.detail) ?? {};
        const done = new Set<number>((detail.doneActions as number[] | undefined) ?? []);
        const notes: string[] = [];
        let blocked: string | null = null, deferred = false, sendLogId: number | null = null, benefit: string | null = (detail.benefit as string | undefined) ?? null;
        for (const [i, action] of rule.definition.actions.entries()) {
            if (done.has(i)) continue;
            const r = await runAction(conn, action, { orgId, workspaceId, rule, profile: p, settings, now, dryRun: !!opts.dryRun });
            if (r.kind === "blocked") { blocked = r.reason; break; }
            if (r.kind === "deferred") { deferred = true; notes.push(r.reason); break; }
            done.add(i);
            if (r.note) notes.push(r.note);
            if (r.sendLogId) { sendLogId = r.sendLogId; stats.emails++; }
            if (r.benefit) benefit = r.benefit;
        }
        const patch = JSON.stringify({ doneActions: [...done], ...(notes.length ? { notes } : {}), ...(benefit ? { benefit } : {}) });
        if (blocked) { await skip(blocked); continue; }
        if (deferred) {
            await conn`UPDATE prospect_rule_runs SET detail = detail || ${patch}::jsonb WHERE id = ${run.id}`;
            continue;
        }
        stats.executed++;
        await conn`UPDATE prospect_rule_runs SET status = 'done', done_at = ${now.toISOString()}, send_log_id = COALESCE(${sendLogId}, send_log_id),
            detail = detail || ${patch}::jsonb WHERE id = ${run.id}`;
    }

    // 3) 혜택을 받은 기업이 신청하면 리드관리 「이벤트」 칸에 그 혜택을 적는다 (비어 있을 때만)
    const benefitRuns = await conn<{ id: number; record_id: number; benefit: string }[]>`SELECT id, record_id, detail->>'benefit' AS benefit FROM prospect_rule_runs
        WHERE workspace_id = ${workspaceId} AND org_id = ${orgId} AND arm = 'treat' AND status = 'done'
          AND detail ? 'benefit' AND NOT (detail ? 'benefitApplied')`;
    for (const run of benefitRuns) {
        const p = byRecord.get(run.record_id);
        if (!p?.appliedAt || !p.email || opts.dryRun) continue;
        const written = await writeLeadEvent(conn, orgId, workspaceId, p.email, run.benefit);
        if (written) await conn`UPDATE prospect_rule_runs SET detail = detail || ${JSON.stringify({ benefitApplied: written })}::jsonb WHERE id = ${run.id}`;
    }

    // 4) 판정 갱신 — 판정이 나면 비교군을 10%로 줄여 효과가 유지되는지 계속 본다
    const started = rules.filter((r) => r.started_at);
    const results = await computeResults(conn, { orgId, workspaceId, now, rules: started.map((r) => ({ id: r.id, startedAt: r.started_at, verdict: r.verdict })) });
    for (const res of results) {
        const rule = started.find((r) => r.id === res.ruleId)!;
        if (res.verdict === rule.verdict) continue;
        const decided = res.verdict === "effective" || res.verdict === "ineffective";
        await conn`UPDATE prospect_rules SET verdict = ${res.verdict}, decided_at = ${now.toISOString()},
            holdout_pct = ${decided ? 10 : rule.holdout_pct}, updated_at = ${now.toISOString()} WHERE id = ${rule.id}`;
        // 판정이 나면 AI가 가설 판단을 정리한다 (실패해도 다음 판정 때 다시)
        if (!opts.dryRun && REVIEWABLE.has(res.verdict)) await refreshReview(conn, orgId, rule.id, null).catch((e) => console.error("[prospects] AI 판단 실패", e));
    }
}

/** 같은 이메일로 들어온 리드(리드함 레코드)의 이벤트 칸이 비어 있으면 혜택을 적는다. 적은 리드 수 */
async function writeLeadEvent(conn: Conn, orgId: string, workspaceId: number, email: string, benefit: string): Promise<number> {
    const rows = await conn<{ id: number }[]>`
        WITH leads AS (
            SELECT r.id, COALESCE((SELECT f.key FROM field_definitions f WHERE f.field_type_id = COALESCE(p.field_type_id, w.default_field_type_id)
                AND (f.key = 'event' OR btrim(f.label) = '이벤트') ORDER BY (f.key = 'event') DESC LIMIT 1), 'event') AS event_key
            FROM records r JOIN partitions p ON p.id = r.partition_id JOIN workspaces w ON w.id = r.workspace_id
            LEFT JOIN field_types ft ON ft.id = COALESCE(p.field_type_id, w.default_field_type_id)
            WHERE r.workspace_id = ${workspaceId} AND r.org_id = ${orgId} AND (p.category = 'lead' OR ft.category = 'lead')
              AND LOWER(BTRIM(r.data->>'email', ${EMAIL_TRIM_CHARS})) = LOWER(BTRIM(${email}, ${EMAIL_TRIM_CHARS}))
        )
        UPDATE records r SET data = r.data || jsonb_build_object(leads.event_key, ${benefit}::text), updated_at = now()
        FROM leads WHERE r.id = leads.id AND COALESCE(BTRIM(r.data->>leads.event_key), '') = ''
        RETURNING r.id`;
    return rows.length;
}

type ActionResult =
    | { kind: "ok"; note?: string; sendLogId?: number; benefit?: string }
    | { kind: "blocked"; reason: string }
    | { kind: "deferred"; reason: string };

async function runAction(conn: Conn, action: ProspectAction, ctx: {
    orgId: string; workspaceId: number; rule: RuleRow & { definition: ProspectDefinition }; profile: ProspectProfile; settings: ProspectSettings; now: Date; dryRun: boolean;
}): Promise<ActionResult> {
    const { profile: p } = ctx;
    const send = async (subject: string, html: string, benefit?: string): Promise<ActionResult> => {
        if (ctx.dryRun) return { kind: "ok", note: `메일(시험): ${subject}`, benefit };
        const out = await sendProspectEmail(conn, { orgId: ctx.orgId, workspaceId: ctx.workspaceId, recordId: p.recordId, email: p.email, subject, html });
        if (out.kind === "blocked") return { kind: "blocked", reason: out.reason };
        if (out.kind === "deferred") return { kind: "deferred", reason: out.reason };
        if (out.kind === "failed") return { kind: "blocked", reason: `메일 실패: ${out.reason}` };
        return { kind: "ok", note: `메일: ${subject}`, sendLogId: out.logId, benefit };
    };
    const benefitOf = (id?: string) => (id ? ctx.settings.benefits.find((b) => b.id === id)?.text : undefined);
    switch (action.type) {
        case "email": {
            if (!p.email) return { kind: "blocked", reason: "이메일 없음" };
            const benefit = benefitOf(action.benefitId);
            if (action.benefitId && !benefit) return { kind: "blocked", reason: "메일에 넣을 혜택이 지워짐" };
            const subject = fillVariables(action.subject, p, benefit);
            const body = action.format === "html" ? fillVariables(action.body, p, benefit) : textToHtml(fillVariables(action.body, p, benefit));
            return send(subject, body, benefit);
        }
        case "aiEmail": {
            if (!p.email) return { kind: "blocked", reason: "이메일 없음" };
            const benefit = benefitOf(action.benefitId);
            if (action.benefitId && !benefit) return { kind: "blocked", reason: "메일에 넣을 혜택이 지워짐" };
            if (ctx.dryRun) return { kind: "ok", note: "AI 메일(시험)", benefit };
            const written = await writeProspectEmail(ctx.orgId, { prompt: action.prompt, profile: p, benefit }).catch(() => null);
            if (!written) return { kind: "deferred", reason: "AI가 메일을 쓰지 못함" };
            return send(written.subject, textToHtml(written.body), benefit);
        }
        case "call": {
            let phone = p.recordPhone;
            const [state] = await conn<{ phone: string | null; phone_status: string | null }[]>`SELECT phone, phone_status FROM prospect_states
                WHERE workspace_id = ${ctx.workspaceId} AND record_id = ${p.recordId}`;
            phone ||= state?.phone ?? "";
            if (!phone && action.findPhone && state?.phone_status !== "not_found" && !ctx.dryRun) {
                const found = await findCompanyPhone(ctx.orgId, p, null).catch(() => null);
                if (found?.found) phone = found.phone;
            }
            const dueAt = businessDueAt(ctx.now, action.dueDays);
            const script = fillVariables(action.script, p);
            await saveState(ctx.orgId, ctx.workspaceId, p.recordId, { followup: "planned", dueAt, callScript: script || null, updatedByName: "자동 규칙" });
            // 전화할 곳이 생기면 구글 챗으로도 알린다 (번호·기한·바로 가기)
            const webhook = journeyAlertConfig(process.env).routes[ctx.workspaceId];
            if (webhook && !ctx.dryRun) {
                const base = process.env.NEXT_PUBLIC_BASE_URL ?? "https://sendb.kr";
                await postGoogleChatText(webhook, [
                    `[잠재리드 전화] ${p.company || "회사 정보 없음"} · ${p.person || p.email}`,
                    `번호: ${phone || "못 찾음 — 직접 확인"} · 기한: ${dueAt.toLocaleDateString("ko-KR", { timeZone: "Asia/Seoul", month: "numeric", day: "numeric" })} · 규칙: ${ctx.rule.name}`,
                    `${base}/leadgen/prospects?ws=${ctx.workspaceId}&record=${p.recordId}`,
                ].join("\n")).catch(() => null);
            }
            return { kind: "ok", note: phone ? `전화할 곳 (${phone})` : "전화할 곳 (번호 없음)" };
        }
        case "notify": {
            const webhook = journeyAlertConfig(process.env).routes[ctx.workspaceId];
            if (!webhook || ctx.dryRun) return { kind: "ok", note: webhook ? "알림(시험)" : "알림 받을 스페이스 없음" };
            const base = process.env.NEXT_PUBLIC_BASE_URL ?? "https://sendb.kr";
            const text = [
                `[잠재리드] ${p.company || "회사 정보 없음"} · ${p.person || p.email}`,
                `규칙: ${ctx.rule.name} · 방문 ${p.visits}회`,
                `${base}/leadgen/prospects?ws=${ctx.workspaceId}&record=${p.recordId}`,
            ].join("\n");
            const res = await postGoogleChatText(webhook, text).catch(() => null);
            return { kind: "ok", note: res?.ok ? "구글 챗 알림" : "구글 챗 알림 실패" };
        }
    }
}
