/**
 * 잠재리드 목록의 원본 — 콜드메일 링크(봇 아님)로 들어온 방문자를 레코드에 잇고, 그 방문자의 이후 방문까지 레코드별로 합친다.
 * 신청은 신청 완료 신호(가입 완료 페이지·신청 버튼 이벤트·구매)나 같은 이메일의 리드함 레코드로 본다.
 */
import { queryClient } from "../db";
import { EMAIL_TRIM_CHARS, contactKindOf, isSubmitSignal, pathOf } from "../deep-visitor-alert-rules";
import { isJourneyInternalEmail } from "../customer-journey-audience";
import type { ProspectProfile } from "./rules";

type Conn = typeof queryClient | Awaited<ReturnType<typeof queryClient.reserve>>;

interface Row {
    record_id: number;
    email: string;
    data: Record<string, unknown> | string;
    fields: { key: string; label: string; field_type: string }[] | string;
    first_at: Date;
    last_at: Date;
    visits: number;
    pageviews: number;
    seconds: number;
    visit_times: string[] | string;
    pages: { url: string; title: string | null; views: number; at: string }[] | string;
    signals: { type: string; name: string | null; at: string }[] | string;
    lead_at: Date | null;
    tier: string | null;
    auto_sent: number | null; auto_opens: number | null; auto_clicks: number | null; cold_opens: number | null; cold_clicks: number | null;
    last_auto_at: Date | null; last_auto_opened: boolean | null; last_open_at: Date | null; last_click_at: Date | null;
}
const json = <T,>(v: T | string): T => (typeof v === "string" ? (JSON.parse(v) as T) : v);
const clean = (v: unknown) => String(v ?? "").trim();
const iso = (v: Date | string | null) => (v ? new Date(v).toISOString() : null);

/** 사업부의 잠재리드 (since 이후 방문). recordIds를 주면 그 레코드만 */
export async function loadProspects(conn: Conn, opts: { orgId: string; workspaceId: number; since: Date; now?: Date; recordIds?: number[] }): Promise<ProspectProfile[]> {
    const now = opts.now ?? new Date();
    const only = opts.recordIds ?? [];
    const rows = await conn<Row[]>`
        WITH raw_seeds AS (
            SELECT l.record_id, s.visitor_id, s.site_id, MIN(s.started_at) AS first_at,
                   (ARRAY_AGG(l.recipient_email ORDER BY l.sent_at DESC))[1] AS email
            FROM tracker_sites site
            JOIN tracker_sessions s ON s.site_id = site.id
            JOIN email_click_logs c ON c.click_id = s.click_id AND c.org_id = site.org_id AND c.is_bot = false
            JOIN email_send_logs l ON l.id = c.send_log_id AND l.org_id = site.org_id AND l.status = 'sent'
            JOIN records r ON r.id = l.record_id AND r.workspace_id = site.workspace_id AND r.org_id = site.org_id
            WHERE site.workspace_id = ${opts.workspaceId} AND site.org_id = ${opts.orgId} AND site.is_active = 1
              AND s.started_at >= ${opts.since.toISOString()} AND s.started_at <= ${now.toISOString()}
              AND (${only.length === 0} OR l.record_id = ANY(${only}))
            GROUP BY l.record_id, s.visitor_id, s.site_id
        ), seeds AS (
            -- 여러 기업 메일을 누른 방문자(내부 확인·공유 브라우저)는 뺀다
            SELECT * FROM raw_seeds WHERE visitor_id IN (SELECT visitor_id FROM raw_seeds GROUP BY visitor_id HAVING COUNT(DISTINCT record_id) <= 2)
        ), visits AS (
            SELECT DISTINCT seeds.record_id, s.id, s.started_at, COALESCE(s.duration, 0) AS duration, COALESCE(s.page_count, 0) AS page_count
            FROM seeds JOIN tracker_sessions s ON s.visitor_id = seeds.visitor_id AND s.site_id = seeds.site_id
            WHERE s.started_at >= seeds.first_at - interval '1 minute' AND s.started_at <= ${now.toISOString()}
        ), visit_sum AS MATERIALIZED (
            SELECT record_id, MIN(started_at) AS first_at, MAX(started_at) AS last_at, COUNT(*)::int AS visits,
                   SUM(page_count)::int AS pageviews, SUM(duration)::int AS seconds,
                   JSON_AGG(started_at ORDER BY started_at) AS visit_times
            FROM visits GROUP BY record_id
        ), sends AS MATERIALIZED (
            SELECT l.id, l.record_id, (l.trigger_type = 'prospect') AS auto, l.sent_at
            FROM email_send_logs l
            WHERE l.org_id = ${opts.orgId} AND l.record_id IN (SELECT record_id FROM visit_sum) AND l.status IN ('sent', 'uncertain')
              AND l.sent_at <= ${now.toISOString()}
        ), mail_sum AS MATERIALIZED (
            SELECT s.record_id,
                COUNT(*) FILTER (WHERE s.auto)::int AS auto_sent,
                MAX(s.sent_at) FILTER (WHERE s.auto) AS last_auto_at,
                COALESCE(SUM(o.n) FILTER (WHERE s.auto), 0)::int AS auto_opens,
                COALESCE(SUM(o.n) FILTER (WHERE NOT s.auto), 0)::int AS cold_opens,
                COALESCE(SUM(k.n) FILTER (WHERE s.auto), 0)::int AS auto_clicks,
                COALESCE(SUM(k.n) FILTER (WHERE NOT s.auto), 0)::int AS cold_clicks,
                MAX(o.last) AS last_open_at, MAX(k.last) AS last_click_at,
                COALESCE(BOOL_OR(s.auto AND o.n > 0 AND s.sent_at = (SELECT MAX(s2.sent_at) FROM sends s2 WHERE s2.record_id = s.record_id AND s2.auto)), false) AS last_auto_opened
            FROM sends s
            LEFT JOIN LATERAL (SELECT COUNT(*) AS n, MAX(op.opened_at) AS last FROM email_open_logs op
                WHERE op.send_log_id = s.id AND op.is_machine = false AND op.opened_at <= ${now.toISOString()}) o ON true
            LEFT JOIN LATERAL (SELECT COUNT(*) AS n, MAX(ck.clicked_at) AS last FROM email_click_logs ck
                WHERE ck.send_log_id = s.id AND ck.is_bot = false AND ck.clicked_at <= ${now.toISOString()}) k ON true
            GROUP BY s.record_id
        ), page_sum AS MATERIALIZED (
            SELECT p.record_id, JSON_AGG(JSON_BUILD_OBJECT('url', p.page_url, 'title', p.title, 'views', p.views, 'at', p.first_at) ORDER BY p.views DESC) AS pages
            FROM (
                -- 한 페이지짜리 사이트는 가격·사례를 구역으로 보여 주므로 본 구역도 "#구역이름" 페이지로 센다 (방문마다 한 번)
                SELECT v.record_id, CASE WHEN e.event_type = 'SECTION_VIEW' THEN '#' || e.event_name ELSE e.page_url END AS page_url,
                       MAX(e.page_title) AS title,
                       (CASE WHEN BOOL_OR(e.event_type = 'SECTION_VIEW') THEN COUNT(DISTINCT e.session_id) ELSE COUNT(*) END)::int AS views,
                       MIN(e.occurred_at) AS first_at
                FROM visits v JOIN tracker_events e ON e.session_id = v.id
                WHERE (e.event_type = 'PAGE_VIEW' OR (e.event_type = 'SECTION_VIEW' AND e.event_name IS NOT NULL)) AND e.occurred_at <= ${now.toISOString()}
                GROUP BY 1, 2
            ) p GROUP BY p.record_id
        ), signal_sum AS MATERIALIZED (
            SELECT g.record_id, JSON_AGG(JSON_BUILD_OBJECT('type', g.event_type, 'name', g.event_name, 'at', g.first_at)) AS signals
            FROM (
                SELECT v.record_id, e.event_type, e.event_name, MIN(e.occurred_at) AS first_at
                FROM visits v JOIN tracker_events e ON e.session_id = v.id
                WHERE e.event_type IN ('CLICK', 'CUSTOM', 'PURCHASE') AND e.occurred_at <= ${now.toISOString()}
                GROUP BY v.record_id, e.event_type, e.event_name
            ) g GROUP BY g.record_id
        ), emails AS (
            SELECT DISTINCT record_id, LOWER(BTRIM(email, ${EMAIL_TRIM_CHARS})) AS email FROM seeds
        ), lead_records AS MATERIALIZED (
            -- 리드함(리드 분류 파티션)에 들어온 레코드 = 신청
            SELECT lr.created_at, LOWER(BTRIM(lr.data->>'email', ${EMAIL_TRIM_CHARS})) AS email
            FROM records lr
            JOIN partitions lp ON lp.id = lr.partition_id
            JOIN workspaces lw ON lw.id = lp.workspace_id
            LEFT JOIN field_types ft ON ft.id = COALESCE(lp.field_type_id, lw.default_field_type_id)
            WHERE (lp.category = 'lead' OR ft.category = 'lead') AND lr.workspace_id = ${opts.workspaceId} AND lr.org_id = ${opts.orgId}
        ), leads AS MATERIALIZED (
            SELECT e.record_id, MIN(lr.created_at) AS lead_at
            FROM emails e JOIN lead_records lr ON lr.email = e.email
            GROUP BY e.record_id
        ), tiers AS MATERIALIZED (
            SELECT DISTINCT ON (a.record_id) a.record_id, a.message->'journeyPriority'->>'tier' AS tier
            FROM customer_journey_alerts a
            WHERE a.workspace_id = ${opts.workspaceId} AND a.org_id = ${opts.orgId}
              AND a.created_at >= ${new Date(now.getTime() - 30 * 86_400_000).toISOString()}
              AND a.record_id IN (SELECT record_id FROM visit_sum)
            ORDER BY a.record_id, a.created_at DESC
        )
        SELECT vs.record_id, (SELECT email FROM seeds WHERE seeds.record_id = vs.record_id ORDER BY first_at DESC LIMIT 1) AS email,
               r.data, vs.first_at, vs.last_at, vs.visits, vs.pageviews, vs.seconds, vs.visit_times,
               COALESCE(ps.pages, '[]'::json) AS pages,
               ms.auto_sent, ms.auto_opens, ms.auto_clicks, ms.cold_opens, ms.cold_clicks, ms.last_auto_at, ms.last_auto_opened, ms.last_open_at, ms.last_click_at, COALESCE(ss.signals, '[]'::json) AS signals, ld.lead_at, t.tier,
               COALESCE((SELECT JSON_AGG(JSON_BUILD_OBJECT('key', f.key, 'label', f.label, 'field_type', f.field_type) ORDER BY f.sort_order, f.id)
                   FROM field_definitions f WHERE CASE WHEN COALESCE(p.field_type_id, w.default_field_type_id) IS NULL THEN f.workspace_id = w.id
                       ELSE f.field_type_id = COALESCE(p.field_type_id, w.default_field_type_id) END), '[]'::json) AS fields
        FROM visit_sum vs
        JOIN records r ON r.id = vs.record_id
        JOIN partitions p ON p.id = r.partition_id
        JOIN workspaces w ON w.id = r.workspace_id
        LEFT JOIN page_sum ps ON ps.record_id = vs.record_id
        LEFT JOIN mail_sum ms ON ms.record_id = vs.record_id
        LEFT JOIN signal_sum ss ON ss.record_id = vs.record_id
        LEFT JOIN leads ld ON ld.record_id = vs.record_id
        LEFT JOIN tiers t ON t.record_id = vs.record_id
        ORDER BY vs.last_at DESC`;
    const internalDomains = (process.env.JOURNEY_ALERT_INTERNAL_DOMAINS ?? "").split(",");
    return rows.map((row) => toProfile(row, opts.workspaceId)).filter((p) => !isJourneyInternalEmail(p.email, [], internalDomains));
}

function toProfile(row: Row, workspaceId: number): ProspectProfile {
    const data = json(row.data) ?? {};
    const contacts = { company: "", name: "", phone: "" };
    for (const f of json(row.fields)) {
        if (f.key.startsWith("_")) continue;
        const value = clean(data[f.key]);
        if (!value) continue;
        const kind = contactKindOf({ key: f.key, label: f.label, fieldType: f.field_type, value });
        if ((kind === "company" || kind === "name" || kind === "phone") && !contacts[kind]) contacts[kind] = value.slice(0, 90);
    }
    // 같은 경로(쿼리만 다른 주소)는 합친다
    const pageMap = new Map<string, { path: string; title: string; views: number; at: string }>();
    for (const p of json(row.pages)) {
        const path = p.url.startsWith("#") ? p.url : pathOf(p.url);
        const cur = pageMap.get(path);
        if (cur) {
            cur.views += p.views;
            if (p.at < cur.at) cur.at = p.at;
        } else pageMap.set(path, { path, title: path.startsWith("#") ? "" : clean(p.title), views: p.views, at: p.at });
    }
    const pages = [...pageMap.values()].sort((a, b) => b.views - a.views);
    const appliedTimes = [
        ...pages.filter((p) => isSubmitSignal({ eventType: "PAGE_VIEW", eventName: null, pageUrl: p.path })).map((p) => p.at),
        ...json(row.signals).filter((s) => s.type === "PURCHASE" || isSubmitSignal({ eventType: s.type, eventName: s.name, pageUrl: null })).map((s) => s.at),
        ...(row.lead_at ? [new Date(row.lead_at).toISOString()] : []),
    ].map((t) => new Date(t).toISOString()).sort();
    return {
        recordId: row.record_id,
        workspaceId,
        email: clean(row.email),
        company: contacts.company,
        person: contacts.name,
        recordPhone: contacts.phone,
        firstVisitAt: new Date(row.first_at).toISOString(),
        lastVisitAt: new Date(row.last_at).toISOString(),
        visits: Number(row.visits),
        pageviews: Number(row.pageviews),
        seconds: Number(row.seconds),
        visitTimes: json(row.visit_times).map((t) => new Date(t).toISOString()),
        pages: pages.slice(0, 40).map(({ path, title, views }) => ({ path, title, views })),
        mail: {
            autoSent: Number(row.auto_sent ?? 0), autoOpens: Number(row.auto_opens ?? 0), autoClicks: Number(row.auto_clicks ?? 0),
            coldOpens: Number(row.cold_opens ?? 0), coldClicks: Number(row.cold_clicks ?? 0),
            lastAutoAt: iso(row.last_auto_at), lastAutoOpened: !!row.last_auto_opened, lastOpenAt: iso(row.last_open_at), lastClickAt: iso(row.last_click_at),
        },
        appliedAt: appliedTimes[0] ?? null,
        journeyTier: row.tier === "urgent" || row.tier === "highlight" ? row.tier : null,
    };
}
