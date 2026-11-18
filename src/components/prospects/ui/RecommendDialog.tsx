"use client";

import { useState } from "react";
import { Loader2, Sparkles } from "lucide-react";
import { toast } from "sonner";
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Textarea } from "@/components/ui/textarea";
import { definitionText } from "@/lib/prospects/rules";
import { createProspectRule, recommendProspectRules, toggleProspectRule } from "../api";
import type { ProspectBenefit, ProspectRule, ProspectRuleInput, RecommendResult } from "../types";
import { PreviewLine } from "./PreviewLine";

type Key = `off:${number}` | `on:${number}` | `add:${number}`;

/**
 * AI로 추천받기 — 지금 켜진 규칙과 예전 실험 결과를 보고 끌 규칙·다시 켤 규칙·추가할 규칙을 추천한다.
 * 고른 것만 적용하거나 모두 적용한다. 다시 켜기는 확인 창을 거치고, 새 규칙은 꺼진 채로 추가된다.
 */
export function RecommendDialog({ open, onOpenChange, workspaceId, rules, benefits, onApplied, onEdit, onRequestEnable, onCreated }: {
    open: boolean; onOpenChange: (open: boolean) => void; workspaceId: number; rules: ProspectRule[]; benefits: ProspectBenefit[];
    onApplied: () => void; onEdit: (rule: ProspectRuleInput) => void; onRequestEnable: (rules: ProspectRule[]) => void;
    /** 새로 추가한 규칙 (꺼진 채로) — 추가됐다는 안내를 띄운다 */
    onCreated: (rules: ProspectRule[]) => void;
}) {
    const [prompt, setPrompt] = useState("");
    const [busy, setBusy] = useState(false);
    const [applying, setApplying] = useState(false);
    const [rec, setRec] = useState<RecommendResult | null>(null);
    const [picked, setPicked] = useState<Set<Key>>(new Set());
    const ruleOf = (id: number) => rules.find((r) => r.id === id);

    const run = async () => {
        setBusy(true);
        try {
            const next = await recommendProspectRules(workspaceId, prompt);
            setRec(next);
            setPicked(new Set<Key>([
                ...next.turnOff.map((x) => `off:${x.ruleId}` as Key),
                ...next.turnOn.map((x) => `on:${x.ruleId}` as Key),
                ...next.add.map((_, i) => `add:${i}` as Key),
            ]));
        } catch (e) {
            toast.error(e instanceof Error ? e.message : "AI가 추천하지 못했어요.");
        } finally {
            setBusy(false);
        }
    };
    const toggle = (k: Key, v: boolean) => setPicked((cur) => {
        const next = new Set(cur);
        if (v) next.add(k);
        else next.delete(k);
        return next;
    });
    const apply = async (keys: Set<Key>) => {
        if (!rec) return;
        setApplying(true);
        const toEnable: ProspectRule[] = [];
        const created: ProspectRule[] = [];
        let off = 0;
        try {
            for (const x of rec.turnOff) {
                const r = ruleOf(x.ruleId);
                if (!keys.has(`off:${x.ruleId}`) || !r) continue;
                if (!r.canControl) {
                    toast.error(`「${r.name}」은 ${r.enabledByName ?? "다른 사람"}님이 켠 규칙이라 끌 수 없어요.`);
                    continue;
                }
                await toggleProspectRule(r.id, false);
                off++;
            }
            for (const x of rec.turnOn) {
                const r = ruleOf(x.ruleId);
                if (keys.has(`on:${x.ruleId}`) && r) toEnable.push(r);
            }
            for (const [i, x] of rec.add.entries()) {
                if (!keys.has(`add:${i}`)) continue;
                created.push(await createProspectRule(workspaceId, x.rule));
            }
            if (off) toast.success(`${off}개 껐어요`);
            onApplied();
            onOpenChange(false);
            setRec(null);
            if (created.length) onCreated(created);
            if (toEnable.length) onRequestEnable(toEnable);
        } catch (e) {
            toast.error(e instanceof Error ? e.message : "적용하지 못했어요.");
            onApplied();
        } finally {
            setApplying(false);
        }
    };
    const all = new Set<Key>(rec ? [
        ...rec.turnOff.map((x) => `off:${x.ruleId}` as Key), ...rec.turnOn.map((x) => `on:${x.ruleId}` as Key), ...rec.add.map((_, i) => `add:${i}` as Key),
    ] : []);
    const empty = rec && !all.size;

    return (
        <Dialog open={open} onOpenChange={onOpenChange}>
            <DialogContent className="flex max-h-[90vh] flex-col gap-0 p-0 sm:max-w-3xl">
                <DialogHeader className="border-b border-border/40 px-6 py-4">
                    <DialogTitle>AI로 추천받기</DialogTitle>
                </DialogHeader>
                <div className="min-h-0 flex-1 space-y-5 overflow-y-auto scrollbar-thin px-6 py-5">
                    <div className="space-y-2">
                        <Textarea className="border-border/70" rows={3} value={prompt} onChange={(e) => setPrompt(e.target.value)}
                            placeholder="해보고 싶은 실험이 있으면 적어 주세요 (비워 두면 지금 결과를 보고 추천해요)" />
                        <div className="flex justify-end">
                            <Button onClick={() => void run()} disabled={busy}>
                                {busy ? <Loader2 className="h-4 w-4 animate-spin" /> : <Sparkles className="h-4 w-4" />}
                                {busy ? "추천 받는 중…" : rec ? "다시 추천받기" : "추천받기"}
                            </Button>
                        </div>
                    </div>

                    {empty && <p className="py-6 text-center text-sm text-muted-foreground">지금은 바꿀 것을 추천하지 않았어요.</p>}
                    {rec && rec.turnOff.length > 0 && (
                        <Section title="끄기">
                            {rec.turnOff.map((x) => {
                                const r = ruleOf(x.ruleId);
                                return r && <Item key={x.ruleId} checked={picked.has(`off:${x.ruleId}`)} onChange={(v) => toggle(`off:${x.ruleId}`, v)} title={r.name} reason={x.reason} />;
                            })}
                        </Section>
                    )}
                    {rec && rec.turnOn.length > 0 && (
                        <Section title="다시 켜기">
                            {rec.turnOn.map((x) => {
                                const r = ruleOf(x.ruleId);
                                return r && <Item key={x.ruleId} checked={picked.has(`on:${x.ruleId}`)} onChange={(v) => toggle(`on:${x.ruleId}`, v)} title={r.name} reason={x.reason} />;
                            })}
                        </Section>
                    )}
                    {rec && rec.add.length > 0 && (
                        <Section title="새로 추가">
                            {rec.add.map((x, i) => {
                                const text = definitionText(x.rule.definition, benefits);
                                return (
                                    <Item key={i} checked={picked.has(`add:${i}`)} onChange={(v) => toggle(`add:${i}`, v)} title={x.rule.name} reason={x.reason}
                                        action={<Button variant="ghost" className="text-muted-foreground" onClick={() => { onEdit(x.rule); toggle(`add:${i}`, false); }}>고쳐서 추가</Button>}>
                                        <p className="text-sm"><span className="text-muted-foreground">조건</span> {text.conditions}</p>
                                        <p className="text-sm"><span className="text-muted-foreground">할 일</span> {text.actions}</p>
                                        {x.rule.definition.actions.map((a, j) => a.type === "email" && (
                                            <div key={j} className="rounded-lg bg-muted/40 px-3 py-2 text-sm">
                                                <p className="font-medium">{a.subject}</p>
                                                <p className="mt-1 whitespace-pre-wrap text-muted-foreground">{a.body}</p>
                                            </div>
                                        ))}
                                        <PreviewLine preview={x.preview} />
                                    </Item>
                                );
                            })}
                        </Section>
                    )}
                    {rec?.unsupported.map((u, i) => (
                        <div key={i} className="rounded-lg bg-amber-50 px-3 py-2 text-sm dark:bg-amber-950/30">
                            <p>{u.text}</p>
                            <p className="text-xs text-muted-foreground">규칙으로 만들 수 없어요 · {u.reason}</p>
                        </div>
                    ))}
                </div>
                {rec && all.size > 0 && (
                    <DialogFooter className="border-t border-border/40 px-6 py-4">
                        <Button variant="outline" className="border-border/70" disabled={applying || !picked.size} onClick={() => void apply(picked)}>고른 것만 적용 ({picked.size})</Button>
                        <Button disabled={applying} onClick={() => void apply(all)}>모두 적용</Button>
                    </DialogFooter>
                )}
            </DialogContent>
        </Dialog>
    );
}

function Section({ title, children }: { title: string; children: React.ReactNode }) {
    return (
        <section className="space-y-2">
            <h3 className="text-sm font-semibold">{title}</h3>
            <div className="divide-y divide-border/40 rounded-lg border border-border/40">{children}</div>
        </section>
    );
}

function Item({ checked, onChange, title, reason, action, children }: { checked: boolean; onChange: (v: boolean) => void; title: string; reason: string; action?: React.ReactNode; children?: React.ReactNode }) {
    return (
        <div className="flex items-start gap-3 px-4 py-3">
            <Checkbox className="mt-0.5" checked={checked} onCheckedChange={(v) => onChange(v === true)} aria-label={`${title} 적용`} />
            <div className="min-w-0 flex-1 space-y-1.5">
                <div className="flex items-start justify-between gap-2">
                    <div>
                        <p className="font-medium">{title}</p>
                        {reason && <p className="text-sm text-muted-foreground">{reason}</p>}
                    </div>
                    {action}
                </div>
                {children}
            </div>
        </div>
    );
}
