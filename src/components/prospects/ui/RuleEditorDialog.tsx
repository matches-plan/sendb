"use client";

import { useEffect, useState } from "react";
import { Plus, X } from "lucide-react";
import { toast } from "sonner";
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Checkbox } from "@/components/ui/checkbox";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { MAIL_SOURCE_LABELS, definitionSchema, ruleInputSchema, type MailSource, type ProspectAction, type ProspectCondition } from "@/lib/prospects/rules";
import { createProspectRule, previewProspectRule, updateProspectRule } from "../api";
import type { ProspectBenefit, ProspectRule, ProspectRuleInput, RulePreview } from "../types";
import { PreviewLine } from "./PreviewLine";

const CONDITION_TYPES: [ProspectCondition["type"], string][] = [
    ["visits", "방문 횟수"],
    ["pageviews", "열어본 페이지 수"],
    ["page", "특정 페이지"],
    ["duration", "머문 시간"],
    ["inactive", "마지막 방문 후"],
    ["returned", "오랜만에 다시 옴"],
    ["opened", "메일 열람"],
    ["clicked", "메일 링크 클릭"],
    ["unopened", "자동화 메일 안 열어봄"],
];
const ACTION_TYPES: [ProspectAction["type"], string][] = [
    ["email", "템플릿 메일"],
    ["aiEmail", "AI 메일"],
    ["call", "전화하기"],
    ["notify", "구글 챗 알림"],
];
const newCondition = (type: ProspectCondition["type"]): ProspectCondition => {
    switch (type) {
        case "visits": return { type, min: 2 };
        case "pageviews": return { type, min: 5 };
        case "page": return { type, match: "", min: 1 };
        case "duration": return { type, minSeconds: 180 };
        case "inactive": return { type, minDays: 14 };
        case "returned": return { type, gapDays: 30, withinDays: 3 };
        case "opened": return { type, source: "auto", min: 1 };
        case "clicked": return { type, source: "auto", min: 1 };
        case "unopened": return { type, days: 3 };
    }
};
const newAction = (type: ProspectAction["type"]): ProspectAction => {
    switch (type) {
        case "email": return { type, format: "text", subject: "", body: "{{담당자}}님, 안녕하세요.\n\n" };
        case "aiEmail": return { type, prompt: "" };
        case "call": return { type, dueDays: 1, findPhone: true, script: "" };
        case "notify": return { type };
    }
};
export const EMPTY_RULE: ProspectRuleInput = {
    name: "", hypothesis: "", minGapDays: 7, includeExisting: false,
    definition: { match: "all", conditions: [{ type: "visits", min: 2 }], actions: [newAction("email")] },
};

export function RuleEditorDialog({ open, onOpenChange, workspaceId, ruleId, builtin, lockedBy, initial, hasResults, pages, benefits, onSaved, onCreated }: {
    open: boolean; onOpenChange: (open: boolean) => void; workspaceId: number; ruleId?: number; builtin?: boolean;
    /** 다른 사람이 켠 규칙 — 그 사람 이름 (아무것도 못 바꾼다) */
    lockedBy?: string | null;
    initial: ProspectRuleInput; hasResults?: boolean;
    pages?: { path: string; title: string }[]; benefits: ProspectBenefit[]; onSaved: () => void;
    /** 새 규칙은 꺼진 채로 추가된다 — 추가됐다는 안내를 띄운다 */
    onCreated?: (rule: ProspectRule) => void;
}) {
    return (
        <Dialog open={open} onOpenChange={onOpenChange}>
            <DialogContent className="flex max-h-[90vh] flex-col gap-0 p-0 sm:max-w-2xl">
                {open && <Editor key={ruleId ?? "new"} {...{ workspaceId, ruleId, builtin, lockedBy, initial, hasResults, pages, benefits }}
                    onDone={(created) => { onOpenChange(false); onSaved(); if (created) onCreated?.(created); }} onCancel={() => onOpenChange(false)} />}
            </DialogContent>
        </Dialog>
    );
}

function Editor({ workspaceId, ruleId, builtin, lockedBy, initial, hasResults, pages, benefits, onDone, onCancel }: {
    workspaceId: number; ruleId?: number; builtin?: boolean; lockedBy?: string | null; initial: ProspectRuleInput; hasResults?: boolean; pages?: { path: string; title: string }[];
    benefits: ProspectBenefit[]; onDone: (created: ProspectRule | null, enable: boolean) => void; onCancel: () => void;
}) {
    const [rule, setRule] = useState<ProspectRuleInput>(initial);
    const [gap, setGap] = useState(String(initial.minGapDays));
    const [busy, setBusy] = useState(false);
    const [preview, setPreview] = useState<RulePreview | null>(null);
    const d = rule.definition;
    const setDef = (patch: Partial<typeof d>) => setRule({ ...rule, definition: { ...d, ...patch } });
    const setCond = (i: number, c: ProspectCondition) => setDef({ conditions: d.conditions.map((x, j) => (j === i ? c : x)) });
    const setAct = (i: number, a: ProspectAction) => setDef({ actions: d.actions.map((x, j) => (j === i ? a : x)) });

    // 조건이 바뀌면 잠시 뒤 지금 맞는 기업 수를 다시 센다
    const conditionsKey = JSON.stringify({ match: d.match, conditions: d.conditions });
    useEffect(() => {
        if (builtin) return;
        const parsed = definitionSchema.safeParse({ ...(JSON.parse(conditionsKey) as object), actions: [{ type: "notify" }] });
        if (!parsed.success) return;
        let alive = true;
        const timer = setTimeout(() => {
            previewProspectRule(workspaceId, parsed.data).then((p) => { if (alive) setPreview(p); }).catch(() => {});
        }, 500);
        return () => { alive = false; clearTimeout(timer); };
    }, [conditionsKey, workspaceId, builtin]);

    const save = async (enable: boolean) => {
        const parsed = ruleInputSchema.safeParse({ ...rule, minGapDays: gap === "" ? undefined : gap });
        if (!parsed.success) {
            toast.error(issueText(parsed.error.issues[0]));
            return;
        }
        setBusy(true);
        try {
            if (ruleId) {
                await updateProspectRule(ruleId, parsed.data);
                toast.success("저장했어요.");
                onDone(null, false);
            } else {
                // 켜기는 확인 창을 거친다 — 먼저 꺼진 채로 저장
                const created = await createProspectRule(workspaceId, parsed.data);
                onDone(created, enable);
            }
        } catch (e) {
            toast.error(e instanceof Error ? e.message : "저장하지 못했어요.");
        } finally {
            setBusy(false);
        }
    };

    return (
        <>
            <DialogHeader className="border-b border-border/40 px-6 py-4">
                <DialogTitle>{ruleId ? "규칙 수정" : "새 규칙"}</DialogTitle>
            </DialogHeader>
            <div className="min-h-0 flex-1 space-y-6 overflow-y-auto scrollbar-thin px-6 py-5">
                <fieldset disabled={!!lockedBy} className="grid min-w-0 gap-3">
                    <label className="space-y-1.5">
                        <span className="block text-sm font-medium">규칙 이름</span>
                        <Input className="border-border/70" value={rule.name} onChange={(e) => setRule({ ...rule, name: e.target.value })} maxLength={100} />
                    </label>
                    <label className="space-y-1.5">
                        <span className="block text-sm font-medium">가설</span>
                        <Input className="border-border/70" value={rule.hypothesis} onChange={(e) => setRule({ ...rule, hypothesis: e.target.value })} maxLength={1000} />
                    </label>
                </fieldset>

                <fieldset disabled={builtin || !!lockedBy} className="min-w-0 space-y-6">
                        <section className="space-y-2">
                            <div className="flex items-center gap-2">
                                <h3 className="text-sm font-semibold">조건</h3>
                                <Select value={d.match} onValueChange={(v) => setDef({ match: v as "all" | "any" })}>
                                    <SelectTrigger aria-label="조건 묶기" className="h-7 w-auto border-none px-2 text-xs shadow-none hover:bg-accent"><SelectValue /></SelectTrigger>
                                    <SelectContent><SelectItem value="all">모두 맞으면</SelectItem><SelectItem value="any">하나라도 맞으면</SelectItem></SelectContent>
                                </Select>
                            </div>
                            {d.conditions.map((c, i) => (
                                <div key={i} className="flex flex-wrap items-center gap-2 rounded-lg bg-muted/40 p-2">
                                    <Select value={c.type} onValueChange={(v) => setCond(i, newCondition(v as ProspectCondition["type"]))}>
                                        <SelectTrigger aria-label="조건 종류" className="w-44 border-border/70 bg-background"><SelectValue /></SelectTrigger>
                                        <SelectContent>{CONDITION_TYPES.map(([v, l]) => <SelectItem key={v} value={v}>{l}</SelectItem>)}</SelectContent>
                                    </Select>
                                    <ConditionFields c={c} onChange={(x) => setCond(i, x)} pages={pages} />
                                    {d.conditions.length > 1 && (
                                        <Button variant="ghost" size="icon" className="ml-auto" aria-label="조건 빼기" onClick={() => setDef({ conditions: d.conditions.filter((_, j) => j !== i) })}><X className="h-4 w-4" /></Button>
                                    )}
                                </div>
                            ))}
                            {d.conditions.length < 10 && (
                                <Button variant="ghost" className="text-muted-foreground" onClick={() => setDef({ conditions: [...d.conditions, newCondition("visits")] })}><Plus className="h-4 w-4" />조건 추가</Button>
                            )}
                            {preview && <PreviewLine preview={preview} />}
                        </section>

                        <section className="space-y-2">
                            <h3 className="text-sm font-semibold">할 일</h3>
                            {d.actions.map((a, i) => (
                                <div key={i} className="space-y-2 rounded-lg bg-muted/40 p-2">
                                    <div className="flex items-center gap-2">
                                        <span className="w-5 text-center text-xs text-muted-foreground">{i + 1}</span>
                                        <Select value={a.type} onValueChange={(v) => setAct(i, newAction(v as ProspectAction["type"]))}>
                                            <SelectTrigger aria-label="할 일 종류" className="w-40 border-border/70 bg-background"><SelectValue /></SelectTrigger>
                                            <SelectContent>{ACTION_TYPES.map(([v, l]) => <SelectItem key={v} value={v}>{l}</SelectItem>)}</SelectContent>
                                        </Select>
                                        {a.type === "call" && (
                                            <span className="flex items-center gap-1.5 text-sm">
                                                <Num value={a.dueDays} min={0} onChange={(n) => setAct(i, { ...a, dueDays: n })} />영업일 안에
                                            </span>
                                        )}
                                        {(a.type === "email" || a.type === "aiEmail") && (
                                            <Select value={a.benefitId ?? "none"} onValueChange={(v) => setAct(i, { ...a, benefitId: v === "none" ? undefined : v })}>
                                                <SelectTrigger aria-label="혜택" className="w-56 border-border/70 bg-background"><SelectValue /></SelectTrigger>
                                                <SelectContent>
                                                    <SelectItem value="none">혜택 없음</SelectItem>
                                                    {benefits.map((b) => <SelectItem key={b.id} value={b.id}>{b.text}</SelectItem>)}
                                                </SelectContent>
                                            </Select>
                                        )}
                                        {d.actions.length > 1 && (
                                            <Button variant="ghost" size="icon" className="ml-auto" aria-label="할 일 빼기" onClick={() => setDef({ actions: d.actions.filter((_, j) => j !== i) })}><X className="h-4 w-4" /></Button>
                                        )}
                                    </div>
                                    {a.type === "email" && (
                                        <div className="space-y-2 pl-7">
                                            <Tabs value={a.format} onValueChange={(v) => setAct(i, { ...a, format: v as "text" | "html" })}>
                                                <TabsList className="[&>button]:flex-none"><TabsTrigger value="text">텍스트</TabsTrigger><TabsTrigger value="html">HTML</TabsTrigger></TabsList>
                                            </Tabs>
                                            <Input className="border-border/70 bg-background" placeholder="제목" value={a.subject} onChange={(e) => setAct(i, { ...a, subject: e.target.value })} />
                                            {a.format === "html" ? (
                                                <div className="grid gap-2 lg:grid-cols-2">
                                                    <Textarea className="border-border/70 bg-background font-mono text-xs" rows={12} value={a.body} placeholder="<p>{{담당자}}님, 안녕하세요.</p>"
                                                        onChange={(e) => setAct(i, { ...a, body: e.target.value })} />
                                                    <iframe title="HTML 미리보기" sandbox="" className="h-full min-h-60 w-full rounded-md border border-border/70 bg-white" srcDoc={a.body} />
                                                </div>
                                            ) : (
                                                <Textarea className="border-border/70 bg-background" rows={6} value={a.body} onChange={(e) => setAct(i, { ...a, body: e.target.value })} />
                                            )}
                                            <p className="text-xs text-muted-foreground">{"{{회사}} {{담당자}}"}{a.benefitId ? " {{혜택}}" : ""}</p>
                                        </div>
                                    )}
                                    {a.type === "aiEmail" && (
                                        <div className="pl-7">
                                            <Textarea className="border-border/70 bg-background" rows={4} value={a.prompt} onChange={(e) => setAct(i, { ...a, prompt: e.target.value })}
                                                placeholder="예: 본 페이지에 맞춰 비슷한 고객 사례 하나를 짧게 소개하고, 편한 시간에 통화할 수 있는지 물어봐 줘" />
                                        </div>
                                    )}
                                    {a.type === "call" && (
                                        <div className="space-y-2 pl-7">
                                            <label className="flex cursor-pointer items-center gap-2 text-sm">
                                                <Checkbox checked={a.findPhone} onCheckedChange={(v) => setAct(i, { ...a, findPhone: v === true })} />
                                                번호가 없으면 AI로 찾기
                                            </label>
                                            <Textarea className="border-border/70 bg-background" rows={5} value={a.script} onChange={(e) => setAct(i, { ...a, script: e.target.value })}
                                                placeholder="통화 스크립트 — 첫 인사, 물어볼 것, 예상 답변에 대한 대응" />
                                            <p className="text-xs text-muted-foreground">{"{{회사}} {{담당자}}"}</p>
                                        </div>
                                    )}
                                </div>
                            ))}
                            {d.actions.length < 5 && (
                                <Button variant="ghost" className="text-muted-foreground" onClick={() => setDef({ actions: [...d.actions, newAction("email")] })}><Plus className="h-4 w-4" />할 일 추가</Button>
                            )}
                        </section>

{!builtin && (
                        <section className="flex items-center gap-2 text-sm">
                            <span className="font-semibold">마지막 자동화 메일 후</span>
                            <Input type="number" min={0} max={365} className="w-20 border-border/70" value={gap} onChange={(e) => setGap(e.target.value)} aria-label="마지막 자동화 메일 후 기다릴 날" required />
                            <span>일 지나면 실행</span>
                        </section>
                        )}
                        {!builtin && (
                            <label className="flex cursor-pointer items-center gap-2 text-sm">
                                <Checkbox checked={rule.includeExisting} onCheckedChange={(v) => setRule({ ...rule, includeExisting: v === true })} />
                                켜자마자 지금 조건에 맞는 {preview ? `${preview.open.toLocaleString()}곳` : "기업"}에도 보내기
                            </label>
                        )}
                        {ruleId && hasResults && !builtin && <p className="text-xs text-muted-foreground">결과가 있는 규칙은 조건·할 일·간격을 바꾸면 새 규칙으로 저장되고, 지금 규칙은 분석에 따로 남아요.</p>}
                </fieldset>
            </div>
            <DialogFooter className="items-center border-t border-border/40 px-6 py-4">
                {lockedBy ? (
                    <>
                        <p className="mr-auto text-sm text-muted-foreground">{lockedBy}님이 켠 규칙이라 바꿀 수 없어요.</p>
                        <Button variant="outline" className="border-border/70" onClick={onCancel}>닫기</Button>
                    </>
                ) : <>
                <Button variant="outline" className="border-border/70" onClick={onCancel}>취소</Button>
                <Button disabled={busy} onClick={() => void save(false)}>{ruleId ? "저장" : "추가"}</Button>
                </>}
            </DialogFooter>
        </>
    );
}

function SourcePick({ value, onChange }: { value: MailSource; onChange: (v: MailSource) => void }) {
    return (
        <Select value={value} onValueChange={(v) => onChange(v as MailSource)}>
            <SelectTrigger aria-label="어떤 메일" className="w-32 border-border/70 bg-background"><SelectValue /></SelectTrigger>
            <SelectContent>{Object.entries(MAIL_SOURCE_LABELS).map(([k, l]) => <SelectItem key={k} value={k}>{l}</SelectItem>)}</SelectContent>
        </Select>
    );
}

function ConditionFields({ c, onChange, pages }: { c: ProspectCondition; onChange: (c: ProspectCondition) => void; pages?: { path: string; title: string }[] }) {
    switch (c.type) {
        case "visits":
            return <span className="flex items-center gap-1.5 text-sm"><Num value={c.min} min={1} onChange={(min) => onChange({ ...c, min })} />회 이상</span>;
        case "pageviews":
            return <span className="flex items-center gap-1.5 text-sm"><Num value={c.min} min={1} onChange={(min) => onChange({ ...c, min })} />개 이상 열어봄</span>;
        case "page":
            return (
                <span className="flex flex-wrap items-center gap-1.5 text-sm">
                    <Input list="prospect-pages" className="w-48 border-border/70 bg-background" placeholder="주소·제목 단어" value={c.match} onChange={(e) => onChange({ ...c, match: e.target.value })} />
                    <datalist id="prospect-pages">{pages?.slice(0, 40).map((p) => <option key={p.path} value={p.path}>{p.title}</option>)}</datalist>
                    페이지를<Num value={c.min} min={1} onChange={(min) => onChange({ ...c, min })} />번 이상
                </span>
            );
        case "duration":
            return <DurationField seconds={c.minSeconds} onChange={(minSeconds) => onChange({ ...c, minSeconds })} />;
        case "inactive":
            return <span className="flex items-center gap-1.5 text-sm"><Num value={c.minDays} min={1} onChange={(minDays) => onChange({ ...c, minDays })} />일 지남</span>;
        case "returned":
            return (
                <span className="flex items-center gap-1.5 text-sm">
                    <Num value={c.gapDays} min={1} onChange={(gapDays) => onChange({ ...c, gapDays })} />일 이상 안 오다
                    <Num value={c.withinDays} min={1} onChange={(withinDays) => onChange({ ...c, withinDays })} />일 안에 다시 옴
                </span>
            );
        case "opened":
            return (
                <span className="flex items-center gap-1.5 text-sm">
                    <SourcePick value={c.source} onChange={(source) => onChange({ ...c, source })} />
                    <Num value={c.min} min={1} onChange={(min) => onChange({ ...c, min })} />번 이상 열어봄
                </span>
            );
        case "clicked":
            return (
                <span className="flex items-center gap-1.5 text-sm">
                    <SourcePick value={c.source} onChange={(source) => onChange({ ...c, source })} />
                    링크를<Num value={c.min} min={1} onChange={(min) => onChange({ ...c, min })} />번 이상 누름
                </span>
            );
        case "unopened":
            return <span className="flex items-center gap-1.5 text-sm">받고<Num value={c.days} min={1} onChange={(days) => onChange({ ...c, days })} />일 동안 안 열어봄</span>;
    }
}

function DurationField({ seconds, onChange }: { seconds: number; onChange: (s: number) => void }) {
    const [unit, setUnit] = useState<"s" | "m">(seconds % 60 === 0 ? "m" : "s");
    const size = unit === "m" ? 60 : 1;
    return (
        <span className="flex items-center gap-1.5 text-sm">
            <Num value={Math.round(seconds / size)} min={1} onChange={(n) => onChange(n * size)} />
            <Select value={unit} onValueChange={(v) => { const u = v as "s" | "m"; setUnit(u); onChange(Math.max(1, Math.round(seconds / size)) * (u === "m" ? 60 : 1)); }}>
                <SelectTrigger aria-label="단위" className="w-20 border-border/70 bg-background"><SelectValue /></SelectTrigger>
                <SelectContent><SelectItem value="s">초</SelectItem><SelectItem value="m">분</SelectItem></SelectContent>
            </Select>
            이상
        </span>
    );
}

function Num({ value, min, onChange }: { value: number; min: number; onChange: (n: number) => void }) {
    return <Input type="number" min={min} className="w-20 border-border/70 bg-background" value={value} onChange={(e) => onChange(Math.max(min, Number(e.target.value) || min))} />;
}

function issueText(issue: { path: PropertyKey[]; message: string } | undefined) {
    if (!issue) return "입력값을 확인해 주세요.";
    const path = issue.path.join(".");
    if (path === "name") return "규칙 이름을 넣어 주세요.";
    if (path === "minGapDays") return "마지막 자동화 메일 후 며칠을 기다릴지 정해 주세요.";
    if (path.includes("subject")) return "메일 제목을 넣어 주세요.";
    if (path.includes("body")) return "메일 본문을 넣어 주세요.";
    if (path.includes("match")) return "페이지 단어를 넣어 주세요.";
    return issue.message;
}
