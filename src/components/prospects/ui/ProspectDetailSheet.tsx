"use client";

import { useState } from "react";
import { ExternalLink, Loader2, Search } from "lucide-react";
import { toast } from "sonner";
import { Sheet, SheetContent, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Input } from "@/components/ui/input";
import { Switch } from "@/components/ui/switch";
import { Textarea } from "@/components/ui/textarea";
import { DatePicker } from "@/components/ui/date-picker";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { useProspectDetail } from "../hooks/useProspects";
import { findProspectPhone, saveProspectState } from "../api";
import { FOLLOWUP_LABELS, type ProspectDetailData } from "../types";
import { dateTime, duration, pathOf } from "../utils/format";

export function ProspectDetailSheet({ workspaceId, recordId, onClose, onChanged }: { workspaceId: number; recordId: number | null; onClose: () => void; onChanged: () => void }) {
    const { data, isLoading, error, mutate } = useProspectDetail(workspaceId, recordId);
    return (
        <Sheet open={recordId !== null} onOpenChange={(o) => { if (!o) onClose(); }}>
            <SheetContent className="flex w-full flex-col gap-0 p-0 sm:max-w-xl">
                <SheetHeader className="border-b border-border/40 px-6 py-4">
                    <SheetTitle>{data ? data.profile.company || "회사 정보 없음" : "기업 정보"}</SheetTitle>
                    {data && (
                        <div className="flex flex-wrap items-center gap-2 text-sm text-muted-foreground">
                            <span>{[data.profile.person, data.profile.email].filter(Boolean).join(" · ")}</span>
                        </div>
                    )}
                </SheetHeader>
                <div className="min-h-0 flex-1 overflow-y-auto scrollbar-thin px-6 py-5">
                    {isLoading && !data ? <p className="text-sm text-muted-foreground">불러오는 중…</p>
                        : error || !data ? <p className="text-sm text-destructive">기업 정보를 불러오지 못했어요.</p>
                        : <Detail key={recordId} data={data} workspaceId={workspaceId} recordId={recordId!} onSaved={() => { void mutate(); onChanged(); }} />}
                </div>
            </SheetContent>
        </Sheet>
    );
}

function Detail({ data, workspaceId, recordId, onSaved }: { data: ProspectDetailData; workspaceId: number; recordId: number; onSaved: () => void }) {
    const p = data.profile;
    const s = data.state;
    const [note, setNote] = useState(s?.note ?? "");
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
            <section className="grid grid-cols-4 gap-3">
                <Stat label="방문" value={`${p.visits}회`} />
                <Stat label="본 페이지" value={`${p.pageviews}개`} />
                <Stat label="머문 시간" value={duration(p.seconds)} />
                <Stat label="마지막 방문" value={dateTime(p.lastVisitAt)} />
                <Stat label="콜드메일 열람·클릭" value={`${p.mail.coldOpens} · ${p.mail.coldClicks}`} />
                <Stat label="자동화 메일" value={`${p.mail.autoSent}통`} />
                <Stat label="자동화 메일 열람·클릭" value={`${p.mail.autoOpens} · ${p.mail.autoClicks}`} />
            </section>

            <section className="space-y-3">
                <h3 className="text-sm font-semibold">연락</h3>
                <div className="flex items-center gap-2">
                    {phone ? (
                        <p className="text-sm">
                            {phone}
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
                <div className="flex flex-wrap items-center gap-2">
                    <Select value={s?.followup ?? "new"} onValueChange={(v) => void save({ followup: v })}>
                        <SelectTrigger aria-label="처리 상태" className="w-32 border-border/70"><SelectValue /></SelectTrigger>
                        <SelectContent>{Object.entries(FOLLOWUP_LABELS).map(([k, v]) => <SelectItem key={k} value={k}>{v}</SelectItem>)}</SelectContent>
                    </Select>
                    <DatePicker
                        value={s?.dueAt ? new Date(s.dueAt).toLocaleDateString("en-CA", { timeZone: "Asia/Seoul" }) : ""}
                        onChange={(v) => void save({ dueAt: v ? new Date(`${v}T18:00:00+09:00`).toISOString() : null })}
                        placeholder="연락 예정일"
                    />
                </div>
                {s?.callScript && (
                    <div className="rounded-lg bg-muted/50 px-3 py-2.5">
                        <p className="text-xs font-medium text-muted-foreground">통화 스크립트</p>
                        <p className="mt-1 whitespace-pre-wrap text-sm">{s.callScript}</p>
                    </div>
                )}
                <Textarea className="border-border/70" rows={2} placeholder="메모" value={note} onChange={(e) => setNote(e.target.value)}
                    onKeyDown={(e) => { if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) { e.preventDefault(); void save({ note }); } }}
                    onBlur={() => { if (note !== (s?.note ?? "")) void save({ note }); }} />
                <label className="flex items-center justify-between rounded-lg bg-muted/50 px-3 py-2.5 text-sm">
                    이 기업 자동 연락 멈추기
                    <Switch checked={s?.paused ?? false} onCheckedChange={(v) => void save({ paused: v })} />
                </label>
            </section>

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
