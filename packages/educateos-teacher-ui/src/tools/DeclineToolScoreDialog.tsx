import { useState } from "react";
import { Button, Dialog, InputArea } from "@cloudflare/kumo";
import { XCircle } from "@phosphor-icons/react";

/** The longest decline reason the district accepts. */
const MAX_REASON = 500;

/** Declining a score a tool sent, with the reason the district records beside it. It is never recorded as the tool's result. */
export const DeclineToolScoreDialog = ({ summary, busy, onDecline }: {
  /** The score, the student and the tool, such as "8 out of 10 for Amara Okafor from Geometry Lab". */
  summary: string;
  busy: boolean;
  onDecline: (reason: string) => void;
}) => {
  const [reason, setReason] = useState("");
  const trimmed = reason.trim();
  return (
    <Dialog.Root onOpenChange={(open) => open || setReason("")}>
      <Dialog.Trigger
        render={(props) => (
          <Button {...props} variant="secondary-destructive" icon={<XCircle aria-hidden />} loading={busy} aria-label={`Decline ${summary}`}>
            Decline
          </Button>
        )}
      />
      <Dialog className="flex flex-col gap-4 p-6" size="lg">
        <Dialog.Title className="text-lg font-semibold">Decline this score?</Dialog.Title>
        <Dialog.Description>{`${summary} won't be recorded as the tool's result.`}</Dialog.Description>
        <InputArea label="Reason" description="Recorded with your decision." maxLength={MAX_REASON} value={reason} onValueChange={setReason} />
        <div className="flex flex-wrap justify-end gap-2">
          <Dialog.Close render={(props) => <Button {...props}>Cancel</Button>} />
          <Dialog.Close
            render={(props) => (
              <Button {...props} variant="destructive" disabled={trimmed === "" || trimmed.length > MAX_REASON} onClick={() => onDecline(trimmed)}>
                Decline score
              </Button>
            )}
          />
        </div>
      </Dialog>
    </Dialog.Root>
  );
};
