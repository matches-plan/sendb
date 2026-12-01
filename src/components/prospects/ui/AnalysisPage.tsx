"use client";

import { Suspense, useState } from "react";
import { useSearchParams } from "next/navigation";
import { ChevronDown, Loader2, RotateCcw } from "lucide-react";
import { toast } from "sonner";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { cn } from "@/lib/utils";
import { useBenefitResults, useRuleResults } from "../hooks/useProspects";
import { refreshRuleReview, saveRuleNote } from "../api";
import type { ArmResult, RuleResultRow, Verdict } from "../types";
import { dateOnly, pct } from "../utils/format";
import { ProspectShell } from "./ProspectShell";

/** 판단까지 필요한 30일 지난 기업 수 (받은 곳·안 받은 곳 각각) — results.ts DECIDE_MIN_PER_ARM */
const NEED = 10;
const HYPOTHESIS: Record<Verdict, { label: string; tone: string }> = {
    effective: { label: "TRUE", tone: "border-emerald-300 text-emerald-700 dark:text-emerald-300" },
    ineffective: { label: "FALSE", tone: "border-rose-300 text-rose-700 dark:text-rose-300" },
    insufficient: { label: "보류", tone: "border-amber-300 text-amber-700 dark:text-amber-300" },
    testing: { label: "데이터 모으는 중", tone: "border-border text-muted-foreground" },
};

export function AnalysisPage() {
    return (
        <Suspense>
            <ProspectShell title="너처링성과분석">{(ws) => <Analysis key={ws} workspaceId={ws} />}</ProspectShell>
        </Suspense>
    );
}

function Analysis({ workspaceId }: { workspaceId: number }) {
    const { results, isLoading, error, mutate } = useRuleResults(workspaceId);
    const focus = Number(useSearchParams().get("rule")) || null;
    const [verdict, setVerdict] = useState<"all" | Verdict>("all");
    if (isLoading && !results) return <p className="text-sm text-muted-foreground">불러오는 중…</p>;
    if (error || !results) return <p className="text-sm text-destructive">분석을 불러오지 못했어요.</p>;
    const rows = results.filter((r) => r.started && (verdict === "all" || r.verdict === verdict));
    return (
        <div className="space-y-4">
            <div className="flex flex-wrap items-center justify-end gap-2">
                {verdict !== "all" && <Button variant="ghost" className="text-muted-foreground" onClick={() => setVerdict("all")}><RotateCcw className="h-3.5 w-3.5" />초기화</Button>}
                <Select value={verdict} onValueChange={(v) => setVerdict(v as "all" | Verdict)}>
                    <SelectTrigger aria-label="판단" className="w-40 border-border/70"><SelectValue /></SelectTrigger>
                    <SelectContent>
                        <SelectItem value="all">모든 판단</SelectItem>
                        {(Object.keys(HYPOTHESIS) as Verdict[]).map((v) => <SelectItem key={v} value={v}>{HYPOTHESIS[v].label}</SelectItem>)}
                    </SelectContent>
                </Select>
            </div>
            <div className="overflow-x-auto border-y bg-background">
                <table className="w-full min-w-[1040px] table-fixed border-collapse">
                    <colgroup>
                        <col /><col className="w-[120px]" /><col className="w-[120px]" /><col className="w-[120px]" /><col className="w-[110px]" /><col className="w-[84px]" /><col className="w-[110px]" /><col className="w-[120px]" />
                    </colgroup>
                    <thead>
                        <tr>
                            <th className={HEAD}>규칙</th><th className={HEAD}>시작</th><th className={cn(HEAD, "text-right")}>신청률 (30일)</th><th className={cn(HEAD, "text-right")}>재방문 (7일)</th>
                            <th className={cn(HEAD, "text-right")}>회신</th><th className={cn(HEAD, "text-right")}>수신거부</th><th className={cn(HEAD, "text-right")}>기업 수</th><th className={HEAD}>판단</th>
                        </tr>
                    </thead>
                    <tbody>
                        {rows.length === 0 ? <tr><td colSpan={8} className="py-10 text-center text-sm text-muted-foreground">켠 적 있는 규칙이 없어요.</td></tr>
                            : rows.map((r) => <RuleAnalysis key={r.id} r={r} defaultOpen={r.id === focus} onChanged={() => void mutate()} />)}
                    </tbody>
                </table>
            </div>
            <p className="text-xs text-muted-foreground">숫자는 받은 곳 / 일부러 안 보낸 곳 (전화 규칙은 통화된 곳 / 안 건 곳)</p>
            <BenefitEffects workspaceId={workspaceId} />
        </div>
    );
}

const HEAD = "border-b px-3 py-2 text-left text-xs font-medium text-muted-foreground";
const CELL = "px-3 py-2.5 text-sm";
const both = (treat: string, hold?: string) => <>{treat}{hold !== undefined && <span className="text-muted-foreground"> / {hold}</span>}</>;

function RuleAnalysis({ r, defaultOpen, onChanged }: { r: RuleResultRow; defaultOpen: boolean; onChanged: () => void }) {
    const [open, setOpen] = useState(defaultOpen);
    const h = HYPOTHESIS[r.verdict];
    return (
        <>
            <tr onClick={() => setOpen(!open)} className={cn("cursor-pointer border-b hover:bg-muted/40", open && "bg-muted/30")}>
                <td className={CELL}>
                    <div className="flex items-center gap-1.5">
                        <ChevronDown className={cn("h-4 w-4 shrink-0 text-muted-foreground transition-transform", !open && "-rotate-90")} />
                        <span className={cn("truncate font-medium", !r.enabled && "text-muted-foreground")}>{r.name}</span>
                    </div>
                    <p className="truncate pl-5.5 text-xs text-muted-foreground">
                        {r.builtin ? "7초 이상 머문 첫 방문 → AI가 쓴 방문 감사 메일" : `${r.text.conditions} → ${r.text.actions}`}
                    </p>
                </td>
                <td className={cn(CELL, "text-muted-foreground")}>{r.startedAt ? dateOnly(r.startedAt) : "-"}{!r.enabled && <span className="ml-1 text-xs">비활성</span>}</td>
                <td className={cn(CELL, "text-right tabular-nums")}>{both(r.treat.matured ? pct(r.treat.applied, r.treat.matured) : "-", r.hold.matured ? pct(r.hold.applied, r.hold.matured) : "-")}</td>
                <td className={cn(CELL, "text-right tabular-nums")}>{both(pct(r.treat.revisited, r.treat.total), pct(r.hold.revisited, r.hold.total))}</td>
                <td className={cn(CELL, "text-right tabular-nums")}>{both(pct(r.treat.replied, r.treat.total), pct(r.hold.replied, r.hold.total))}</td>
                <td className={cn(CELL, "text-right tabular-nums")}>{pct(r.treat.unsubscribed, r.treat.total)}</td>
                <td className={cn(CELL, "text-right tabular-nums")}>{both(`${r.treat.total}`, `${r.hold.total}`)}</td>
                <td className={CELL}><Badge variant="outline" className={cn("font-normal", h.tone)}>{h.label}</Badge></td>
            </tr>
            {open && (
                <tr className="border-b">
                    <td colSpan={8} className="bg-muted/20 px-3 py-4"><Detail r={r} onChanged={onChanged} /></td>
                </tr>
            )}
        </>
    );
}

function Detail({ r, onChanged }: { r: RuleResultRow; onChanged: () => void }) {
    const [note, setNote] = useState(r.note);
    const [reviewing, setReviewing] = useState(false);
    const saveNote = async () => {
        if (note === r.note) return;
        try {
            await saveRuleNote(r.id, note);
            onChanged();
        } catch (e) {
            toast.error(e instanceof Error ? e.message : "저장하지 못했어요.");
        }
    };
    const review = async () => {
        setReviewing(true);
        try {
            await refreshRuleReview(r.id);
            onChanged();
        } catch (e) {
            toast.error(e instanceof Error ? e.message : "AI가 판단하지 못했어요.");
        } finally {
            setReviewing(false);
        }
    };
    return (
        <div className="max-w-3xl space-y-5 pl-5.5">
            <div>
                <p className="text-xs text-muted-foreground">가설</p>
                <p className="mt-0.5 text-sm">{r.hypothesis || "적은 가설이 없어요."}</p>
            </div>

            {r.verdict === "testing" && <p className="text-xs text-muted-foreground"><Progress treat={r.treat} hold={r.hold} /></p>}

            <div className="space-y-1">
                <div className="flex items-center justify-between">
                    <p className="text-sm font-semibold">AI 판단</p>
                    {r.verdict !== "testing" && (
                        <Button variant="ghost" className="text-muted-foreground" onClick={() => void review()} disabled={reviewing}>
                            {reviewing && <Loader2 className="h-4 w-4 animate-spin" />}다시 판단
                        </Button>
                    )}
                </div>
                <p className="text-sm text-muted-foreground">
                    {r.aiReview ? r.aiReview.text : r.verdict === "testing" ? "데이터가 모이면 AI가 가설이 맞았는지 정리해요." : "아직 판단 글이 없어요."}
                </p>
            </div>

            <div className="space-y-1.5">
                <p className="text-sm font-semibold">분석 메모</p>
                <Textarea className="border-border/70" rows={3} value={note} placeholder="왜 이런 결과가 나왔는지, 다음에 바꿔 볼 점"
                    onChange={(e) => setNote(e.target.value)} onBlur={() => void saveNote()}
                    onKeyDown={(e) => { if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) { e.preventDefault(); void saveNote(); } }} />
                {r.noteAt && <p className="text-xs text-muted-foreground">{r.noteBy} · {dateOnly(r.noteAt)}</p>}
            </div>
        </div>
    );
}

function Progress({ treat, hold }: { treat: ArmResult; hold: ArmResult }) {
    return <>판단까지 받은 곳 {Math.min(treat.matured, NEED)}/{NEED}, 안 받은 곳 {Math.min(hold.matured, NEED)}/{NEED} (규칙에 걸리고 30일 지난 기업)</>;
}

/** 혜택 효과 — 혜택을 넣은 자동화 메일과 혜택 없는 자동화 메일을 받은 기업을 같은 지표로 */
function BenefitEffects({ workspaceId }: { workspaceId: number }) {
    const { benefits } = useBenefitResults(workspaceId);
    if (!benefits?.length) return null;
    return (
        <section className="space-y-2 pt-4">
            <h2 className="text-sm font-semibold">혜택 효과</h2>
            <div className="overflow-x-auto border-y bg-background">
                <table className="w-full min-w-[760px] table-fixed border-collapse">
                    <thead>
                        <tr>
                            <th className={HEAD}>혜택</th><th className={cn(HEAD, "text-right")}>받은 기업</th><th className={cn(HEAD, "text-right")}>열람</th>
                            <th className={cn(HEAD, "text-right")}>클릭</th><th className={cn(HEAD, "text-right")}>재방문 (7일)</th><th className={cn(HEAD, "text-right")}>신청 (30일)</th>
                        </tr>
                    </thead>
                    <tbody>
                        {benefits.map((b) => (
                            <tr key={b.benefit ?? "none"} className={cn("border-b last:border-b-0", b.benefit === null && "text-muted-foreground")}>
                                <td className={cn(CELL, "truncate")}>{b.benefit ?? "혜택 없는 자동화 메일"}</td>
                                <td className={cn(CELL, "text-right tabular-nums")}>{b.sent}곳</td>
                                <td className={cn(CELL, "text-right tabular-nums")}>{pct(b.opened, b.sent)}</td>
                                <td className={cn(CELL, "text-right tabular-nums")}>{pct(b.clicked, b.sent)}</td>
                                <td className={cn(CELL, "text-right tabular-nums")}>{pct(b.revisited, b.sent)}</td>
                                <td className={cn(CELL, "text-right tabular-nums")}>{b.matured ? `${pct(b.applied, b.matured)} (${b.matured}곳 중)` : "-"}</td>
                            </tr>
                        ))}
                    </tbody>
                </table>
            </div>
        </section>
    );
}
