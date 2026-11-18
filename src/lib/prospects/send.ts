/**
 * 잠재리드 자동 메일 한 통 — 그 기업에 콜드메일을 보낸 주소로, 사업부 서명·수신거부 꼬리말·열람/클릭 추적을 붙여 보낸다.
 * 수신거부·회신·반송이 있으면 보내지 않는다(blocked). 발신 한도·명단 보류면 나중에 다시(deferred).
 */
import { queryClient } from "../db";
import { normalizeEmail } from "../deep-visitor-alert-rules";

type Conn = Awaited<ReturnType<typeof queryClient.reserve>>;
export const PROSPECT_TRIGGER = "prospect";

export type SendOutcome =
    | { kind: "sent"; logId: number }
    | { kind: "failed"; logId: number; reason: string }
    | { kind: "uncertain"; logId: number }
    | { kind: "blocked"; reason: string }
    | { kind: "deferred"; reason: string };

export async function sendProspectEmail(
    conn: Conn,
    input: { orgId: string; workspaceId: number; recordId: number; email: string; subject: string; html: string },
): Promise<SendOutcome> {
    const [mail, sender, limits, unsub, replies, holds, clicks, replyRules] = await Promise.all([
        import("../nhn-email"),
        import("../email-sender-resolver"),
        import("../email-sender-limit"),
        import("../email-unsubscribe"),
        import("../email-reply-guard"),
        import("../partition-hold"),
        import("../email-click-tracking"),
        import("../email-reply-rules"),
    ]);
    const [cold] = await conn<{ id: number; partition_id: number | null; sender_profile_id: number | null; sender_email: string | null }[]>`
        SELECT id, partition_id, sender_profile_id, sender_email FROM email_send_logs
        WHERE org_id = ${input.orgId} AND record_id = ${input.recordId} AND status = 'sent'
          AND trigger_type IS DISTINCT FROM ${PROSPECT_TRIGGER}
        ORDER BY sent_at DESC NULLS LAST, id DESC LIMIT 1`;
    if (!cold) return { kind: "blocked", reason: "콜드메일 발송 기록 없음" };

    if (await unsub.isUnsubscribed(input.workspaceId, input.email)) return { kind: "blocked", reason: "수신거부" };
    const replyEmail = replyRules.normalizeReplyAddress(input.email);
    const [reply] = await conn<{ id: number }[]>`SELECT id FROM email_replies WHERE org_id = ${input.orgId} AND workspace_id = ${input.workspaceId}
        AND kind = 'human' AND (contact_email = ${replyEmail} OR matched_recipient = ${replyEmail}) LIMIT 1`;
    if (reply) return { kind: "blocked", reason: "회신한 기업" };
    if (await replies.findReplyStop(input.orgId, input.workspaceId, input.email)) return { kind: "blocked", reason: "회신·반송" };
    if (cold.partition_id !== null && (await holds.getActiveHold(input.orgId, cold.partition_id, "bulk")))
        return { kind: "deferred", reason: "명단 발송 보류 중" };

    const config = await mail.getEmailConfig(input.orgId);
    const client = await mail.getEmailClient(input.orgId);
    if (!client) return { kind: "deferred", reason: "메일 발송 설정 없음" };
    const claim = await limits.claimSender(input.orgId, { mode: "fixed", ids: [cold.sender_profile_id], config, spreadDeferrals: true, purpose: "bulk" });
    if (!claim.ok) return { kind: "deferred", reason: "발신 주소 한도" };
    const slot = claim.slot;
    let released = false;
    const release = async () => {
        if (!released) {
            released = true;
            await limits.releaseSenderSlot(slot);
        }
    };
    const fromEmail = slot.sender.fromEmail;
    if (!fromEmail || (cold.sender_email && normalizeEmail(fromEmail) !== normalizeEmail(cold.sender_email))) {
        await release();
        return { kind: "deferred", reason: "콜드메일 발신 주소를 쓸 수 없음" };
    }

    let logId: number | null = null;
    try {
        const signature = await sender.resolveSignature(input.orgId, { config, workspaceId: input.workspaceId });
        const token = unsub.generateUnsubscribeToken();
        let body = input.html;
        if (signature) body = mail.appendSignature(body, signature);
        body = unsub.appendUnsubscribeFooter(body, unsub.buildUnsubscribeUrl(token));
        const [log] = await conn<{ id: number }[]>`
            INSERT INTO email_send_logs (org_id, partition_id, record_id, recipient_email, subject, body, status, trigger_type, parent_log_id,
                sent_at, unsubscribe_token, sender_profile_id, sender_email, open_tracked)
            VALUES (${input.orgId}, ${cold.partition_id}, ${input.recordId}, ${input.email}, ${input.subject}, ${body}, 'uncertain', ${PROSPECT_TRIGGER},
                ${cold.id}, ${new Date().toISOString()}, ${token}, ${slot.sender.profileId}, ${fromEmail}, true)
            RETURNING id`;
        logId = log.id;
        const result = await client.sendEachMail({
            senderAddress: fromEmail,
            senderName: slot.sender.fromName,
            title: input.subject,
            body: clicks.applyEmailTracking(body, logId),
            receiverList: [{ receiveMailAddr: input.email, receiveType: "MRT0" }],
            customHeaders: unsub.buildListUnsubscribeHeaders(token),
        }, { workspaceId: input.workspaceId });
        const recipient = result.data?.results?.find((r) => normalizeEmail(r.receiveMailAddr) === normalizeEmail(input.email));
        const accepted = result.header.isSuccessful && !!result.data?.requestId && recipient?.resultCode === 0;
        const rejected = !accepted && ((!result.header.isSuccessful && result.header.resultCode < 500 && ![408, 429].includes(result.header.resultCode)) || (!!recipient && recipient.resultCode !== 0));
        if (rejected) await release();
        if (!accepted && !rejected) return { kind: "uncertain", logId };
        const message = recipient?.resultMessage ?? result.header.resultMessage ?? null;
        await conn`UPDATE email_send_logs SET status = ${accepted ? "sent" : "failed"}, request_id = ${result.data?.requestId ?? null},
            result_code = ${String(recipient?.resultCode ?? result.header.resultCode)}, result_message = ${message}
            WHERE id = ${logId} AND org_id = ${input.orgId}`;
        return accepted ? { kind: "sent", logId } : { kind: "failed", logId, reason: message ?? "발송 실패" };
    } catch (error) {
        if (logId === null) {
            await release();
            throw error;
        }
        // 기록 뒤 오류는 결과 미확인 — 다시 보내지 않는다
        return { kind: "uncertain", logId };
    }
}
