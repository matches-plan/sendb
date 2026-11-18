import { createJourneyScheduler } from "../customer-journey-scheduler";
import { isProductionServer } from "../deep-visitor-alert-rules";
import type { RunStats } from "./engine";

const server = globalThis as typeof globalThis & { __sendbProspectScheduler?: ReturnType<typeof createJourneyScheduler<RunStats>> };

/** 운영 서버에서 5분마다 잠재리드 규칙을 돌린다 (PROSPECT_AUTOMATION=off면 끈다). 켜진 규칙이 없으면 아무것도 하지 않는다 */
export function startProspectScheduler() {
    if (server.__sendbProspectScheduler || !isProductionServer(process.env) || process.env.PROSPECT_AUTOMATION === "off") return;
    server.__sendbProspectScheduler = createJourneyScheduler<RunStats>({
        firstDelayMs: 60_000,
        failureLabel: "잠재리드 자동화 실패",
        run: async () => (await import("./engine")).runProspectAutomation(),
        onResult: (r) => { if (r.matched || r.executed || r.skipped) console.info("[prospects] 처리", JSON.stringify(r)); },
        onError: (e) => console.error("[prospects] 처리 실패 — 5분 뒤 다시 시도", e),
    });
}
