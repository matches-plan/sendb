import { redirect } from "next/navigation";

// 고객 여정 페이지는 없앴다 (잠재리드너처링·잠재리드리스트로 대체) — 예전 주소로 들어오면 잠재리드리스트로 보낸다
export default function Page() {
    redirect("/leadgen/prospects");
}
