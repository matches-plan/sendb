"use client";

import { useState } from "react";
import { toast } from "sonner";
import { AlertDialog, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import { definitionText } from "@/lib/prospects/rules";
import { previewProspectRule, setRuleIncludeExisting, toggleProspectRule } from "../api";
import type { ProspectBenefit, ProspectDefinition } from "../types";

type Target = { id: number; name: string; includeExisting: boolean; definition: ProspectDefinition; builtin?: string | null };
type Step = { kind: "confirm"; rules: Target[] } | { kind: "existing"; rules: Target[]; counts: Record<number, number> };

/**
 * 규칙 켜기는 늘 확인을 받는다. 「켜자마자 지금 맞는 기업에도 보내기」가 켜진 규칙이 있으면 한 번 더 묻고,
 * 그 옵션만 끄고 켤 수도 있다.
 */
export function useEnableConfirm(workspaceId: number, benefits: ProspectBenefit[], onDone: () => void) {
    const [step, setStep] = useState<Step | null>(null);
    const [busy, setBusy] = useState(false);

    const enable = async (rules: Target[], dropExisting: boolean) => {
        setBusy(true);
        try {
            for (const r of rules) {
                if (dropExisting && r.includeExisting) await setRuleIncludeExisting(r.id, false);
                await toggleProspectRule(r.id, true);
            }
            toast.success(rules.length > 1 ? `규칙 ${rules.length}개를 켰어요.` : "규칙을 켰어요.");
            setStep(null);
        } catch (e) {
            toast.error(e instanceof Error ? e.message : "켜지 못했어요.");
        } finally {
            setBusy(false);
            onDone();
        }
    };
    const next = async (rules: Target[]) => {
        const withExisting = rules.filter((r) => r.includeExisting && !r.builtin);
        if (!withExisting.length) return enable(rules, false);
        setBusy(true);
        const counts: Record<number, number> = {};
        for (const r of withExisting) counts[r.id] = (await previewProspectRule(workspaceId, r.definition).catch(() => null))?.open ?? 0;
        setBusy(false);
        setStep({ kind: "existing", rules, counts });
    };

    const dialog = step && (
        <AlertDialog open onOpenChange={(o) => { if (!o && !busy) setStep(null); }}>
            <AlertDialogContent>
                {step.kind === "confirm" ? (
                    <>
                        <AlertDialogHeader>
                            <AlertDialogTitle>{step.rules.length > 1 ? `규칙 ${step.rules.length}개를 켤까요?` : `「${step.rules[0].name}」 규칙을 켤까요?`}</AlertDialogTitle>
                            <AlertDialogDescription asChild>
                                <div className="space-y-1.5">
                                    <p>켜면 조건에 맞는 기업에게 아래 할 일이 실제로 실행돼요.</p>
                                    <ul className="space-y-1 text-foreground">
                                        {step.rules.map((r) => (
                                            <li key={r.id} className="rounded-md bg-muted/50 px-2.5 py-1.5 text-sm">
                                                <b className="font-medium">{r.name}</b> · {r.builtin ? "방문 감사 메일" : definitionText(r.definition, benefits).actions}
                                            </li>
                                        ))}
                                    </ul>
                                </div>
                            </AlertDialogDescription>
                        </AlertDialogHeader>
                        <AlertDialogFooter>
                            <AlertDialogCancel disabled={busy}>취소</AlertDialogCancel>
                            <Button disabled={busy} onClick={() => void next(step.rules)}>켜기</Button>
                        </AlertDialogFooter>
                    </>
                ) : (
                    <>
                        <AlertDialogHeader>
                            <AlertDialogTitle>켜자마자 바로 보내도록 되어 있어요</AlertDialogTitle>
                            <AlertDialogDescription asChild>
                                <div className="space-y-1.5">
                                    <ul className="space-y-1 text-foreground">
                                        {step.rules.filter((r) => step.counts[r.id] !== undefined).map((r) => (
                                            <li key={r.id} className="rounded-md bg-muted/50 px-2.5 py-1.5 text-sm">
                                                <b className="font-medium">{r.name}</b> · 지금 조건에 맞는 <b>{step.counts[r.id].toLocaleString()}곳</b>에 바로 실행돼요.
                                            </li>
                                        ))}
                                    </ul>
                                    <p>그대로 켤까요?</p>
                                </div>
                            </AlertDialogDescription>
                        </AlertDialogHeader>
                        <AlertDialogFooter>
                            <AlertDialogCancel disabled={busy}>취소</AlertDialogCancel>
                            <Button variant="outline" className="border-border/70" disabled={busy} onClick={() => void enable(step.rules, true)}>바로 보내기 끄고 켜기</Button>
                            <Button variant="destructive" disabled={busy} onClick={() => void enable(step.rules, false)}>그대로 켜기</Button>
                        </AlertDialogFooter>
                    </>
                )}
            </AlertDialogContent>
        </AlertDialog>
    );

    return { requestEnable: (rules: Target[]) => rules.length && setStep({ kind: "confirm", rules }), dialog };
}
