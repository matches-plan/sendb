/** 잠재리드 설정·규칙·기업 상태 저장 */
import { and, asc, eq, isNull, sql } from "drizzle-orm";
import { db, prospectRules, prospectSettings, prospectStates, prospectRuleRuns } from "../db";
import { DEFAULT_RULES, VISIT_ACK_DEFINITION, VISIT_ACK_RULE_NAME, resolveSettings, ruleInputSchema, settingsSchema, unfilledPlaceholder, type ProspectDefinition, type ProspectRuleInput, type ProspectSettings } from "./rules";
import { visitAckConfig } from "../email-visit-ack-rules";
import { VISIT_ACK_BUILTIN } from "./visit-ack-link";

export class ProspectRuleError extends Error {}
/** 메일에 [혜택 내용] 같은 자리가 남았거나 혜택을 고르지 않았으면 켜지 않는다 */
async function assertReady(workspaceId: number, definition: ProspectDefinition) {
    const left = unfilledPlaceholder(definition, (await getSettings(workspaceId)).benefits);
    if (left) throw new ProspectRuleError(left);
}

export type ProspectRule = typeof prospectRules.$inferSelect;
export type ProspectState = typeof prospectStates.$inferSelect;

export async function workspaceOrg(workspaceId: number, orgId: string) {
    const rows = await db.execute(sql`SELECT id FROM workspaces WHERE id = ${workspaceId} AND org_id = ${orgId}`);
    return (rows as unknown as unknown[]).length > 0;
}

export async function getSettings(workspaceId: number): Promise<ProspectSettings> {
    const [row] = await db.select().from(prospectSettings).where(eq(prospectSettings.workspaceId, workspaceId)).limit(1);
    return resolveSettings(row?.settings);
}

/** 혜택을 쓰는 규칙 이름 (지운 규칙 제외) */
export async function rulesUsingBenefit(workspaceId: number, benefitId: string) {
    const rules = await listRules(workspaceId);
    return rules.filter((r) => r.definition.actions.some((a) => (a.type === "email" || a.type === "aiEmail") && a.benefitId === benefitId)).map((r) => r.name);
}

export async function saveSettings(orgId: string, workspaceId: number, input: unknown): Promise<ProspectSettings> {
    const settings = settingsSchema.parse(input);
    // 규칙에 연결된 혜택은 지울 수 없다 — 그 규칙에서 연결을 먼저 뺀다
    const kept = new Set(settings.benefits.map((b) => b.id));
    for (const b of (await getSettings(workspaceId)).benefits) {
        if (kept.has(b.id)) continue;
        const used = await rulesUsingBenefit(workspaceId, b.id);
        if (used.length) throw new ProspectRuleError(`「${b.text}」은 ${used.map((n) => `「${n}」`).join(", ")} 규칙에서 쓰고 있어 지울 수 없어요. 그 규칙에서 혜택 연결을 먼저 빼 주세요.`);
    }
    await db.insert(prospectSettings).values({ orgId, workspaceId, settings }).onConflictDoUpdate({
        target: prospectSettings.workspaceId,
        set: { settings, updatedAt: new Date() },
    });
    return settings;
}

/** 처음 열 때 기본 규칙 5개를 꺼진 채로 넣는다 (한 번만). 방문 감사 메일을 이미 보내는 사업부는 「첫 방문 감사」를 그 기능에 잇는다 */
export async function ensureSeeded(orgId: string, workspaceId: number) {
    // 표시와 기본 규칙을 한 트랜잭션으로 — 규칙 넣기가 실패하면 표시도 남지 않아 다음에 다시 넣는다
    await db.transaction(async (tx) => {
        const claimed = await tx.insert(prospectSettings).values({ orgId, workspaceId, seededAt: new Date() })
            .onConflictDoUpdate({ target: prospectSettings.workspaceId, set: { seededAt: new Date() }, setWhere: isNull(prospectSettings.seededAt) })
            .returning({ id: prospectSettings.workspaceId });
        if (claimed.length) await tx.insert(prospectRules).values(DEFAULT_RULES.map((r, i) => ({ ...rowOf(r), orgId, workspaceId, sortOrder: i })));
    });
    await ensureVisitAckRule(orgId, workspaceId);
}

/** 방문 감사 메일이 켜진 사업부 — 「첫 방문 감사」를 켜진 상태로, 그 기능을 가리키게 둔다 (아직 안 켠 기본 규칙이 있으면 그걸 바꾼다) */
async function ensureVisitAckRule(orgId: string, workspaceId: number) {
    const config = visitAckConfig(process.env);
    if (config.mode === "off" || !config.ids.includes(workspaceId)) return;
    const rules = await listRules(workspaceId);
    if (rules.some((r) => r.builtin === VISIT_ACK_BUILTIN)) return;
    const now = new Date();
    const linked = { builtin: VISIT_ACK_BUILTIN, definition: VISIT_ACK_DEFINITION, enabled: true, startedAt: now, enabledAt: now, updatedAt: now, minGapDays: 0 };
    const seeded = rules.find((r) => r.name === VISIT_ACK_RULE_NAME && !r.startedAt);
    if (seeded) await db.update(prospectRules).set(linked).where(eq(prospectRules.id, seeded.id));
    else await db.insert(prospectRules).values({ ...linked, orgId, workspaceId, name: VISIT_ACK_RULE_NAME, hypothesis: "처음 들어온 기업에 감사 메일을 보내면 다시 들어온다", sortOrder: -1 });
}

const rowOf = (r: ProspectRuleInput) => ({ name: r.name, hypothesis: r.hypothesis, definition: r.definition, minGapDays: r.minGapDays, includeExisting: r.includeExisting });

export type Actor = { userId: string; name: string };
/** 켜진 규칙은 켠 사람만 끄고 고친다 (켠 사람이 없는 규칙 — 기존 방문 감사 메일 — 은 관리자 누구나) */
export const canControl = (rule: Pick<ProspectRule, "enabled" | "enabledBy">, userId: string) => !rule.enabled || !rule.enabledBy || rule.enabledBy === userId;
function assertOwner(rule: ProspectRule, actor: Actor) {
    if (!canControl(rule, actor.userId)) throw new ProspectRuleError(`${rule.enabledByName ?? "다른 사람"}님이 켠 규칙이라 바꿀 수 없어요. ${rule.enabledByName ?? "켠 사람"}님에게 요청해 주세요.`);
}

export async function listRules(workspaceId: number): Promise<ProspectRule[]> {
    return db.select().from(prospectRules)
        .where(and(eq(prospectRules.workspaceId, workspaceId), isNull(prospectRules.deletedAt)))
        .orderBy(asc(prospectRules.sortOrder), asc(prospectRules.id));
}

export async function getRule(id: number, orgId: string) {
    const [rule] = await db.select().from(prospectRules).where(and(eq(prospectRules.id, id), eq(prospectRules.orgId, orgId), isNull(prospectRules.deletedAt))).limit(1);
    return rule ?? null;
}

/** 새 규칙은 늘 꺼진 채로 만든다 — 켜기는 확인 창을 거쳐 setRuleEnabled로 */
export async function createRule(orgId: string, workspaceId: number, input: unknown, opts: { userId: string }) {
    const parsed = ruleInputSchema.parse(input);
    const [{ max }] = await db.select({ max: sql<number>`COALESCE(MAX(${prospectRules.sortOrder}), -1)` }).from(prospectRules)
        .where(and(eq(prospectRules.workspaceId, workspaceId), isNull(prospectRules.deletedAt)));
    const now = new Date();
    const [rule] = await db.insert(prospectRules).values({
        ...rowOf(parsed), orgId, workspaceId, createdBy: opts.userId, sortOrder: Number(max) + 1, createdAt: now,
    }).returning();
    return rule;
}

const hasRuns = async (ruleId: number) =>
    (await db.select({ id: prospectRuleRuns.id }).from(prospectRuleRuns).where(eq(prospectRuleRuns.ruleId, ruleId)).limit(1)).length > 0;

/**
 * 규칙 수정. 이미 기업에 걸린 규칙의 조건·행동·간격을 바꾸면 결과가 섞이지 않게 새 규칙으로 저장하고, 원래 규칙은 꺼서 보관함에 남긴다.
 */
export async function updateRule(rule: ProspectRule, input: unknown, actor: Actor) {
    assertOwner(rule, actor);
    const userId = actor.userId;
    const parsed = ruleInputSchema.parse(input);
    // 방문 감사 메일 규칙은 조건·메일을 그 기능이 정한다 — 이름·가설·묶음·비교군만 바꾼다
    if (rule.builtin) {
        const [saved] = await db.update(prospectRules).set({ name: parsed.name, hypothesis: parsed.hypothesis, updatedAt: new Date() })
            .where(eq(prospectRules.id, rule.id)).returning();
        return saved;
    }
    if (rule.enabled) await assertReady(rule.workspaceId, parsed.definition);
    const changed = JSON.stringify(parsed.definition) !== JSON.stringify(rule.definition) || parsed.minGapDays !== rule.minGapDays;
    if (changed && (await hasRuns(rule.id))) {
        return db.transaction(async (tx) => {
            const now = new Date();
            const [next] = await tx.insert(prospectRules).values({
                ...rowOf(parsed), orgId: rule.orgId, workspaceId: rule.workspaceId, createdBy: userId,
                sortOrder: rule.sortOrder, enabled: rule.enabled, startedAt: rule.enabled ? now : null, enabledAt: rule.enabled ? now : null,
                enabledBy: rule.enabled ? rule.enabledBy : null, enabledByName: rule.enabled ? rule.enabledByName : null,
            }).returning();
            await tx.update(prospectRules).set({ enabled: false, replacedBy: next.id, updatedAt: now }).where(eq(prospectRules.id, rule.id));
            return next;
        });
    }
    const [saved] = await db.update(prospectRules).set({ ...rowOf(parsed), updatedAt: new Date() }).where(eq(prospectRules.id, rule.id)).returning();
    return saved;
}

export async function setRuleEnabled(rule: ProspectRule, enabled: boolean, actor: Actor) {
    if (enabled === rule.enabled) return rule;
    if (!enabled) assertOwner(rule, actor);
    if (enabled && !rule.builtin) await assertReady(rule.workspaceId, rule.definition);
    const [saved] = await db.update(prospectRules).set({
        enabled, updatedAt: new Date(),
        ...(enabled ? { enabledAt: new Date(), enabledBy: actor.userId, enabledByName: actor.name } : { enabledBy: null, enabledByName: null }),
        ...(enabled && !rule.startedAt ? { startedAt: new Date() } : {}),
    }).where(eq(prospectRules.id, rule.id)).returning();
    return saved;
}

/** 켤 때 이미 맞던 기업도 받을지만 바꾼다 (결과에 영향 없음) */
export async function setIncludeExisting(rule: ProspectRule, includeExisting: boolean, actor: Actor) {
    assertOwner(rule, actor);
    const [saved] = await db.update(prospectRules).set({ includeExisting, updatedAt: new Date() }).where(eq(prospectRules.id, rule.id)).returning();
    return saved;
}

export async function saveRuleNote(rule: ProspectRule, note: string, by: string) {
    const [saved] = await db.update(prospectRules).set({ note: note.slice(0, 5000), noteBy: by, noteAt: new Date() }).where(eq(prospectRules.id, rule.id)).returning();
    return saved;
}

export async function deleteRule(rule: ProspectRule, actor: Actor) {
    assertOwner(rule, actor);
    // 결과가 있으면 보관함에 남기려고 지우지 않고 숨긴다
    if (await hasRuns(rule.id)) await db.update(prospectRules).set({ enabled: false, deletedAt: new Date() }).where(eq(prospectRules.id, rule.id));
    else await db.delete(prospectRules).where(eq(prospectRules.id, rule.id));
}

export async function reorderRules(orgId: string, workspaceId: number, ids: number[]) {
    await db.transaction(async (tx) => {
        for (const [i, id] of ids.entries())
            await tx.update(prospectRules).set({ sortOrder: i }).where(and(eq(prospectRules.id, id), eq(prospectRules.orgId, orgId), eq(prospectRules.workspaceId, workspaceId)));
    });
}

export async function listStates(workspaceId: number) {
    return db.select().from(prospectStates).where(eq(prospectStates.workspaceId, workspaceId));
}

export async function saveState(orgId: string, workspaceId: number, recordId: number, patch: Partial<Pick<ProspectState,
    "phone" | "phoneSource" | "phoneStatus" | "phoneCheckedAt" | "paused" | "leadRecordId" | "movedAt" | "movedByName" | "updatedByName">>) {
    const [row] = await db.insert(prospectStates).values({ orgId, workspaceId, recordId, ...patch })
        .onConflictDoUpdate({ target: [prospectStates.workspaceId, prospectStates.recordId], set: { ...patch, updatedAt: new Date() } })
        .returning();
    return row;
}
