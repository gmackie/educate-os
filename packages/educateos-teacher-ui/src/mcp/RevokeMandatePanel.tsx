import { useState } from "react";
import { Banner, Button, Dialog, InputArea, LayerCard, Text } from "@cloudflare/kumo";
import { Prohibit, SealWarning, Warning } from "@phosphor-icons/react";
import type { RouteResponse } from "@educateos/api-client";
import { useAnnounce } from "../Announcer.tsx";
import { useDistrictApi } from "../DistrictApi.tsx";
import { Refused } from "../Refused.tsx";
import { useLoad } from "../useLoad.ts";
import { previewMandate, type MandatePreview } from "./mandatePreview.ts";

type Revocation = RouteResponse<"teacher.revokeAgentMandate">;

const when = (date: Date) => date.toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" });

const PREVIEW_PROBLEM = {
  "not-jws": "That isn't a mandate. Paste the whole mandate your AI agent was given: three parts separated by dots.",
  "not-mandate": "That is signed, but it isn't an agent mandate. Check you copied the mandate rather than a token or approval.",
} as const;

const List = ({ items, none }: { items: readonly string[]; none: string }) =>
  items.length === 0
    ? <Text variant="secondary">{none}</Text>
    : <ul className="flex flex-col gap-0.5">{items.map((item) => <li key={item} className="font-mono text-xs break-all">{item}</li>)}</ul>;

const Details = ({ mandate, me }: { mandate: MandatePreview; me: string | undefined }) => {
  const expired = mandate.validUntil.getTime() <= Date.now();
  return (
    <div className="flex flex-col gap-3">
      <dl className="grid gap-x-4 gap-y-2 sm:grid-cols-[max-content_1fr]">
        <dt className="font-medium">AI agent</dt>
        <dd className="font-mono text-sm break-all">{mandate.delegate}</dd>
        <dt className="font-medium">May do</dt>
        <dd><List items={mandate.actions} none="Nothing" /></dd>
        <dt className="font-medium">On</dt>
        <dd><List items={mandate.resources} none="Nothing" /></dd>
        <dt className="font-medium">For</dt>
        <dd><List items={mandate.purposes} none="Any purpose it names" /></dd>
        <dt className="font-medium">Expires</dt>
        <dd>{expired ? `${when(mandate.validUntil)} (already expired)` : when(mandate.validUntil)}</dd>
      </dl>
      {me !== undefined && mandate.subject !== me && (
        <Banner
          variant="alert"
          icon={<Warning aria-hidden />}
          title="This mandate wasn't issued for you"
          description="You can revoke only mandates that name you. Ask a district administrator to revoke someone else's."
        />
      )}
    </div>
  );
};

/**
 * Revoking an Attest agent mandate (ADR-0017) the teacher gave an AI agent. The teacher pastes the
 * mandate, sees what it allows before confirming, and the district ends it from the agent's very
 * next call. The pasted mandate is a credential: it lives only in this component's state, is never
 * logged, stored or announced, and is cleared once revoked.
 */
export const RevokeMandatePanel = () => {
  const client = useDistrictApi();
  const announce = useAnnounce();
  const me = useLoad("me", (c) => c.call("me.get"));
  const [jws, setJws] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>();
  const [revoked, setRevoked] = useState<Revocation>();
  const [confirming, setConfirming] = useState(false);

  const preview = jws.trim() === "" ? undefined : previewMandate(jws);
  const mandate = preview?.ok === true ? preview.mandate : undefined;
  const myId = me.status === "ready" ? me.data.principalId : undefined;

  const revoke = async () => {
    setConfirming(false);
    setBusy(true);
    setError(undefined);
    try {
      const result = await client.call("teacher.revokeAgentMandate", { body: { mandate: jws.trim() } });
      setRevoked(result);
      setJws("");
      announce("Revoked the agent mandate. The agent can no longer use it.");
    } catch (e) {
      setError(e);
    } finally {
      setBusy(false);
    }
  };

  return (
    <section aria-labelledby="teacher-mcp-mandates" className="flex flex-col gap-3">
      <div className="flex items-center gap-2">
        <Prohibit size={20} aria-hidden />
        <Text as="h2" variant="heading" id="teacher-mcp-mandates">Revoke an agent mandate</Text>
      </div>
      <Text variant="secondary">
        If you gave an AI agent a signed mandate to act for you, paste it here to end it. The agent loses it on its very next
        call, and it can't be turned back on. The district keeps only a fingerprint of it, never its contents.
      </Text>
      {revoked !== undefined && (
        <Banner
          variant="default"
          icon={<SealWarning aria-hidden />}
          title="Mandate revoked"
          description={`Revoked ${when(new Date(revoked.revokedAt))}${revoked.via === "admin" ? " by a district administrator" : ""}. The agent can no longer use it. Fingerprint: ${revoked.digest.slice(0, 12)}…`}
        />
      )}
      {error !== undefined && (
        <Refused error={error} title="The district didn't revoke it" hint="A district administrator can revoke a mandate issued for someone else." />
      )}
      <LayerCard className="flex flex-col gap-4 p-4">
        <InputArea
          label="Agent mandate"
          description="Read here in your browser only, to show you what it allows. It is sent to your district only when you revoke it."
          value={jws}
          autoResize
          minRows={3}
          maxRows={8}
          autoComplete="off"
          spellCheck={false}
          className="font-mono text-xs"
          {...(preview?.ok === false ? { error: PREVIEW_PROBLEM[preview.problem] } : {})}
          onValueChange={(value) => {
            setJws(value);
            setRevoked(undefined);
            setError(undefined);
          }}
        />
        {mandate !== undefined && <Details mandate={mandate} me={myId} />}
        {/* Controlled: the trigger is disabled while the request runs, which would otherwise keep the dialog from closing. */}
        <Dialog.Root open={confirming} onOpenChange={setConfirming}>
          <Dialog.Trigger
            render={(props) => (
              <Button {...props} variant="secondary-destructive" className="self-start" disabled={mandate === undefined || busy} loading={busy}>
                Revoke mandate
              </Button>
            )}
          />
          <Dialog className="flex flex-col gap-4 p-6" size="lg">
            <Dialog.Title className="text-lg font-semibold">Revoke this mandate?</Dialog.Title>
            <Dialog.Description>
              {`${mandate?.delegate ?? "The agent"} will no longer be able to act for you with it, from its next call. Any mandate it handed on from this one stops working too. This can't be undone; to let the agent act for you again, issue it a new mandate.`}
            </Dialog.Description>
            <div className="flex flex-wrap justify-end gap-2">
              <Dialog.Close render={(props) => <Button {...props}>Cancel</Button>} />
              <Button variant="destructive" onClick={() => void revoke()}>Yes, revoke</Button>
            </div>
          </Dialog>
        </Dialog.Root>
      </LayerCard>
    </section>
  );
};
