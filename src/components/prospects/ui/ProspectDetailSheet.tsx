"use client";

import { useState } from "react";
import Link from "next/link";
import { ExternalLink, Loader2, Search } from "lucide-react";
import { toast } from "sonner";
import { Sheet, SheetContent, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Input } from "@/components/ui/input";
import { Switch } from "@/components/ui/switch";
import { DatePicker } from "@/components/ui/date-picker";
import { AsyncAlertDialog } from "@/components/ui/alert-dialog";
import { cn } from "@/lib/utils";
import { CALL_RESULTS } from "@/lib/prospects/rules";
import { LeadCommentComposer, LeadCommentList } from "@/components/leads/ui/LeadComments";
import { useProspectDetail } from "../hooks/useProspects";
import { addProspectCall, findProspectPhone, moveProspectToLead, saveProspectState, updateProspectCall } from "../api";
import type { ProspectCall, ProspectDetailData } from "../types";
import { dateOnly, dateTime, dday, dueOfDay, duration, kstDay, pathOf } from "../utils/format";
import { CompleteCallDialog } from "./CompleteCallDialog";

/** 잠재리드 한 기업 — 전화·통화 댓글·리드관리로 옮기기·방문/메일 기록 */
export function ProspectDetailSheet({ workspaceId, recordId, onClose, onChanged }: { workspaceId: number; recordId: number | null; onClose: () => void; onChanged: () => void }) {
    const { data, isLoading, error, mutate } = useProspectDetail(workspaceId, recordId);
    const saved = () => { void mutate(); onChanged(); };
    return (
        <Sheet open={recordId !== null} onOpenChange={(o) => { if (!o) onClose(); }}>
            <SheetContent className="flex w-full flex-col gap-0 p-0 sm:max-w-xl">
                <SheetHeader className="border-b border-border/40 px-6 py-4">
                    <div className="flex items-start justify-between gap-3 pr-8">
                        <div className="min-w-0">
                            <SheetTitle>{data ? data.profile.company || "회사 정보 없음" : "기업 정보"}</SheetTitle>
                            {data && <p className="truncate text-sm text-muted-foreground">{[data.profile.person, data.profile.email].filter(Boolean).join(" · ")}</p>}
                        </div>
                        {data && recordId && <MoveToLead data={data} workspaceId={workspaceId} recordId={recordId} onMoved={saved} />}
                    </div>
                </SheetHeader>
                <div className="min-h-0 flex-1 overflow-y-auto scrollbar-thin px-6 py-5">
                    {isLoading && !data ? <p className="text-sm text-muted-foreground">불러오는 중…</p>
                        : error || !data ? <p className="text-sm text-destructive">기업 정보를 불러오지 못했어요.</p>
                        : <Detail key={recordId} data={data} workspaceId={workspaceId} recordId={recordId!} onSaved={saved} />}
                </div>
                {data && recordId && (
                    <div className="border-t border-border/40 p-3">
                        <LeadCommentComposer recordId={recordId} />
                    </div>
                )}
            </SheetContent>
        </Sheet>
    );
}

function MoveToLead({ data, workspaceId, recordId, onMoved }: { data: ProspectDetailData; workspaceId: number; recordId: number; onMoved: () => void }) {
    const [open, setOpen] = useState(false);
    const leadId = data.state?.leadRecordId;
    if (leadId) return (
        <Button asChild variant="outline" className="shrink-0 border-border/70">
            <Link href={`/leads?id=${leadId}`}>리드관리에서 보기</Link>
        </Button>
    );
    return (
        <>
            <Button variant="outline" className="shrink-0 border-border/70" onClick={() => setOpen(true)}>리드관리로 옮기기</Button>
            <AsyncAlertDialog open={open} onOpenChange={setOpen} title="리드관리로 옮길까요?" confirmLabel="옮기기" confirmVariant="default"
                description="남은 전화는 빠지고, 이 기업에 자동 연락을 더 하지 않아요."
                onConfirm={async () => {
                    const r = await moveProspectToLead(workspaceId, recordId);
                    toast.success(r.merged ? "리드관리에 있던 리드에 합쳤어요." : "리드관리로 옮겼어요.");
                    onMoved();
                }} />
        </>
    );
}

function Detail({ data, workspaceId, recordId, onSaved }: { data: ProspectDetailData; workspaceId: number; recordId: number; onSaved: () => void }) {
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

    return (
        <div className="space-y-7">
            <Calls data={data} workspaceId={workspaceId} recordId={recordId} onSaved={onSaved} />

            <section className="space-y-3">
                <h3 className="text-sm font-semibold">연락처</h3>
                <div className="flex items-center gap-2">
                    {phone ? (
                        <p className="text-sm">
                            <a href={`tel:${phone.replace(/[^\d+]/g, "")}`} className="tabular-nums hover:underline">{phone}</a>
                            {!p.recordPhone && s?.phoneSource && (
                                s.phoneSource.startsWith("http")
                                    ? <a href={s.phoneSource} target="_blank" rel="noreferrer" className="ml-2 inline-flex items-center gap-0.5 text-xs text-muted-foreground hover:underline">AI가 찾음 <ExternalLink className="h-3 w-3" /></a>
                                    : <span className="ml-2 text-xs text-muted-foreground">{s.phoneSource}</span>
                            )}
                        </p>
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
                <label className="flex items-center justify-between rounded-lg bg-muted/50 px-3 py-2.5 text-sm">
                    이 기업 자동 연락 멈추기
                    <Switch checked={s?.paused ?? false} onCheckedChange={(v) => void save({ paused: v })} />
                </label>
            </section>

            <section className="grid grid-cols-4 gap-3">
                <Stat label="방문" value={`${p.visits}회`} />
                <Stat label="본 페이지" value={`${p.pageviews}개`} />
                <Stat label="머문 시간" value={duration(p.seconds)} />
                <Stat label="마지막 방문" value={dateTime(p.lastVisitAt)} />
                <Stat label="콜드메일 열람·클릭" value={`${p.mail.coldOpens} · ${p.mail.coldClicks}`} />
                <Stat label="자동화 메일" value={`${p.mail.autoSent}통`} />
                <Stat label="자동화 메일 열람·클릭" value={`${p.mail.autoOpens} · ${p.mail.autoClicks}`} />
            </section>

            <LeadCommentList recordId={recordId} />

            <section className="space-y-2">
                <h3 className="text-sm font-semibold">자동 연락</h3>
                {data.runs.length === 0 ? <p className="text-sm text-muted-foreground">아직 걸린 규칙이 없어요.</p> : (
                    <ul className="space-y-1.5">
                        {data.runs.map((r) => (
                            <li key={r.id} className="flex items-start justify-between gap-3 rounded-lg bg-muted/40 px-3 py-2 text-sm">
                                <div className="min-w-0">
                                    <p className="font-medium">{r.name}</p>
                                    <p className="text-xs text-muted-foreground">
                                        {r.arm === "hold" ? "비교군이라 보내지 않음" : r.status === "waiting" ? "기다리는 중" : r.status === "skipped" ? `건너뜀 · ${r.detail.reason ?? ""}` : (r.detail.notes ?? []).join(" · ") || "실행함"}
                                    </p>
                                </div>
                                <span className="shrink-0 text-xs text-muted-foreground">{dateTime(r.doneAt ?? r.matchedAt)}</span>
                            </li>
                        ))}
                    </ul>
                )}
            </section>

            <section className="space-y-2">
                <h3 className="text-sm font-semibold">받은 메일</h3>
                <ul className="space-y-1.5">
                    {data.emails.map((e) => (
                        <li key={e.id} className="flex items-center justify-between gap-3 text-sm">
                            <span className="min-w-0 truncate">
                                {e.auto && <Badge variant="secondary" className="mr-1.5 font-normal">자동</Badge>}
                                {e.subject || "(제목 없음)"}
                            </span>
                            <span className="shrink-0 text-xs text-muted-foreground">
                                {[e.clicked ? "클릭" : e.opened ? "열람" : e.status === "sent" ? "" : e.status === "failed" ? "실패" : "확인 중", e.sentAt ? dateTime(e.sentAt) : ""].filter(Boolean).join(" · ")}
                            </span>
                        </li>
                    ))}
                </ul>
            </section>

            <section className="space-y-2">
                <h3 className="text-sm font-semibold">방문 기록</h3>
                <ul className="space-y-3">
                    {data.visits.map((v) => (
                        <li key={v.id} className="text-sm">
                            <p className="font-medium">{dateTime(v.startedAt)} <span className="font-normal text-muted-foreground">· {duration(v.seconds)}</span></p>
                            <ol className="mt-1 space-y-0.5 border-l border-border/60 pl-3 text-xs text-muted-foreground">
                                {v.pages.map((pg, i) => <li key={i} className="truncate">{pg.title || pathOf(pg.url)} <span className="opacity-70">{pathOf(pg.url)}</span></li>)}
                            </ol>
                        </li>
                    ))}
                </ul>
            </section>
        </div>
    );
}

function Stat({ label, value }: { label: string; value: string }) {
    return (
        <div className="rounded-lg bg-muted/50 px-3 py-2">
            <p className="text-xs text-muted-foreground">{label}</p>
            <p className="mt-0.5 truncate text-sm font-semibold">{value}</p>
        </div>
    );
}

/** 전화 — 남은 전화(기한·스크립트·완료)와 지난 통화 결과. 남은 전화가 없으면 올린다 */
function Calls({ data, workspaceId, recordId, onSaved }: { data: ProspectDetailData; workspaceId: number; recordId: number; onSaved: () => void }) {
    const [completing, setCompleting] = useState<ProspectCall | null>(null);
    const [newDue, setNewDue] = useState("");
    const todo = data.calls.find((c) => c.status === "todo");
    const past = data.calls.filter((c) => c.status === "done");
    const moved = !!data.state?.leadRecordId;
    const run = async (fn: () => Promise<unknown>) => {
        try {
            await fn();
            onSaved();
        } catch (e) {
            toast.error(e instanceof Error ? e.message : "저장하지 못했어요.");
        }
    };
    return (
        <section className="space-y-2">
            <h3 className="text-sm font-semibold">전화</h3>
            {todo ? (
                <div className="space-y-2 rounded-lg border border-border/40 px-4 py-3">
                    <div className="flex items-center justify-between gap-3">
                        <div className="flex min-w-0 items-center gap-2 text-sm">
                            <DueLabel dueAt={todo.dueAt} />
                            <span className="truncate text-muted-foreground">{todo.ruleName ?? "직접 올림"}</span>
                        </div>
                        <div className="flex shrink-0 items-center gap-1">
                            <DatePicker value={kstDay(todo.dueAt)} onChange={(v) => { if (v) void run(() => updateProspectCall(todo.id, { dueAt: dueOfDay(v) })); }}
                                compact align="end" triggerClassName="h-7 w-auto gap-1.5 border-0 px-2 text-xs shadow-none hover:bg-muted" />
                            <Button variant="ghost" className="text-muted-foreground" onClick={() => void run(() => updateProspectCall(todo.id, { cancel: true }))}>빼기</Button>
                            <Button onClick={() => setCompleting(todo)}>전화 완료</Button>
                        </div>
                    </div>
                    {todo.script && <p className="whitespace-pre-wrap rounded-lg bg-muted/50 px-3 py-2 text-sm">{todo.script}</p>}
                </div>
            ) : !moved && (
                <div className="flex items-center gap-2">
                    <DatePicker value={newDue} onChange={setNewDue} placeholder="전화할 날" triggerClassName="w-48" />
                    <Button variant="outline" className="border-border/70" disabled={!newDue}
                        onClick={() => void run(async () => { await addProspectCall(workspaceId, recordId, dueOfDay(newDue)); setNewDue(""); })}>전화ToDo에 올리기</Button>
                </div>
            )}
            {past.length > 0 && (
                <ul className="space-y-1">
                    {past.map((c) => (
                        <li key={c.id} className="flex items-center justify-between gap-3 text-sm">
                            <span className="flex min-w-0 items-center gap-2">
                                <Badge variant="outline" className={cn("shrink-0 font-normal", c.result && CALL_RESULTS[c.result].connected ? "border-emerald-300 text-emerald-700 dark:text-emerald-300" : "border-border text-muted-foreground")}>
                                    {c.result ? CALL_RESULTS[c.result].label : "완료"}
                                </Badge>
                                <span className="truncate text-muted-foreground">{c.ruleName ?? "직접 올림"}</span>
                            </span>
                            <span className="shrink-0 text-xs text-muted-foreground">{[c.doneByName, c.doneAt && dateOnly(c.doneAt)].filter(Boolean).join(" · ")}</span>
                        </li>
                    ))}
                </ul>
            )}
            <CompleteCallDialog call={completing && { ...completing, company: data.profile.company }} onClose={() => setCompleting(null)} onDone={onSaved} />
        </section>
    );
}

function DueLabel({ dueAt }: { dueAt: string }) {
    const d = dday(dueAt);
    return <span className={cn("shrink-0 font-semibold tabular-nums", d.days < 0 ? "text-destructive" : d.days === 0 ? "text-amber-600" : "")}>{d.label}</span>;
}
