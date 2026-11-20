export function duration(seconds: number) {
    if (seconds < 60) return `${seconds}초`;
    const m = Math.round(seconds / 60);
    return m < 60 ? `${m}분` : `${Math.floor(m / 60)}시간 ${m % 60}분`;
}
const KST = { timeZone: "Asia/Seoul" } as const;
export function ago(iso: string, now = Date.now()) {
    const d = Math.floor((now - Date.parse(iso)) / 86_400_000);
    if (d <= 0) return "오늘";
    if (d === 1) return "어제";
    if (d < 30) return `${d}일 전`;
    return `${Math.floor(d / 30)}달 전`;
}
export const dateTime = (iso: string) => new Date(iso).toLocaleString("ko-KR", { ...KST, month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit" });
export const dateOnly = (iso: string) => new Date(iso).toLocaleDateString("ko-KR", { ...KST, month: "numeric", day: "numeric" });
export const pct = (a: number, n: number) => (n ? `${(Math.round((a / n) * 1000) / 10).toLocaleString()}%` : "-");
/** 주소에서 경로만 ("https://a.com/x?q=1" → "/x") */
export function pathOf(url: string | null | undefined) {
    const rest = (url ?? "").trim().replace(/^[a-z][a-z0-9+.-]*:\/\/[^/]+/i, "");
    return rest.split("?")[0].split("#")[0] || "/";
}
/** 한국 날짜 "2026-11-19" */
export const kstDay = (iso: string | number) => new Date(new Date(iso).getTime() + 9 * 3_600_000).toISOString().slice(0, 10);
/** 기한 → "오늘" · "D-2" · "3일 지남" */
export function dday(dueIso: string, now = Date.now()) {
    const d = Math.round((Date.parse(`${kstDay(dueIso)}T00:00:00Z`) - Date.parse(`${kstDay(now)}T00:00:00Z`)) / 86_400_000);
    return { days: d, label: d === 0 ? "오늘" : d > 0 ? `D-${d}` : `${-d}일 지남` };
}
/** 달력에서 고른 날 → 그날 18시(한국) */
export const dueOfDay = (day: string) => new Date(`${day}T18:00:00+09:00`).toISOString();
export const tomorrowKst = () => kstDay(Date.now() + 86_400_000);
