"use client";

import { useState } from "react";
import Link from "next/link";
import { Activity, ChevronRight, ExternalLink, Eye, Loader2, Plus, Search, Trash2, X } from "lucide-react";
import { format } from "date-fns";
import { ko } from "date-fns/locale";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Input } from "@/components/ui/input";
import { ScrollArea } from "@/components/ui/scroll-area";
import { DatePicker } from "@/components/ui/date-picker";
import { Calendar } from "@/components/ui/calendar";
import { Checkbox } from "@/components/ui/checkbox";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { AsyncAlertDialog } from "@/components/ui/alert-dialog";
import { cn } from "@/lib/utils";
import { CALL_RESULTS, actionText, conditionText } from "@/lib/prospects/rules";
import { LeadCommentComposer, LeadCommentList } from "@/components/leads/ui/LeadComments";
import { InflowMailColumn } from "@/components/leads/ui/InflowMailColumn";
import { useProspectDetail, useProspectRules } from "../hooks/useProspects";
import { addProspectCall, findProspectPhone, moveProspectToLead, saveProspectState, updateProspectCall } from "../api";
import type { ProspectCall, ProspectDetailData } from "../types";
import { CompleteCallDialog } from "./CompleteCallDialog";
import { dateOnly, dateTime, dday, dueOfDay, duration, kstDay, pathOf } from "../utils/format";

/** 오른쪽 절반에 여는 것 — 자동화 실행 로그의 규칙 설정 또는 받은 메일 */
type Side = { kind: "rule"; ruleId: number; name: string } | { kind: "mail"; logId: number } | null;

/** 잠재리드 한 기업 — 리드관리 상세와 같은 너비의 오른쪽 패널. 규칙·메일을 누르면 반반으로 나눠 오른쪽에 연다 */
export function ProspectDetailSheet({ workspaceId, recordId, onClose, onChanged }: { workspaceId: number; recordId: number | null; onClose: () => void; onChanged: () => void }) {
    if (recordId === null) return null;
    return <Panel key={recordId} workspaceId={workspaceId} recordId={recordId} onClose={onClose} onChanged={onChanged} />;
}

function Panel({ workspaceId, recordId, onClose, onChanged }: { workspaceId: number; recordId: number; onClose: () => void; onChanged: () => void }) {
    const { data, isLoading, error, mutate } = useProspectDetail(workspaceId, recordId);
    const [side, setSide] = useState<Side>(null);
    const saved = () => { void mutate(); onChanged(); };
    return (
        <>
            <div className="fixed inset-0 z-40 bg-black/40" onClick={onClose} />
            <div className={cn("fixed z-50 flex bg-background shadow-2xl", side ? "inset-0" : "inset-y-0 right-0 w-[46%] min-w-[520px] max-w-[760px] border-l")}>
                <div className={cn("flex min-w-0 flex-1 flex-col", side && "border-r")}>
                    <div className="flex h-14 shrink-0 items-center justify-between border-b px-2">
                        <Button variant="ghost" size="icon" className="size-8" onClick={onClose} aria-label="닫기">
                            <X className="h-4 w-4" />
                        </Button>
                        {data && <AddLead data={data} workspaceId={workspaceId} recordId={recordId} onAdded={saved} />}
                    </div>
                    <ScrollArea className="min-h-0 flex-1">
                        <div className="mx-auto max-w-3xl space-y-6 p-6">
                            {isLoading && !data ? <p className="text-sm text-muted-foreground">불러오는 중…</p>
                                : error || !data ? <p className="text-sm text-destructive">기업 정보를 불러오지 못했어요.</p>
                                : <Detail data={data} workspaceId={workspaceId} recordId={recordId} side={side} onSide={setSide} onSaved={saved} />}
                        </div>
                    </ScrollArea>
                    {data && (
                        <div className="border-t p-3">
                            <div className="mx-auto max-w-3xl"><LeadCommentComposer recordId={recordId} /></div>
                        </div>
                    )}
                </div>
                {side?.kind === "mail" && <InflowMailColumn key={side.logId} logId={side.logId} title="받은 메일" onClose={() => setSide(null)} />}
                {side?.kind === "rule" && <RuleColumn key={side.ruleId} workspaceId={workspaceId} ruleId={side.ruleId} name={side.name} onClose={() => setSide(null)} />}
            </div>
        </>
    );
}

function AddLead({ data, workspaceId, recordId, onAdded }: { data: ProspectDetailData; workspaceId: number; recordId: number; onAdded: () => void }) {
    const [open, setOpen] = useState(false);
    const leadId = data.state?.leadRecordId;
    if (leadId) return (
        <Button asChild variant="outline" className="border-border/70">
            <Link href={`/leads?id=${leadId}`}>리드관리에서 보기</Link>
        </Button>
    );
    return (
        <>
            <Button variant="outline" className="border-border/70" onClick={() => setOpen(true)}>리드로 추가</Button>
            <AsyncAlertDialog open={open} onOpenChange={setOpen} title="리드로 추가할까요?" confirmLabel="추가" confirmVariant="default"
                description={`${data.profile.company || "이 기업"}을(를) 리드관리에 리드로 추가해요.`}
                onConfirm={async () => {
                    const r = await moveProspectToLead(workspaceId, recordId);
                    toast.success(r.merged ? "리드관리에 있던 리드에 합쳤어요." : "리드로 추가했어요.");
                    onAdded();
                }} />
        </>
    );
}

function Detail({ data, workspaceId, recordId, side, onSide, onSaved }: {
    data: ProspectDetailData; workspaceId: number; recordId: number; side: Side; onSide: (s: Side) => void; onSaved: () => void;
}) {
    const p = data.profile;
    const s = data.state;
    const [finding, setFinding] = useState(false);
    const save = async (patch: Record<string, unknown>) => {
        try {
            await saveProspectState(recordId, workspaceId, patch);
            onSaved();
        } catch (e) {
            toast.error(e instanceof Error ? e.message : "저장하지 못했어요.");
        }
    };
    const phone = p.recordPhone || s?.phone || "";
    const findPhone = async () => {
        setFinding(true);
        try {
            const r = await findProspectPhone(recordId, workspaceId);
            if (r.found) toast.success(`대표번호를 찾았어요: ${r.phone}`);
            else toast.error(r.reason ?? "번호를 찾지 못했어요.");
            onSaved();
        } catch (e) {
            toast.error(e instanceof Error ? e.message : "번호를 찾지 못했어요.");
        } finally {
            setFinding(false);
        }
    };
    const pageviews = data.visits.flatMap((v) => v.pages.map((pg, i) => ({ key: `${v.id}:${i}`, at: pg.at, title: pg.title || pathOf(pg.url), path: pathOf(pg.url) })))
        .sort((a, b) => Date.parse(b.at) - Date.parse(a.at));

    return (
        <>
            <div className="space-y-1">
                <h2 className="truncate text-xl font-semibold">{p.company || "회사 정보 없음"}</h2>
                <p className="text-sm text-muted-foreground">{[p.person, p.email].filter(Boolean).join(" · ") || "-"}</p>
                <div className="flex items-center gap-2 pt-1 text-sm">
                    {phone ? (
                        <>
                            <a href={`tel:${phone.replace(/[^\d+]/g, "")}`} className="tabular-nums hover:underline">{phone}</a>
                            {!p.recordPhone && s?.phoneSource && (
                                s.phoneSource.startsWith("http")
                                    ? <a href={s.phoneSource} target="_blank" rel="noreferrer" className="inline-flex items-center gap-0.5 text-xs text-muted-foreground hover:underline">AI가 찾음 <ExternalLink className="h-3 w-3" /></a>
                                    : <span className="text-xs text-muted-foreground">{s.phoneSource}</span>
                            )}
                        </>
                    ) : (
                        <>
                            <Input className="w-48 border-border/70" placeholder="전화번호 직접 입력" defaultValue=""
                                onKeyDown={(e) => { if (e.key === "Enter" && !e.nativeEvent.isComposing && e.currentTarget.value.trim()) void save({ phone: e.currentTarget.value.trim() }); }} />
                            <Button variant="outline" className="border-border/70" onClick={findPhone} disabled={finding}>
                                {finding ? <Loader2 className="h-4 w-4 animate-spin" /> : <Search className="h-4 w-4" />}
                                AI로 번호 찾기
                            </Button>
                            {s?.phoneStatus === "not_found" && <span className="text-xs text-muted-foreground">못 찾음</span>}
                        </>
                    )}
                </div>
                {s?.paused && (
                    <p className="flex items-center gap-2 pt-1 text-sm text-muted-foreground">
                        자동연락 차단됨
                        <Button variant="ghost" size="xs" onClick={() => void save({ paused: false })}>해제</Button>
                    </p>
                )}
            </div>

            <Calls data={data} workspaceId={workspaceId} recordId={recordId} onSaved={onSaved} />

            {/* 리드관리 상세의 행동 분석과 같은 모양 */}
            <section className="space-y-3 border-t pt-4">
                <h3 className="flex items-center gap-1.5 text-xs font-semibold text-muted-foreground"><Activity className="h-3.5 w-3.5" />행동 분석</h3>
                <div className="grid grid-cols-4 gap-3">
                    {([["방문", `${p.visits}회`], ["본 페이지", `${p.pageviews}개`], ["머문 시간", duration(p.seconds)], ["마지막 방문", dateOnly(p.lastVisitAt)]] as const).map(([label, value]) => (
                        <div key={label}>
                            <div className="text-xs text-muted-foreground">{label}</div>
                            <div className="text-lg font-semibold">{value}</div>
                        </div>
                    ))}
                </div>
                <p className="text-xs text-muted-foreground">
                    콜드메일 열람 {p.mail.coldOpens} · 클릭 {p.mail.coldClicks} · 자동화 메일 {p.mail.autoSent}통 (열람 {p.mail.autoOpens} · 클릭 {p.mail.autoClicks})
                </p>
                {pageviews.length > 0 && (
                    <ul className="space-y-1">
                        {pageviews.slice(0, 12).map((pv) => (
                            <li key={pv.key} className="flex items-center gap-2 text-xs text-muted-foreground">
                                <Eye className="h-3 w-3 shrink-0" />
                                <span className="shrink-0">{dateTime(pv.at)}</span>
                                <span className="truncate" title={pv.path}>{pv.title}</span>
                            </li>
                        ))}
                    </ul>
                )}
            </section>

            <section className="space-y-2 border-t pt-4">
                <h3 className="text-xs font-semibold text-muted-foreground">자동화 실행 로그</h3>
                {data.runs.length === 0 ? <p className="text-sm text-muted-foreground">아직 실행된 규칙이 없어요.</p> : (
                    <ul>
                        {data.runs.map((r) => (
                            <li key={r.id}>
                                <button type="button" onClick={() => onSide({ kind: "rule", ruleId: r.ruleId, name: r.name })}
                                    className={cn("flex w-full items-center gap-3 rounded-md px-2 py-1.5 text-left text-sm hover:bg-muted", side?.kind === "rule" && side.ruleId === r.ruleId && "bg-muted")}>
                                    <span className="min-w-0 flex-1">
                                        <span className="font-medium">{r.name}</span>
                                        <span className="text-muted-foreground"> · {r.arm === "hold" ? "비교군이라 보내지 않음" : r.status === "waiting" ? "기다리는 중" : r.status === "skipped" ? `건너뜀 ${r.detail.reason ?? ""}` : (r.detail.notes ?? []).join(" · ") || "실행함"}</span>
                                    </span>
                                    <span className="shrink-0 text-xs text-muted-foreground">{dateTime(r.doneAt ?? r.matchedAt)}</span>
                                    <ChevronRight className="h-4 w-4 shrink-0 text-muted-foreground" />
                                </button>
                            </li>
                        ))}
                    </ul>
                )}
            </section>

            <section className="space-y-2 border-t pt-4">
                <h3 className="text-xs font-semibold text-muted-foreground">받은 메일</h3>
                {data.emails.length === 0 ? <p className="text-sm text-muted-foreground">받은 메일이 없어요.</p> : (
                    <ul>
                        {data.emails.map((e) => (
                            <li key={e.id}>
                                <button type="button" onClick={() => onSide({ kind: "mail", logId: e.id })}
                                    className={cn("flex w-full items-center gap-3 rounded-md px-2 py-1.5 text-left text-sm hover:bg-muted", side?.kind === "mail" && side.logId === e.id && "bg-muted")}>
                                    <span className="min-w-0 flex-1 truncate">
                                        {e.auto && <Badge variant="secondary" className="mr-1.5 font-normal">자동</Badge>}
                                        {e.subject || "(제목 없음)"}
                                    </span>
                                    <span className="shrink-0 text-xs text-muted-foreground">
                                        {[e.clicked ? "클릭" : e.opened ? "열람" : e.status === "sent" ? "" : e.status === "failed" ? "실패" : "확인 중", e.sentAt ? dateTime(e.sentAt) : ""].filter(Boolean).join(" · ")}
                                    </span>
                                    <ChevronRight className="h-4 w-4 shrink-0 text-muted-foreground" />
                                </button>
                            </li>
                        ))}
                    </ul>
                )}
            </section>

            <LeadCommentList recordId={recordId} />
        </>
    );
}

/** 오른쪽 절반 — 자동화 실행 로그에서 누른 규칙의 설정 */
function RuleColumn({ workspaceId, ruleId, name, onClose }: { workspaceId: number; ruleId: number; name: string; onClose: () => void }) {
    const { rules, settings, isLoading } = useProspectRules(workspaceId);
    const rule = rules?.find((r) => r.id === ruleId);
    const d = rule?.definition;
    return (
        <div className="flex min-w-0 flex-1 flex-col">
            <div className="flex h-14 shrink-0 items-center justify-between border-b px-2">
                <span className="px-2 text-xs font-semibold text-muted-foreground">규칙 설정</span>
                <Button variant="ghost" size="icon" className="size-8" onClick={onClose} aria-label="규칙 닫기"><X className="h-4 w-4" /></Button>
            </div>
            <ScrollArea className="min-h-0 flex-1">
                <div className="mx-auto max-w-3xl space-y-5 p-6 text-sm">
                    {isLoading && !rules ? <p className="text-muted-foreground">불러오는 중…</p> : !rule || !d ? (
                        <p className="text-muted-foreground">「{name}」 규칙은 지워졌어요.</p>
                    ) : (
                        <>
                            <div>
                                <h2 className="text-xl font-semibold">{rule.name}</h2>
                                <p className="mt-0.5 text-muted-foreground">{rule.enabled ? `켜짐${rule.enabledByName ? ` · ${rule.enabledByName}` : ""}` : "꺼짐"}</p>
                                {rule.hypothesis && <p className="mt-2 whitespace-pre-wrap">{rule.hypothesis}</p>}
                            </div>
                            <RuleProp label={`조건 (${d.match === "all" ? "모두 맞을 때" : "하나라도 맞을 때"})`}>
                                <ul className="space-y-0.5">{d.conditions.map((c, i) => <li key={i}>{conditionText(c)}</li>)}</ul>
                            </RuleProp>
                            <RuleProp label="할 일">
                                <ol className="space-y-3">
                                    {d.actions.map((a, i) => (
                                        <li key={i} className="space-y-1">
                                            <p>{i + 1}. {actionText(a, settings?.benefits)}</p>
                                            {a.type === "email" && <p className="whitespace-pre-wrap text-muted-foreground">{a.body}</p>}
                                            {a.type === "aiEmail" && <p className="whitespace-pre-wrap text-muted-foreground">{a.prompt}</p>}
                                            {a.type === "call" && a.script && <p className="whitespace-pre-wrap text-muted-foreground">{a.script}</p>}
                                        </li>
                                    ))}
                                </ol>
                            </RuleProp>
                            <RuleProp label="같은 기업에 다시 보내기">{rule.minGapDays}일 지난 뒤</RuleProp>
                            <RuleProp label="비교군 (일부러 안 보냄)">{rule.holdoutPct}%</RuleProp>
                            <RuleProp label="켜기 전부터 맞던 기업">{rule.includeExisting ? "포함" : "빼기"}</RuleProp>
                        </>
                    )}
                </div>
            </ScrollArea>
        </div>
    );
}

function RuleProp({ label, children }: { label: string; children: React.ReactNode }) {
    return (
        <div className="space-y-1 border-t pt-4">
            <div className="text-xs font-semibold text-muted-foreground">{label}</div>
            <div>{children}</div>
        </div>
    );
}

/** 전화 — 한 줄에 전화 하나 (체크하면 완료, 다시 풀면 미완료), 점선 칸으로 날짜 골라 더 올린다 */
function Calls({ data, workspaceId, recordId, onSaved }: { data: ProspectDetailData; workspaceId: number; recordId: number; onSaved: () => void }) {
    const [adding, setAdding] = useState(false);
    const [completing, setCompleting] = useState<ProspectCall | null>(null);
    const calls = [
        ...data.calls.filter((c) => c.status === "todo").sort((a, b) => Date.parse(a.dueAt) - Date.parse(b.dueAt)),
        ...data.calls.filter((c) => c.status === "done").sort((a, b) => Date.parse(b.doneAt ?? b.dueAt) - Date.parse(a.doneAt ?? a.dueAt)),
    ];
    const run = async (fn: () => Promise<unknown>, message?: string, kind: "success" | "info" = "success") => {
        try {
            await fn();
            if (message) toast[kind](message);
            onSaved();
        } catch (e) {
            toast.error(e instanceof Error ? e.message : "저장하지 못했어요.");
        }
    };
    return (
        <section className="space-y-2 border-t pt-4">
            <h3 className="text-xs font-semibold text-muted-foreground">전화</h3>
            {calls.length > 0 && (
                <ul>
                    {calls.map((c) => {
                        const done = c.status === "done";
                        return (
                            <li key={c.id} className="group flex items-center gap-3 rounded-md px-2 py-1.5 hover:bg-muted/40">
                                <Checkbox checked={done} aria-label="전화 완료"
                                    onCheckedChange={(v) => (v === true ? setCompleting(c) : void run(() => updateProspectCall(c.id, { done: false }), "전화 미완료로 되돌렸어요.", "info"))} />
                                {done ? (
                                    <span className="w-32 shrink-0 px-1 text-sm tabular-nums text-muted-foreground">{kstDay(c.doneAt ?? c.dueAt)}</span>
                                ) : (
                                    <DatePicker value={kstDay(c.dueAt)} onChange={(v) => { if (v) void run(() => updateProspectCall(c.id, { dueAt: dueOfDay(v) })); }}
                                        compact triggerClassName="h-7 w-32 shrink-0 gap-1.5 border-0 px-1 text-sm shadow-none hover:bg-muted" />
                                )}
                                <span className={cn("min-w-0 flex-1 truncate text-sm", done && "text-muted-foreground line-through")}>
                                    {c.ruleName ?? "직접 올림"}
                                </span>
                                {done ? (
                                    <span className="shrink-0 text-xs text-muted-foreground">{[c.result && CALL_RESULTS[c.result].label, c.doneByName].filter(Boolean).join(" · ")}</span>
                                ) : <DueLabel dueAt={c.dueAt} />}
                                <Button variant="ghost" size="icon-xs" aria-label="전화 지우기" className="shrink-0 opacity-0 focus-visible:opacity-100 group-hover:opacity-100"
                                    onClick={() => void run(() => updateProspectCall(c.id, { cancel: true }), "전화를 지웠어요.", "info")}>
                                    <Trash2 className="size-3.5 text-muted-foreground" />
                                </Button>
                            </li>
                        );
                    })}
                </ul>
            )}
            <Popover open={adding} onOpenChange={setAdding}>
                <PopoverTrigger asChild>
                    <button type="button" className="flex w-full items-center justify-center gap-1.5 rounded-md border border-dashed border-border py-2.5 text-sm text-muted-foreground hover:bg-muted/40 hover:text-foreground">
                        <Plus className="h-4 w-4" />전화ToDo 추가
                    </button>
                </PopoverTrigger>
                <PopoverContent className="w-auto p-0" align="start">
                    <Calendar mode="single" locale={ko} captionLayout="dropdown" autoFocus
                        onSelect={(d) => {
                            if (!d) return;
                            setAdding(false);
                            void run(() => addProspectCall(workspaceId, recordId, dueOfDay(format(d, "yyyy-MM-dd"))), "전화ToDo에 추가했어요.");
                        }} />
                </PopoverContent>
            </Popover>
            <CompleteCallDialog call={completing && { id: completing.id, company: data.profile.company }} onClose={() => setCompleting(null)} onDone={onSaved} />
        </section>
    );
}

function DueLabel({ dueAt }: { dueAt: string }) {
    const d = dday(dueAt);
    return <span className={cn("shrink-0 text-[13px] font-medium tabular-nums", d.days < 0 ? "text-destructive" : d.days === 0 ? "text-amber-600" : "")}>{d.label}</span>;
}
