/** 잠재리드 화면용 조회 — 목록·한 기업 자세히·규칙 미리보기·규칙 결과 */
import { queryClient } from "../db";
import { loadProspects } from "./profiles";
import { definitionMatches, definitionText, type ProspectDefinition, type ProspectProfile } from "./rules";
import { getSettings, listRules, listStates } from "./store";
import { computeResults } from "./results";
import { PROSPECT_WINDOW_DAYS } from "./engine";

const DAY_MS = 86_400_000;
const sinceOf = (now: Date) => new Date(now.getTime() - PROSPECT_WINDOW_DAYS * DAY_MS);

export interface ProspectRow extends Omit<ProspectProfile, "visitTimes" | "pages"> {
    topPages: { path: string; title: string; views: number }[];
    paths: string[];
    phone: string;
    phoneByAi: boolean;
    phoneStatus: string | null;
    followup: string;
    dueAt: string | null;
    paused: boolean;
    pending: string[];
    ruleIds: number[];
}

export async function prospectList(orgId: string, workspaceId: number, now = new Date()) {
    const [settings, profiles, states, rules, runs] = await Promise.all([
        getSettings(workspaceId),
        loadProspects(queryClient, { orgId, workspaceId, since: sinceOf(now), now }),
        listStates(workspaceId),
        listRules(workspaceId),
        queryClient<{ rule_id: number; record_id: number; status: string; arm: string }[]>`SELECT rule_id, record_id, status, arm FROM prospect_rule_runs WHERE workspace_id = ${workspaceId} AND org_id = ${orgId}`,
    ]);
    const stateOf = new Map(states.map((s) => [s.recordId, s]));
    const ruleName = new Map(rules.map((r) => [r.id, r.name]));
    const rows: ProspectRow[] = profiles.map((p) => {
        const s = stateOf.get(p.recordId);
        const mine = runs.filter((r) => r.record_id === p.recordId);
        const { visitTimes: _v, pages, ...rest } = p;
        return {
            ...rest,
            topPages: pages.filter((x) => !x.path.startsWith("#")).slice(0, 3),
            paths: pages.map((x) => x.path),
            phone: p.recordPhone || s?.phone || "",
            phoneByAi: !p.recordPhone && !!s?.phone,
            phoneStatus: s?.phoneStatus ?? null,
            followup: s?.followup ?? "new",
            dueAt: s?.dueAt ? new Date(s.dueAt).toISOString() : null,
            paused: s?.paused ?? false,
            pending: mine.filter((r) => r.status === "waiting").map((r) => ruleName.get(r.rule_id) ?? "").filter(Boolean),
            ruleIds: mine.filter((r) => r.arm === "treat" && r.status !== "skipped").map((r) => r.rule_id),
        };
    });
    // 많이 본 페이지 (필터 고르기용)
    const pageCount = new Map<string, { path: string; title: string; prospects: number }>();
    for (const p of profiles) for (const page of p.pages) {
        const cur = pageCount.get(page.path) ?? { path: page.path, title: page.title, prospects: 0 };
        cur.prospects++;
        pageCount.set(page.path, cur);
    }
    return {
        asOf: now.toISOString(),
        settings,
        rows,
        rules: rules.map((r) => ({ id: r.id, name: r.name, enabled: r.enabled })),
        pages: [...pageCount.values()].sort((a, b) => b.prospects - a.prospects).slice(0, 40),
    };
}

export async function prospectDetail(orgId: string, workspaceId: number, recordId: number, now = new Date()) {
    const [profile] = await loadProspects(queryClient, { orgId, workspaceId, since: new Date(now.getTime() - 400 * DAY_MS), now, recordIds: [recordId] });
    if (!profile) return null;
    const [sessions, runs, emails, [state]] = await Promise.all([
        queryClient<{ id: number; started_at: Date; duration: number | null; pages: { url: string; title: string | null; at: string }[] | string }[]>`
            WITH seeds AS (
                SELECT DISTINCT s.visitor_id, s.site_id, MIN(s.started_at) OVER (PARTITION BY s.visitor_id) AS first_at
                FROM tracker_sessions s JOIN email_click_logs c ON c.click_id = s.click_id AND c.is_bot = false AND c.org_id = ${orgId}
                JOIN email_send_logs l ON l.id = c.send_log_id AND l.record_id = ${recordId}
            )
            SELECT s.id, s.started_at, s.duration,
                COALESCE((SELECT JSON_AGG(JSON_BUILD_OBJECT('url', e.page_url, 'title', e.page_title, 'at', e.occurred_at) ORDER BY e.occurred_at)
                    FROM tracker_events e WHERE e.session_id = s.id AND e.event_type = 'PAGE_VIEW'), '[]'::json) AS pages
            FROM seeds JOIN tracker_sessions s ON s.visitor_id = seeds.visitor_id AND s.site_id = seeds.site_id AND s.started_at >= seeds.first_at - interval '1 minute'
            ORDER BY s.started_at DESC LIMIT 50`,
        queryClient<{ id: number; rule_id: number; name: string; arm: string; status: string; matched_at: Date; done_at: Date | null; detail: Record<string, unknown> | string }[]>`
            SELECT r.id, r.rule_id, pr.name, r.arm, r.status, r.matched_at, r.done_at, r.detail FROM prospect_rule_runs r JOIN prospect_rules pr ON pr.id = r.rule_id
            WHERE r.workspace_id = ${workspaceId} AND r.record_id = ${recordId} ORDER BY r.matched_at DESC`,
        queryClient<{ id: number; subject: string | null; sent_at: Date | null; status: string; trigger_type: string | null; opened: boolean; clicked: boolean }[]>`
            SELECT l.id, l.subject, l.sent_at, l.status, l.trigger_type,
                EXISTS (SELECT 1 FROM email_open_logs o WHERE o.send_log_id = l.id AND o.is_machine = false) AS opened,
                EXISTS (SELECT 1 FROM email_click_logs c WHERE c.send_log_id = l.id AND c.is_bot = false) AS clicked
            FROM email_send_logs l WHERE l.org_id = ${orgId} AND l.record_id = ${recordId} ORDER BY l.sent_at DESC NULLS LAST LIMIT 30`,
        queryClient<{ phone: string | null; phone_source: string | null; phone_status: string | null; followup: string; due_at: Date | null; note: string; call_script: string | null; paused: boolean; updated_by_name: string | null; updated_at: Date }[]>`
            SELECT phone, phone_source, phone_status, followup, due_at, note, call_script, paused, updated_by_name, updated_at FROM prospect_states WHERE workspace_id = ${workspaceId} AND record_id = ${recordId}`,
    ]);
    const parse = <T,>(v: T | string): T => (typeof v === "string" ? JSON.parse(v) : v);
    return {
        profile,
        visits: sessions.map((s) => ({ id: s.id, startedAt: new Date(s.started_at).toISOString(), seconds: s.duration ?? 0, pages: parse(s.pages) })),
        runs: runs.map((r) => ({ id: r.id, ruleId: r.rule_id, name: r.name, arm: r.arm, status: r.status, matchedAt: new Date(r.matched_at).toISOString(), doneAt: r.done_at ? new Date(r.done_at).toISOString() : null, detail: parse(r.detail) })),
        emails: emails.map((e) => ({ id: e.id, subject: e.subject ?? "", sentAt: e.sent_at ? new Date(e.sent_at).toISOString() : null, status: e.status, auto: e.trigger_type === "prospect", opened: e.opened, clicked: e.clicked })),
        state: state ? {
            phone: state.phone, phoneSource: state.phone_source, phoneStatus: state.phone_status, followup: state.followup,
            dueAt: state.due_at ? new Date(state.due_at).toISOString() : null, note: state.note, callScript: state.call_script, paused: state.paused,
            updatedBy: state.updated_by_name, updatedAt: new Date(state.updated_at).toISOString(),
        } : null,
    };
}

/** 최근 90일 기업에 규칙을 대 본다 — 지금 맞는 기업 수와 그 기업들이 실제로 신청한 비율 */
export async function previewDefinition(orgId: string, workspaceId: number, definition: ProspectDefinition, now = new Date()) {
    const profiles = await loadProspects(queryClient, { orgId, workspaceId, since: new Date(now.getTime() - 90 * DAY_MS), now });
    // 신청한 기업도 신청 전에는 같은 조건이었을 수 있어 함께 본다
    const asIfOpen = (p: ProspectProfile) => ({ ...p, appliedAt: null });
    const matched = profiles.filter((p) => definitionMatches(definition, asIfOpen(p), now));
    return {
        total: profiles.length,
        appliedTotal: profiles.filter((p) => p.appliedAt).length,
        matched: matched.length,
        matchedApplied: matched.filter((p) => p.appliedAt).length,
        open: matched.filter((p) => !p.appliedAt).length,
        examples: matched.filter((p) => !p.appliedAt).slice(0, 5).map((p) => p.company || p.email),
    };
}

export async function ruleResults(orgId: string, workspaceId: number, now = new Date()) {
    const rules = await queryClient<{ id: number; name: string; hypothesis: string; enabled_by_name: string | null; builtin: string | null; enabled: boolean; sort_order: number; definition: ProspectDefinition | string; min_gap_days: number; holdout_pct: number; verdict: string; started_at: Date | null; decided_at: Date | null; replaced_by: number | null; created_at: Date; deleted_at: Date | null;
        ai_review: { verdict: string; text: string; at: string } | string | null; note: string; note_by: string | null; note_at: Date | null }[]>`
        SELECT id, name, hypothesis, builtin, enabled_by_name, enabled, sort_order, definition, min_gap_days, holdout_pct, verdict, started_at, decided_at, replaced_by, created_at, deleted_at,
            ai_review, note, note_by, note_at
        FROM prospect_rules WHERE workspace_id = ${workspaceId} AND org_id = ${orgId} AND deleted_at IS NULL ORDER BY enabled DESC, sort_order, id DESC`;
    const settings = await getSettings(workspaceId);
    const parsed = rules.map((r) => ({ ...r, definition: typeof r.definition === "string" ? (JSON.parse(r.definition) as ProspectDefinition) : r.definition }));
    const results = await computeResults(queryClient, { orgId, workspaceId, now, rules: parsed.map((r) => ({ id: r.id, startedAt: r.started_at, verdict: r.verdict })) });
    return parsed.map((r) => {
        const res = results.find((x) => x.ruleId === r.id)!;
        return {
            id: r.id, name: r.name, hypothesis: r.hypothesis, enabled: r.enabled, minGapDays: r.min_gap_days, holdoutPct: r.holdout_pct,
            ownerName: r.enabled_by_name, builtin: r.builtin, definition: r.definition, text: definitionText(r.definition, settings.benefits),
            startedAt: r.started_at ? new Date(r.started_at).toISOString() : null,
            replacedBy: r.replaced_by, verdict: r.started_at ? res.verdict : "testing", started: !!r.started_at,
            treat: res.treat, hold: res.hold, waiting: res.waiting, effect: res.effect,
            decidedAt: r.decided_at ? new Date(r.decided_at).toISOString() : null,
            aiReview: typeof r.ai_review === "string" ? (JSON.parse(r.ai_review) as { verdict: string; text: string; at: string }) : r.ai_review,
            note: r.note, noteBy: r.note_by, noteAt: r.note_at ? new Date(r.note_at).toISOString() : null,
        };
    });
}

/** 기존 방문 감사 메일 중 가장 최근 것 — 「첫 방문 감사」 규칙 창에 예시로 보여 준다 */
export async function visitAckSample(orgId: string, workspaceId: number) {
    const [row] = await queryClient<{ subject: string | null; body: string | null }[]>`
        SELECT l.subject, l.body FROM email_send_logs l JOIN records r ON r.id = l.record_id
        WHERE l.org_id = ${orgId} AND l.trigger_type = 'visit_ack' AND l.status = 'sent' AND r.workspace_id = ${workspaceId}
        ORDER BY l.sent_at DESC NULLS LAST LIMIT 1`;
    if (!row) return null;
    const text = (row.body ?? "")
        .replace(/<br\s*\/?>/gi, "\n").replace(/<\/p>/gi, "\n\n").replace(/<[^>]+>/g, "")
        .replace(/&nbsp;/g, " ").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&amp;/g, "&")
        .replace(/수신거부[\s\S]*$/, "").replace(/\n{3,}/g, "\n\n").trim();
    return { subject: row.subject ?? "", body: text };
}

export interface BenefitResult { benefit: string | null; sent: number; opened: number; clicked: number; revisited: number; matured: number; applied: number }
/**
 * 혜택 효과 — 혜택을 넣은 자동화 메일을 받은 기업과 혜택 없는 자동화 메일을 받은 기업을 같은 지표로 본다.
 * 열람·클릭은 그 메일 기준, 재방문은 받은 뒤 7일, 신청은 받은 뒤 30일(30일 지난 기업만).
 */
export async function benefitResults(orgId: string, workspaceId: number, now = new Date()): Promise<BenefitResult[]> {
    const runs = await queryClient<{ record_id: number; benefit: string | null; at: Date; opened: boolean; clicked: boolean }[]>`
        SELECT r.record_id, r.detail->>'benefit' AS benefit, COALESCE(l.sent_at, r.done_at) AS at,
            EXISTS (SELECT 1 FROM email_open_logs o WHERE o.send_log_id = r.send_log_id AND o.is_machine = false) AS opened,
            EXISTS (SELECT 1 FROM email_click_logs c WHERE c.send_log_id = r.send_log_id AND c.is_bot = false) AS clicked
        FROM prospect_rule_runs r JOIN email_send_logs l ON l.id = r.send_log_id
        WHERE r.workspace_id = ${workspaceId} AND r.org_id = ${orgId} AND r.arm = 'treat' AND r.status = 'done' AND r.send_log_id IS NOT NULL`;
    if (!runs.length) return [];
    const earliest = Math.min(...runs.map((r) => new Date(r.at).getTime()));
    const profiles = await loadProspects(queryClient, { orgId, workspaceId, since: new Date(earliest - 400 * DAY_MS), now, recordIds: [...new Set(runs.map((r) => r.record_id))] });
    const byRecord = new Map(profiles.map((p) => [p.recordId, p]));
    const groups = new Map<string, BenefitResult>();
    for (const r of runs) {
        const key = r.benefit ?? "";
        const g = groups.get(key) ?? { benefit: r.benefit, sent: 0, opened: 0, clicked: 0, revisited: 0, matured: 0, applied: 0 };
        const from = new Date(r.at).getTime(), p = byRecord.get(r.record_id);
        g.sent++;
        if (r.opened) g.opened++;
        if (r.clicked) g.clicked++;
        if (p?.visitTimes.some((t) => Date.parse(t) > from + 60_000 && Date.parse(t) <= from + 7 * DAY_MS)) g.revisited++;
        if (now.getTime() - from >= 30 * DAY_MS) {
            g.matured++;
            if (p?.appliedAt && Date.parse(p.appliedAt) >= from && Date.parse(p.appliedAt) <= from + 30 * DAY_MS) g.applied++;
        }
        groups.set(key, g);
    }
    // 혜택 있는 것 먼저, 혜택 없는 자동화 메일(비교 기준)은 맨 아래
    return [...groups.values()].sort((a, b) => (a.benefit === null ? 1 : b.benefit === null ? -1 : b.sent - a.sent));
}
