import { Button, Dialog } from "@cloudflare/kumo";

/**
 * The confirmation before withdrawing a competency record. Withdrawing cannot be undone (the teacher
 * records it again instead), so it says plainly what changes for the student's learner record.
 */
export const WithdrawAttainmentDialog = ({ student, competency, busy, onWithdraw }: {
  student: string;
  competency: string;
  busy: boolean;
  onWithdraw: () => void;
}) => (
  <Dialog.Root>
    <Dialog.Trigger
      render={(props) => (
        <Button {...props} size="sm" variant="secondary-destructive" loading={busy} aria-label={`Withdraw ${competency} for ${student}`}>
          Withdraw
        </Button>
      )}
    />
    <Dialog className="flex flex-col gap-4 p-6" size="lg">
      <Dialog.Title className="text-lg font-semibold">{`Withdraw ${competency} for ${student}?`}</Dialog.Title>
      <Dialog.Description>
        {`It stays in this class's records, marked withdrawn, and no longer appears in ${student}'s learner record (CLR). A learner record already issued with it stays valid until a district administrator revokes it. To count it again, record it again.`}
      </Dialog.Description>
      <div className="flex flex-wrap justify-end gap-2">
        <Dialog.Close render={(props) => <Button {...props}>Cancel</Button>} />
        <Dialog.Close render={(props) => <Button {...props} variant="destructive" onClick={onWithdraw}>Yes, withdraw</Button>} />
      </div>
    </Dialog>
  </Dialog.Root>
);
