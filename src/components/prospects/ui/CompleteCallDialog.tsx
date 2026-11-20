"use client";

import { useState } from "react";
import { Loader2 } from "lucide-react";
import { toast } from "sonner";
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { DatePicker } from "@/components/ui/date-picker";
import { cn } from "@/lib/utils";
import { CALL_RESULTS, type CallResult } from "@/lib/prospects/rules";
import { completeProspectCall } from "../api";
import { dueOfDay, tomorrowKst } from "../utils/format";

type Target = { id: number; company?: string; script?: string };

/** 전화 완료 — 통화 결과는 꼭 고르고, 통화가 됐으면 내용도 남긴다 (그 기업 댓글로 남는다) */
export function CompleteCallDialog({ call, onClose, onDone }: { call: Target | null; onClose: () => void; onDone: () => void }) {
    return (
        <Dialog open={call !== null} onOpenChange={(o) => { if (!o) onClose(); }}>
            <DialogContent className="flex max-h-[90vh] flex-col gap-0 p-0 sm:max-w-lg">
                {call && <Body key={call.id} call={call} onClose={onClose} onDone={onDone} />}
            </DialogContent>
        </Dialog>
    );
}

function Body({ call, onClose, onDone }: { call: Target; onClose: () => void; onDone: () => void }) {
    const [result, setResult] = useState<CallResult | null>(null);
    const [note, setNote] = useState("");
    const [next, setNext] = useState("");
    const [saving, setSaving] = useState(false);
    const [tried, setTried] = useState(false);
    const needNote = !!result && CALL_RESULTS[result].connected && !note.trim();
    const pick = (r: CallResult) => {
        setResult(r);
        // 안 받으면 다음 날 다시 걸도록 미리 채운다
        if (r === "no_answer" && !next) setNext(tomorrowKst());
    };
    const submit = async () => {
        setTried(true);
        if (!result || needNote) return;
        setSaving(true);
        try {
            await completeProspectCall(call.id, { result, note, nextDueAt: next ? dueOfDay(next) : null });
            toast.success(next ? "완료했어요. 다시 전화할 날에 올렸어요." : "완료했어요.");
            onDone();
            onClose();
        } catch (e) {
            toast.error(e instanceof Error ? e.message : "저장하지 못했어요.");
        } finally {
            setSaving(false);
        }
    };
    return (
        <>
            <DialogHeader className="border-b border-border/40 px-6 py-4">
                <DialogTitle>전화 완료{call.company ? ` · ${call.company}` : ""}</DialogTitle>
            </DialogHeader>
            <div className="min-h-0 flex-1 space-y-5 overflow-y-auto scrollbar-thin px-6 py-5">
                <div className="space-y-2">
                    <p className="text-sm font-medium">통화 결과</p>
                    <div className="grid grid-cols-2 gap-2">
                        {(Object.keys(CALL_RESULTS) as CallResult[]).map((r) => (
                            <button key={r} type="button" onClick={() => pick(r)}
                                className={cn("rounded-lg border px-3 py-2 text-left text-sm", result === r ? "border-primary bg-primary/5 font-medium" : "border-border/70 hover:bg-muted/50")}>
                                {CALL_RESULTS[r].label}
                            </button>
                        ))}
                    </div>
                    {tried && !result && <p className="text-xs text-destructive">통화 결과를 골라 주세요.</p>}
                </div>
                <div className="space-y-2">
                    <p className="text-sm font-medium">통화 내용</p>
                    <Textarea className="border-border/70" rows={4} value={note} onChange={(e) => setNote(e.target.value)} placeholder="상담 내용, 고객 반응, 다음에 할 일" />
                    {tried && needNote && <p className="text-xs text-destructive">통화 내용을 적어 주세요.</p>}
                </div>
                <div className="flex items-center justify-between gap-3">
                    <p className="shrink-0 text-sm font-medium">다시 전화할 날</p>
                    <DatePicker value={next} onChange={setNext} placeholder="없음" clearable align="end" triggerClassName="w-48" />
                </div>
                {call.script && (
                    <details className="rounded-lg bg-muted/50 px-3 py-2 text-sm">
                        <summary className="cursor-pointer text-xs text-muted-foreground">통화 스크립트</summary>
                        <p className="mt-1.5 whitespace-pre-wrap">{call.script}</p>
                    </details>
                )}
            </div>
            <DialogFooter className="border-t border-border/40 px-6 py-4">
                <Button variant="outline" className="border-border/70" onClick={onClose}>취소</Button>
                <Button onClick={() => void submit()} disabled={saving}>{saving && <Loader2 className="h-4 w-4 animate-spin" />}전화 완료</Button>
            </DialogFooter>
        </>
    );
}
