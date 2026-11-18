"use client";

import { Suspense, useMemo, useState } from "react";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { RotateCcw, Search } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Badge } from "@/components/ui/badge";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { cn } from "@/lib/utils";
import { useProspects } from "../hooks/useProspects";
import { FOLLOWUP_LABELS, type ProspectRow } from "../types";
import { ago, dateOnly, duration } from "../utils/format";
import { ProspectShell } from "./ProspectShell";
import { ProspectDetailSheet } from "./ProspectDetailSheet";

const PAGE_SIZE = 50;
const DAY_MS = 86_400_000;
type Filters = { visits: string; page: string; recent: string; phone: string; rule: string; followup: string; q: string };
const EMPTY: Filters = { visits: "all", page: "all", recent: "90", phone: "all", rule: "all", followup: "all", q: "" };

export function ProspectsPage() {
    return (
        <Suspense>
            <ProspectShell title="잠재리드">{(ws) => <ProspectList key={ws} workspaceId={ws} />}</ProspectShell>
        </Suspense>
    );
}

function ProspectList({ workspaceId }: { workspaceId: number }) {
    const { data, error, isLoading, mutate } = useProspects(workspaceId);
    const params = useSearchParams();
    const router = useRouter();
    const pathname = usePathname();
    const [f, setF] = useState<Filters>(EMPTY);
    const [page, setPage] = useState(0);
    const selected = Number(params.get("record")) || null;
    const open = (recordId: number | null) => {
        const q = new URLSearchParams(params.toString());
        if (recordId) q.set("record", String(recordId));
        else q.delete("record");
        router.replace(`${pathname}?${q}`, { scroll: false });
    };
    const set = (patch: Partial<Filters>) => {
        setF((cur) => ({ ...cur, ...patch }));
        setPage(0);
    };

    const now = data ? Date.parse(data.asOf) : 0;
    const filtered = useMemo(() => {
        if (!data) return [];
        const q = f.q.trim().toLowerCase();
        return data.rows.filter((r) =>
            !r.appliedAt
            && (f.visits === "all" || r.visits >= Number(f.visits))
            && (f.page === "all" || r.paths.includes(f.page))
            && (f.recent === "all" || now - Date.parse(r.lastVisitAt) <= Number(f.recent) * DAY_MS)
            && (f.phone === "all" || (f.phone === "yes" ? !!r.phone : !r.phone))
            && (f.rule === "all" || r.ruleIds.includes(Number(f.rule)))
            && (f.followup === "all" || r.followup === f.followup)
            && (!q || [r.company, r.person, r.email].some((v) => v.toLowerCase().includes(q))));
    }, [data, f, now]);
    const shown = filtered;
    const pages = Math.max(1, Math.ceil(shown.length / PAGE_SIZE));
    const rows = shown.slice(page * PAGE_SIZE, (page + 1) * PAGE_SIZE);
    const changed = JSON.stringify(f) !== JSON.stringify(EMPTY);

    if (isLoading && !data) return <p className="text-sm text-muted-foreground">불러오는 중…</p>;
    if (error || !data) return (
        <div role="alert" className="space-y-2">
            <p className="text-sm text-destructive">잠재리드를 불러오지 못했어요.</p>
            <Button variant="outline" className="border-border/70" onClick={() => void mutate()}>다시 불러오기</Button>
        </div>
    );

    return (
        <div className="space-y-3">
            <div className="flex flex-wrap items-center gap-2">
                <div className="relative w-56">
                    <Search className="pointer-events-none absolute left-2.5 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
                    <Input className="border-border/70 pl-8" placeholder="회사·담당자·이메일" value={f.q} onChange={(e) => set({ q: e.target.value })} />
                </div>
                <Pick label="방문" value={f.visits} onChange={(v) => set({ visits: v })} options={[["all", "방문 전체"], ["2", "2회 이상"], ["3", "3회 이상"], ["5", "5회 이상"], ["10", "10회 이상"]]} />
                <Pick label="본 페이지" value={f.page} onChange={(v) => set({ page: v })} className="w-56"
                    options={[["all", "본 페이지 전체"], ...data.pages.map((p) => [p.path, `${p.path}${p.title ? ` · ${p.title}` : ""}`] as [string, string])]} />
                <Pick label="마지막 방문" value={f.recent} onChange={(v) => set({ recent: v })} options={[["7", "최근 7일"], ["30", "최근 30일"], ["90", "최근 90일"], ["all", "전체 기간"]]} />
                <Pick label="전화번호" value={f.phone} onChange={(v) => set({ phone: v })} options={[["all", "전화번호 전체"], ["yes", "번호 있음"], ["no", "번호 없음"]]} />
                <Pick label="받은 규칙" value={f.rule} onChange={(v) => set({ rule: v })} options={[["all", "받은 규칙 전체"], ...data.rules.map((r) => [String(r.id), r.name] as [string, string])]} />
                <Pick label="처리 상태" value={f.followup} onChange={(v) => set({ followup: v })} options={[["all", "처리 상태 전체"], ...Object.entries(FOLLOWUP_LABELS)]} />
                <span className="ml-auto text-sm text-muted-foreground">{shown.length.toLocaleString()}곳</span>
                {changed && (
                    <Button variant="ghost" className="text-muted-foreground" onClick={() => { setF(EMPTY); setPage(0); }}>
                        <RotateCcw className="h-3.5 w-3.5" />
                        초기화
                    </Button>
                )}
            </div>

            <div className="rounded-lg border border-border/40 bg-background">
                <Table>
                    <TableHeader>
                        <TableRow>
                            <TableHead>회사 · 담당자</TableHead>
                            <TableHead className="text-right">방문</TableHead>
                            <TableHead className="text-right">머문 시간</TableHead>
                            <TableHead>마지막 방문</TableHead>
                            <TableHead>많이 본 페이지</TableHead>
                            <TableHead className="text-right">메일 열람·클릭</TableHead>
                            <TableHead>전화번호</TableHead>
                            <TableHead>다음 자동 연락</TableHead>
                            <TableHead>처리 상태</TableHead>
                        </TableRow>
                    </TableHeader>
                    <TableBody>
                        {rows.length === 0 ? (
                            <TableRow><TableCell colSpan={9} className="py-10 text-center text-sm text-muted-foreground">조건에 맞는 기업이 없어요.</TableCell></TableRow>
                        ) : rows.map((r) => <Row key={r.recordId} r={r} now={now} onOpen={() => open(r.recordId)} />)}
                    </TableBody>
                </Table>
            </div>
            {pages > 1 && (
                <div className="flex items-center justify-end gap-2 text-sm">
                    <Button variant="outline" className="border-border/70" disabled={page === 0} onClick={() => setPage(page - 1)}>이전</Button>
                    <span className="text-muted-foreground">{page + 1} / {pages}</span>
                    <Button variant="outline" className="border-border/70" disabled={page >= pages - 1} onClick={() => setPage(page + 1)}>다음</Button>
                </div>
            )}
            <ProspectDetailSheet workspaceId={workspaceId} recordId={selected} onClose={() => open(null)} onChanged={() => void mutate()} />
        </div>
    );
}

function Row({ r, now, onOpen }: { r: ProspectRow; now: number; onOpen: () => void }) {
    return (
        <TableRow className="cursor-pointer" onClick={onOpen}>
            <TableCell className="max-w-[16rem]">
                <p className="flex items-center gap-1.5 truncate font-medium">
                    <span className="truncate">{r.company || "회사 정보 없음"}{r.person && <span className="font-normal text-muted-foreground"> · {r.person}</span>}</span>
                    {r.journeyTier && <Badge variant="outline" className="shrink-0 border-orange-300 font-normal text-orange-700 dark:text-orange-300">{r.journeyTier === "urgent" ? "핵심" : "관심 높음"}</Badge>}
                </p>
                <p className="truncate text-xs text-muted-foreground">{r.email}</p>
            </TableCell>
            <TableCell className="text-right tabular-nums">{r.visits}회</TableCell>
            <TableCell className="text-right tabular-nums">{duration(r.seconds)}</TableCell>
            <TableCell className="whitespace-nowrap text-sm">{ago(r.lastVisitAt, now)}</TableCell>
            <TableCell className="max-w-[14rem]">
                <p className="truncate text-xs text-muted-foreground" title={r.topPages.map((p) => `${p.path} ${p.views}번`).join("\n")}>
                    {r.topPages.slice(0, 2).map((p) => `${p.title || p.path} ${p.views}번`).join(", ")}
                </p>
            </TableCell>
            <TableCell className="whitespace-nowrap text-right text-sm tabular-nums">{r.mail.coldOpens + r.mail.autoOpens} · {r.mail.coldClicks + r.mail.autoClicks}</TableCell>
            <TableCell className="whitespace-nowrap text-sm">
                {r.phone ? <span>{r.phone}{r.phoneByAi && <span className="ml-1 text-xs text-muted-foreground">AI</span>}</span>
                    : <span className="text-xs text-muted-foreground">{r.phoneStatus === "not_found" ? "못 찾음" : "-"}</span>}
            </TableCell>
            <TableCell className="max-w-[12rem]">
                <p className={cn("truncate text-xs", r.paused ? "text-muted-foreground" : "")}>{r.paused ? "멈춤" : r.pending.join(", ") || "-"}</p>
            </TableCell>
            <TableCell className="whitespace-nowrap text-sm">
                {FOLLOWUP_LABELS[r.followup] ?? r.followup}
                {r.dueAt && r.followup === "planned" && <span className={cn("ml-1 text-xs", Date.parse(r.dueAt) < now ? "text-destructive" : "text-muted-foreground")}>{dateOnly(r.dueAt)}</span>}
            </TableCell>
        </TableRow>
    );
}

function Pick({ label, value, onChange, options, className }: { label: string; value: string; onChange: (v: string) => void; options: [string, string][]; className?: string }) {
    return (
        <Select value={value} onValueChange={onChange}>
            <SelectTrigger aria-label={label} className={cn("w-auto max-w-64 border-border/70", className)}><SelectValue /></SelectTrigger>
            <SelectContent>
                {options.map(([v, l]) => <SelectItem key={v} value={v}>{l}</SelectItem>)}
            </SelectContent>
        </Select>
    );
}
