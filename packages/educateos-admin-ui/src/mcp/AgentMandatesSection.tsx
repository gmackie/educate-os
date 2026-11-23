import { useState } from "react";
import { Badge, Banner, Button, Empty, InlineCopyText, InputArea, LayerCard, Table, Text } from "@cloudflare/kumo";
import { Prohibit, Signature, Warning } from "@phosphor-icons/react";
import type { RouteResponse } from "@educateos/api-client";
import { useAdminClient } from "../app/AdminClientContext.tsx";
import { useAnnounce } from "../app/Announcer.tsx";
import { ConfirmDialog } from "../app/ConfirmDialog.tsx";
import { LoadState } from "../app/LoadState.tsx";
import { TableScroll } from "../app/TableScroll.tsx";
import { errorMessage, useLoad } from "../app/useLoad.ts";
import { readMandateInput, type MandatePreview } from "./mandateInput.ts";

type Revocation = RouteResponse<"admin.revokeAgentMandate">;

const when = (iso: string | number) => new Date(iso).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" });
const shortDigest = (digest: string) => `${digest.slice(0, 12)}…${digest.slice(-6)}`;
const byWhom = (via: Revocation["via"]) => (via === "admin" ? "District admin" : "Its subject");

const PreviewList = ({ preview }: { preview: MandatePreview }) => (
  <dl className="grid gap-x-4 gap-y-2 text-sm sm:grid-cols-[max-content_1fr]" aria-label="Mandate preview">
    <dt className="text-kumo-subtle">Issuer</dt><dd className="break-all font-mono">{preview.issuer}</dd>
    <dt className="text-kumo-subtle">Subject</dt><dd className="break-all font-mono">{preview.subject}</dd>
    <dt className="text-kumo-subtle">Delegate</dt><dd className="break-all font-mono">{preview.delegate}</dd>
    <dt className="text-kumo-subtle">Actions</dt><dd className="break-all">{preview.actions.join(", ") || "None"}</dd>
    <dt className="text-kumo-subtle">Resources</dt><dd className="break-all">{preview.resources.join(", ") || "None"}</dd>
    <dt className="text-kumo-subtle">Purposes</dt><dd className="break-all">{preview.purposes.join(", ") || "None"}</dd>
    <dt className="text-kumo-subtle">Expires</dt>
    <dd>{when(preview.validUntil)}{preview.validUntil <= Date.now() ? " (already expired)" : ""}</dd>
  </dl>
);

/**
 * Attest agent mandate revocation (ADR-0017): the district's revocations, newest first, and a form
 * that revokes one by its payload digest or by the mandate itself. A pasted mandate stays in this
 * component's state only, is sent once to the district, and is cleared once revoked.
 */
export const AgentMandatesSection = () => {
  const client = useAdminClient();
  const announce = useAnnounce();
  const revocations = useLoad("admin-agent-mandates", (c) => c.call("admin.agentMandateRevocations"));
  const [text, setText] = useState("");
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const [outcome, setOutcome] = useState<{ record: Revocation; alreadyRevoked: boolean }>();

  const input = readMandateInput(text);
  const known = revocations.status === "ready" ? revocations.data : [];

  const revoke = async () => {
    setConfirming(false);
    if (input.kind !== "digest" && input.kind !== "jws") return;
    setBusy(true);
    setError(undefined);
    setOutcome(undefined);
    try {
      const record = await client.call("admin.revokeAgentMandate", {
        body: input.kind === "digest" ? { digest: input.digest } : { mandate: input.jws },
      });
      const alreadyRevoked = ("alreadyRevoked" in record && record.alreadyRevoked === true)
        || known.some((r) => r.digest === record.digest);
      setOutcome({ record, alreadyRevoked });
      setText("");
      announce(alreadyRevoked ? "That agent mandate was already revoked." : "Revoked the agent mandate. Its next MCP call will be refused.");
      revocations.reload();
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <section aria-labelledby="mcp-agent-mandates" className="flex flex-col gap-3">
      <div className="flex items-center gap-2">
        <Signature size={20} aria-hidden />
        <Text as="h3" variant="heading" id="mcp-agent-mandates">Agent mandates</Text>
      </div>
      <Text variant="secondary">
        An agent mandate lets an AI agent act for a person through MCP. Revoking one takes effect immediately: the district checks
        revocations on every MCP call, so the agent's next call is refused. A revocation is permanent and cannot be undone.
        Only the mandate's digest, who revoked it and when are kept; the mandate itself is never stored.
      </Text>

      <LayerCard className="flex flex-col gap-3 p-4">
        <InputArea
          label="Mandate digest or mandate"
          description="Paste the mandate's 64-character payload digest, or the mandate itself (a compact JWS). A pasted mandate is decoded here so you can check it, and is not saved."
          rows={3}
          className="font-mono"
          autoComplete="off"
          spellCheck={false}
          value={text}
          onChange={(event) => { setText(event.target.value); setOutcome(undefined); }}
          {...(input.kind === "invalid" ? { error: input.message } : {})}
        />
        {input.kind === "jws" && (
          <div className="flex flex-col gap-2 rounded-md border border-kumo-line p-3">
            <Text as="h4" variant="heading">This mandate</Text>
            <PreviewList preview={input.preview} />
          </div>
        )}
        <div>
          <Button
            variant="destructive"
            icon={<Prohibit aria-hidden />}
            disabled={(input.kind !== "digest" && input.kind !== "jws") || busy}
            loading={busy}
            onClick={() => setConfirming(true)}
          >
            Revoke mandate
          </Button>
        </div>
        {error !== undefined && <Banner variant="error" icon={<Warning weight="fill" />} title="Could not revoke the mandate" description={error} />}
        {outcome !== undefined && (
          <Banner
            variant={outcome.alreadyRevoked ? "alert" : "default"}
            title={outcome.alreadyRevoked ? "Already revoked" : "Mandate revoked"}
            description={outcome.alreadyRevoked
              ? `Mandate ${shortDigest(outcome.record.digest)} was already revoked on ${when(outcome.record.revokedAt)}.`
              : `Mandate ${shortDigest(outcome.record.digest)} is revoked. Its next MCP call will be refused.`}
          />
        )}
      </LayerCard>

      <ConfirmDialog
        open={confirming}
        title="Revoke this agent mandate?"
        confirmLabel="Revoke permanently"
        onConfirm={() => void revoke()}
        onCancel={() => setConfirming(false)}
      >
        {input.kind === "digest" && <Text>Mandate digest <span className="break-all font-mono">{input.digest}</span></Text>}
        {input.kind === "jws" && <PreviewList preview={input.preview} />}
        <Text>The agent's next MCP call under this mandate, or any mandate delegated from it, will be refused. This cannot be undone.</Text>
      </ConfirmDialog>

      <LoadState loaded={revocations} what="agent mandate revocations" onRetry={revocations.reload}>
        {(list) => list.length === 0 ? (
          <LayerCard className="p-4">
            <Empty size="sm" title="No mandates revoked" description="Revoked agent mandates will be listed here." />
          </LayerCard>
        ) : (
          <TableScroll label="Revoked agent mandates">
            <Table>
              <caption className="sr-only">Revoked agent mandates</caption>
              <Table.Header>
                <Table.Row>
                  <Table.Head>Digest</Table.Head>
                  <Table.Head>Revoked by</Table.Head>
                  <Table.Head>Authority</Table.Head>
                  <Table.Head>Revoked</Table.Head>
                </Table.Row>
              </Table.Header>
              <Table.Body>
                {list.toSorted((a, b) => b.revokedAt.localeCompare(a.revokedAt)).map((r) => (
                  <Table.Row key={r.digest}>
                    <Table.Cell>
                      <InlineCopyText value={r.digest} variant="mono-secondary" title={r.digest} labels={{ copyAction: `Copy digest ${shortDigest(r.digest)}` }}>
                        {shortDigest(r.digest)}
                      </InlineCopyText>
                    </Table.Cell>
                    <Table.Cell><span className="font-mono text-xs">{r.revokedBy}</span></Table.Cell>
                    <Table.Cell><Badge variant={r.via === "admin" ? "primary" : "neutral"}>{byWhom(r.via)}</Badge></Table.Cell>
                    <Table.Cell>{when(r.revokedAt)}</Table.Cell>
                  </Table.Row>
                ))}
              </Table.Body>
            </Table>
          </TableScroll>
        )}
      </LoadState>
    </section>
  );
};
