"use client";

import { Suspense, useState } from "react";
import Link from "next/link";
import { DndContext, PointerSensor, closestCenter, useSensor, useSensors, type DragEndEvent } from "@dnd-kit/core";
import { SortableContext, arrayMove, useSortable, verticalListSortingStrategy } from "@dnd-kit/sortable";
import { CSS } from "@dnd-kit/utilities";
import { ChartNoAxesColumn, GripVertical, MoreHorizontal, Plus, Sparkles, X } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Switch } from "@/components/ui/switch";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { AlertDialog, AlertDialogAction, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle, useAsyncConfirm } from "@/components/ui/alert-dialog";
import { SettingsSection } from "@/components/inbox/ui/SettingsSection";
import { VERDICT_LABELS, definitionText } from "@/lib/prospects/rules";
import { cn } from "@/lib/utils";
import { useProspectPages, useProspectRules } from "../hooks/useProspects";
import { deleteProspectRule, reorderProspectRules, saveProspectSettings, toggleProspectRule } from "../api";
import type { ProspectBenefit, ProspectRule, ProspectRuleInput } from "../types";
import { ProspectShell } from "./ProspectShell";
import { EMPTY_RULE, RuleEditorDialog } from "./RuleEditorDialog";
import { RecommendDialog } from "./RecommendDialog";
import { useEnableConfirm } from "./useEnableConfirm";

type Editing = { rule: ProspectRule } | { draft: ProspectRuleInput } | null;
const DECIDED = new Set(["effective", "ineffective", "insufficient"]);

export function AutomationPage() {
    const [editing, setEditing] = useState<Editing>(null);
    const [recommending, setRecommending] = useState(false);
    return (
        <Suspense>
            <ProspectShell
                title="잠재리드 자동화"
                right={() => (
                    <div className="flex gap-2">
                        <Button variant="outline" className="border-border/70" onClick={() => setRecommending(true)}><Sparkles className="h-4 w-4" />AI로 추천받기</Button>
                        <Button onClick={() => setEditing({ draft: EMPTY_RULE })}><Plus className="h-4 w-4" />새 규칙</Button>
                    </div>
                )}
            >
                {(ws) => <Automation key={ws} workspaceId={ws} editing={editing} setEditing={setEditing} recommending={recommending} setRecommending={setRecommending} />}
            </ProspectShell>
        </Suspense>
    );
}

const inputOf = (r: ProspectRule): ProspectRuleInput => ({ name: r.name, hypothesis: r.hypothesis, definition: r.definition, minGapDays: r.minGapDays, includeExisting: r.includeExisting });

function Automation({ workspaceId, editing, setEditing, recommending, setRecommending }: {
    workspaceId: number; editing: Editing; setEditing: (e: Editing) => void; recommending: boolean; setRecommending: (v: boolean) => void;
}) {
    const { rules, settings, visitAckSample, isLoading, error, mutate } = useProspectRules(workspaceId);
    const pages = useProspectPages(workspaceId);
    const { confirm, confirmationDialog } = useAsyncConfirm();
    const enabling = useEnableConfirm(workspaceId, settings?.benefits ?? [], () => void mutate());
    const [blocked, setBlocked] = useState<ProspectRule | null>(null);
    const [added, setAdded] = useState<number[]>([]);
    const sensors = useSensors(useSensor(PointerSensor, { activationConstraint: { distance: 4 } }));

    if (isLoading && !rules) return <p className="text-sm text-muted-foreground">불러오는 중…</p>;
    if (error || !rules || !settings) return <p className="text-sm text-destructive">규칙을 불러오지 못했어요.</p>;

    const turnOff = (rule: ProspectRule) => {
        if (!rule.canControl) return setBlocked(rule);
        confirm({
            title: `「${rule.name}」 규칙을 끌까요?`,
            description: "끄면 이 규칙에 새로 걸리는 기업이 없어요. 지금까지 결과는 분석에 남아요.",
            confirmLabel: "끄기",
            onConfirm: async () => {
                await toggleProspectRule(rule.id, false);
                await mutate();
            },
        });
    };
    const onDragEnd = async ({ active, over }: DragEndEvent) => {
        if (!over || active.id === over.id) return;
        const ids = arrayMove(rules.map((r) => r.id), rules.findIndex((r) => r.id === active.id), rules.findIndex((r) => r.id === over.id));
        await mutate((cur) => cur && { ...cur, data: { ...cur.data, rules: ids.map((id) => cur.data.rules.find((r) => r.id === id)!) } }, { revalidate: false });
        try {
            await reorderProspectRules(workspaceId, ids);
        } catch (e) {
            toast.error(e instanceof Error ? e.message : "순서를 저장하지 못했어요.");
        }
        await mutate();
    };
    const remove = (rule: ProspectRule) => confirm({
        title: `「${rule.name}」 규칙을 지울까요?`,
        description: rule.startedAt ? "지금까지의 결과도 분석에서 사라져요." : "",
        confirmLabel: "삭제",
        confirmVariant: "destructive",
        onConfirm: async () => {
            await deleteProspectRule(rule.id);
            await mutate();
        },
    });
    // 기존 방문 감사 메일 규칙은 최근에 나간 메일을 예시로 채워 다른 규칙과 같은 창으로 보여 준다
    const editingRule = editing && "rule" in editing ? editing.rule : null;
    const editingInput = !editing ? EMPTY_RULE : "draft" in editing ? editing.draft : (() => {
        const input = inputOf(editing.rule);
        if (!editing.rule.builtin || !visitAckSample) return input;
        return { ...input, definition: { ...input.definition, actions: [{ type: "email" as const, format: "text" as const, subject: visitAckSample.subject, body: visitAckSample.body }] } };
    })();
    const addedRules = added.map((id) => ({ rule: rules.find((r) => r.id === id), no: rules.findIndex((r) => r.id === id) + 1 })).filter((x) => x.rule);

    return (
        <div className="space-y-8">
            <SettingsSection title="규칙">
                {rules.length === 0 ? <p className="text-sm text-muted-foreground">아직 규칙이 없어요.</p> : (
                    <DndContext sensors={sensors} collisionDetection={closestCenter} onDragEnd={(e) => void onDragEnd(e)}>
                        <SortableContext items={rules.map((r) => r.id)} strategy={verticalListSortingStrategy}>
                            <ul className="space-y-2">
                                {rules.map((rule, i) => (
                                    <RuleCard key={rule.id} rule={rule} index={i} workspaceId={workspaceId} benefits={settings.benefits}
                                        onToggle={(v) => (v ? enabling.requestEnable([rule]) : turnOff(rule))} onEdit={() => setEditing({ rule })} onDelete={() => remove(rule)} />
                                ))}
                            </ul>
                        </SortableContext>
                    </DndContext>
                )}
            </SettingsSection>
            <Benefits key={JSON.stringify(settings.benefits)} workspaceId={workspaceId} benefits={settings.benefits} rules={rules} onSaved={() => void mutate()} />
            <RuleEditorDialog
                open={editing !== null}
                onOpenChange={(o) => { if (!o) setEditing(null); }}
                workspaceId={workspaceId}
                ruleId={editingRule?.id}
                builtin={!!editingRule?.builtin}
                lockedBy={editingRule && !editingRule.canControl ? editingRule.enabledByName ?? "다른 사람" : null}
                hasResults={!!editingRule?.startedAt}
                initial={editingInput}
                pages={pages}
                benefits={settings.benefits}
                onSaved={() => void mutate()}
                onCreated={(rule) => setAdded([rule.id])}
            />
            <RecommendDialog
                open={recommending}
                onOpenChange={setRecommending}
                workspaceId={workspaceId}
                rules={rules}
                benefits={settings.benefits}
                onApplied={() => void mutate()}
                onEdit={(draft) => setEditing({ draft })}
                onRequestEnable={(next) => enabling.requestEnable(next)}
                onCreated={(next) => setAdded(next.map((r) => r.id))}
            />
            <AlertDialog open={addedRules.length > 0} onOpenChange={(o) => { if (!o) setAdded([]); }}>
                <AlertDialogContent>
                    <AlertDialogHeader>
                        <AlertDialogTitle>자동화 규칙이 추가됐어요</AlertDialogTitle>
                        <AlertDialogDescription asChild>
                            <div className="space-y-1.5">
                                <ul className="space-y-1 text-foreground">
                                    {addedRules.map(({ rule, no }) => <li key={rule!.id} className="rounded-md bg-muted/50 px-2.5 py-1.5 text-sm">{no}번 「{rule!.name}」</li>)}
                                </ul>
                                <p>꺼진 채로 추가했어요. 내용을 확인하고 고친 다음 켜 주세요.</p>
                            </div>
                        </AlertDialogDescription>
                    </AlertDialogHeader>
                    <AlertDialogFooter><AlertDialogAction>확인</AlertDialogAction></AlertDialogFooter>
                </AlertDialogContent>
            </AlertDialog>
            <AlertDialog open={blocked !== null} onOpenChange={(o) => { if (!o) setBlocked(null); }}>
                <AlertDialogContent>
                    <AlertDialogHeader>
                        <AlertDialogTitle>끌 수 없는 규칙이에요</AlertDialogTitle>
                        <AlertDialogDescription>
                            「{blocked?.name}」은 {blocked?.enabledByName ?? "다른 사람"}님이 켠 규칙이에요. {blocked?.enabledByName ?? "켠 사람"}님에게 꺼 달라고 요청해 주세요.
                        </AlertDialogDescription>
                    </AlertDialogHeader>
                    <AlertDialogFooter><AlertDialogAction>확인</AlertDialogAction></AlertDialogFooter>
                </AlertDialogContent>
            </AlertDialog>
            {enabling.dialog}
            {confirmationDialog}
        </div>
    );
}

function RuleCard({ rule, index, workspaceId, benefits, onToggle, onEdit, onDelete }: {
    rule: ProspectRule; index: number; workspaceId: number; benefits: ProspectBenefit[]; onToggle: (v: boolean) => void; onEdit: () => void; onDelete: () => void;
}) {
    const { attributes, listeners, setNodeRef, transform, transition, isDragging } = useSortable({ id: rule.id });
    const text = definitionText(rule.definition, benefits);
    const decided = !!rule.startedAt && DECIDED.has(rule.verdict);
    return (
        <li ref={setNodeRef} style={{ transform: CSS.Translate.toString(transform), transition }}
            className={cn("flex items-start gap-3 rounded-lg border border-border/40 bg-background p-4", isDragging && "z-10 opacity-80", !rule.enabled && "bg-muted/30")}>
            <button type="button" className="mt-0.5 cursor-grab text-muted-foreground" aria-label="순서 바꾸기" {...attributes} {...listeners}><GripVertical className="h-4 w-4" /></button>
            <span className="mt-0.5 w-4 text-center text-xs text-muted-foreground">{index + 1}</span>
            <button type="button" className="min-w-0 flex-1 text-left" onClick={onEdit}>
                <div className="flex flex-wrap items-center gap-2">
                    <p className={cn("font-medium", !rule.enabled && "text-muted-foreground")}>{rule.name}</p>
                </div>
                {rule.hypothesis && <p className="mt-0.5 text-sm text-muted-foreground">{rule.hypothesis}</p>}
                <p className="mt-2 text-sm"><span className="text-muted-foreground">조건</span> {text.conditions}</p>
                <p className="text-sm"><span className="text-muted-foreground">할 일</span> {rule.builtin ? "AI가 쓴 감사 메일" : text.actions}</p>
                <p className="mt-1 text-xs text-muted-foreground">
                    {[
                        !rule.builtin && `마지막 자동화 메일 후 ${rule.minGapDays}일`,
                        `비교군 ${rule.holdoutPct}%`,
                        rule.includeExisting && !rule.builtin && "켜자마자 지금 맞는 기업에도 보내기",
                        rule.enabled && rule.enabledByName && `${rule.enabledByName}님이 켬`,
                    ].filter(Boolean).join(" · ")}
                </p>
            </button>
            {decided && (
                <Link href={`/leadgen/prospects/analysis?ws=${workspaceId}&rule=${rule.id}`} className="mt-0.5 flex shrink-0 items-center gap-1 rounded-md bg-primary/10 px-2 py-1 text-xs font-medium text-primary hover:bg-primary/15">
                    <ChartNoAxesColumn className="h-3.5 w-3.5" />결과 나옴 · {VERDICT_LABELS[rule.verdict]}
                </Link>
            )}
            <Switch checked={rule.enabled} onCheckedChange={onToggle} aria-label={`${rule.name} 켜기`} />
            <DropdownMenu>
                <DropdownMenuTrigger asChild><Button variant="ghost" size="icon" aria-label="규칙 메뉴"><MoreHorizontal className="h-4 w-4" /></Button></DropdownMenuTrigger>
                <DropdownMenuContent align="end">
                    <DropdownMenuItem onSelect={onEdit}>{rule.canControl ? "수정" : "보기"}</DropdownMenuItem>
                    {!rule.builtin && rule.canControl && <DropdownMenuItem variant="destructive" onSelect={onDelete}>삭제</DropdownMenuItem>}
                </DropdownMenuContent>
            </DropdownMenu>
        </li>
    );
}

/** 혜택 목록 — 메일에 {{혜택}}으로 넣고, 받은 기업이 신청하면 리드관리 이벤트 칸에 적힌다 */
function Benefits({ workspaceId, benefits, rules, onSaved }: { workspaceId: number; benefits: ProspectBenefit[]; rules: ProspectRule[]; onSaved: () => void }) {
    const [items, setItems] = useState(benefits);
    const [adding, setAdding] = useState(false);
    const [draft, setDraft] = useState("");
    const [busy, setBusy] = useState(false);
    const usedBy = (id: string) => rules.filter((r) => r.definition.actions.some((a) => (a.type === "email" || a.type === "aiEmail") && a.benefitId === id));
    const save = async (next: ProspectBenefit[]) => {
        setBusy(true);
        try {
            await saveProspectSettings(workspaceId, { benefits: next });
            setItems(next);
            onSaved();
        } catch (e) {
            toast.error(e instanceof Error ? e.message : "저장하지 못했어요.");
        } finally {
            setBusy(false);
        }
    };
    const add = () => {
        const text = draft.trim();
        if (!text) return;
        setDraft("");
        setAdding(false);
        void save([...items, { id: Math.random().toString(36).slice(2, 10), text }]);
    };
    const [blocked, setBlocked] = useState<{ benefit: ProspectBenefit; rules: ProspectRule[] } | null>(null);
    // 규칙에 연결된 혜택은 지우지 않는다 — 그 규칙에서 연결을 먼저 빼게 알린다
    const remove = (b: ProspectBenefit) => {
        const used = usedBy(b.id);
        if (used.length) return setBlocked({ benefit: b, rules: used });
        void save(items.filter((x) => x.id !== b.id));
    };
    const input = (
        <div className="flex gap-2">
            <Input autoFocus className="border-border/70" placeholder="예: 첫 달 20% 할인 (11월 30일까지)" value={draft} maxLength={200}
                onChange={(e) => setDraft(e.target.value)}
                onKeyDown={(e) => { if (e.key === "Enter" && !e.nativeEvent.isComposing) add(); if (e.key === "Escape") setAdding(false); }} />
            <Button disabled={busy || !draft.trim()} onClick={add}>추가</Button>
            <Button variant="outline" className="border-border/70" onClick={() => { setAdding(false); setDraft(""); }}>취소</Button>
        </div>
    );
    return (
        <SettingsSection title="혜택" action={items.length > 0 && !adding && <Button variant="outline" className="border-border/70" onClick={() => setAdding(true)}><Plus className="h-4 w-4" />혜택 추가</Button>}>
            {items.length === 0 && !adding ? (
                <button type="button" onClick={() => setAdding(true)}
                    className="flex w-full flex-col items-center gap-1.5 rounded-lg border border-dashed border-border py-8 text-sm text-muted-foreground hover:bg-muted/40">
                    <Plus className="h-5 w-5" />
                    등록된 혜택이 없어요
                </button>
            ) : (
                <div className="space-y-3">
                    {items.length > 0 && (
                        <div className="rounded-lg border border-border/40">
                            <Table>
                                <TableHeader>
                                    <TableRow>
                                        <TableHead>혜택 이름</TableHead>
                                        <TableHead className="w-32 text-right">사용된 규칙 수</TableHead>
                                        <TableHead className="w-14" />
                                    </TableRow>
                                </TableHeader>
                                <TableBody>
                                    {items.map((b) => {
                                        const used = usedBy(b.id);
                                        return (
                                            <TableRow key={b.id}>
                                                <TableCell>{b.text}</TableCell>
                                                <TableCell className="text-right tabular-nums" title={used.map((r) => r.name).join(", ")}>{used.length}</TableCell>
                                                <TableCell className="text-right">
                                                    <Button variant="ghost" size="icon" aria-label={`${b.text} 지우기`} disabled={busy} onClick={() => remove(b)}><X className="h-4 w-4" /></Button>
                                                </TableCell>
                                            </TableRow>
                                        );
                                    })}
                                </TableBody>
                            </Table>
                        </div>
                    )}
                    {adding && input}
                </div>
            )}
            <AlertDialog open={blocked !== null} onOpenChange={(o) => { if (!o) setBlocked(null); }}>
                <AlertDialogContent>
                    <AlertDialogHeader>
                        <AlertDialogTitle>지울 수 없는 혜택이에요</AlertDialogTitle>
                        <AlertDialogDescription>
                            「{blocked?.benefit.text}」은 {blocked?.rules.map((r) => `「${r.name}」`).join(", ")} 규칙에서 쓰고 있어요. 그 규칙에서 혜택 연결을 먼저 빼 주세요.
                        </AlertDialogDescription>
                    </AlertDialogHeader>
                    <AlertDialogFooter><AlertDialogAction>확인</AlertDialogAction></AlertDialogFooter>
                </AlertDialogContent>
            </AlertDialog>
        </SettingsSection>
    );
}
