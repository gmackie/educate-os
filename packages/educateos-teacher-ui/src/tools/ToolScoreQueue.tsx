import { useEffect, useRef, useState } from "react";
import { Button, Empty, LayerCard, Text } from "@cloudflare/kumo";
import { CheckCircle, Tray } from "@phosphor-icons/react";
import type { PendingToolScore } from "@educateos/api-client";
import { classLabel } from "../classes/classLabel.ts";
import { useAnnounce } from "../Announcer.tsx";
import { formatDateTime } from "../dates.ts";
import { Loading } from "../Loading.tsx";
import { Problem } from "../Problem.tsx";
import { useLoad } from "../useLoad.ts";
import { DeclineToolScoreDialog } from "./DeclineToolScoreDialog.tsx";
import { isLtiRefusal, type LtiPlatformAccess } from "./ltiPlatform.tsx";

const APPROVE_NOTE = "tool-score-approve-note";

const points = (value: number) => (Number.isInteger(value) ? String(value) : value.toFixed(2).replace(/0+$/, ""));

/** A waiting score with the name the teacher knows the student by. */
interface ReviewItem {
  score: PendingToolScore;
  student: string;
  className?: string | undefined;
}

/**
 * Tool scores waiting for the teacher. A class view limits the list to that class, and the
 * shared approvals screen shows all the teacher's pending scores with their class names.
 */
export const ToolScoreQueue = ({ lti, offeringId }: { lti: LtiPlatformAccess; offeringId?: string }) => {
  const queue = useLoad(`lti-scores:${offeringId ?? "all"}`, async (client): Promise<ReviewItem[] | undefined> => {
    const scores = await lti.client.pendingScores().catch((error: unknown) => {
      if (isLtiRefusal(error)) return undefined;
      throw error;
    });
    if (scores === undefined) return offeringId === undefined ? undefined : [];
    if (offeringId === undefined) {
      if (scores.length === 0) return [];
      const classes = await client.call("teacher.listOfferings");
      const labels = new Map<string, string>(classes.map((entry) => [entry.offering.id, classLabel(entry)]));
      return scores.map((score) => ({
        score,
        student: score.studentName ?? "Student",
        className: labels.get(score.offeringId),
      }));
    }
    const roster = await client.call("teacher.roster", { params: { offeringId } });
    const names = new Map<string, string>(roster.map((entry) => [entry.enrollment.principalId, entry.displayName]));
    return scores
      .filter((score) => score.offeringId === offeringId)
      .map((score) => ({ score, student: names.get(score.studentId) ?? score.studentName ?? "A student no longer in this class" }));
  });
  const [decided, setDecided] = useState<ReadonlySet<string>>(new Set());
  // Where focus goes once a decided score leaves the list: the next one, or the heading when none is left.
  const [focusAfter, setFocusAfter] = useState<{ approvalId: string | undefined } | undefined>(undefined);
  const heading = useRef<HTMLHeadingElement>(null);
  const rows = useRef(new Map<string, HTMLLIElement>());

  useEffect(() => {
    if (focusAfter === undefined) return;
    const target = focusAfter.approvalId === undefined ? undefined : rows.current.get(focusAfter.approvalId);
    (target ?? heading.current)?.focus();
  }, [focusAfter]);

  const waiting = queue.status === "ready" ? (queue.data ?? []).filter((item) => !decided.has(item.score.approvalId)) : [];
  const onDecided = (approvalId: string) => {
    const index = waiting.findIndex((item) => item.score.approvalId === approvalId);
    const next = waiting[index + 1] ?? waiting[index - 1];
    setDecided((previous) => new Set(previous).add(approvalId));
    setFocusAfter({ approvalId: next?.score.approvalId });
  };

  if (queue.status === "ready" && queue.data === undefined) return null;

  return (
    <section aria-labelledby="tool-scores" className="flex flex-col gap-3">
      <Text variant="heading" as="h2">
        <span id="tool-scores" ref={heading} tabIndex={-1} className="outline-none">Tool scores to review</span>
      </Text>
      <Text variant="secondary" size="sm">
        <span id={APPROVE_NOTE}>Approving adds the score to the class gradebook.</span>
      </Text>
      {queue.status === "loading" && <Loading label="Loading tool scores…" />}
      {queue.status === "error" && <Problem error={queue.error} onRetry={queue.reload} />}
      {queue.status === "ready" && waiting.length === 0 && (
        <Empty size="sm" icon={<Tray size={32} aria-hidden />} title="Nothing to review" description="Scores from learning tools appear here for you to approve or decline." />
      )}
      {waiting.length > 0 && (
        <ul className="flex flex-col gap-2">
          {waiting.map((item) => (
            <li
              key={item.score.approvalId}
              tabIndex={-1}
              aria-labelledby={`score-${item.score.approvalId}`}
              className="rounded-lg outline-none focus-visible:ring-2 focus-visible:ring-kumo-brand"
              ref={(element) => {
                if (element === null) rows.current.delete(item.score.approvalId);
                else rows.current.set(item.score.approvalId, element);
              }}
            >
              <ScoreRow lti={lti} item={item} onDecided={onDecided} onReload={queue.reload} />
            </li>
          ))}
        </ul>
      )}
    </section>
  );
};

/** One waiting score, with its approve and decline buttons and what became of the last attempt. */
const ScoreRow = ({ lti, item, onDecided, onReload }: {
  lti: LtiPlatformAccess;
  item: ReviewItem;
  onDecided: (approvalId: string) => void;
  onReload: () => void;
}) => {
  const announce = useAnnounce();
  const [state, setState] = useState<{ status: "idle" } | { status: "sending" } | { status: "failed"; error: unknown }>({ status: "idle" });
  const { score, student } = item;
  const given = `${points(score.scoreGiven)} out of ${points(score.scoreMaximum)}`;
  const summary = `${given} for ${student} from ${score.toolName}`;

  const decide = async (action: () => Promise<unknown>, done: string) => {
    setState({ status: "sending" });
    try {
      await action();
      announce(done);
      onDecided(score.approvalId);
    } catch (error) {
      setState({ status: "failed", error });
    }
  };
  const sending = state.status === "sending";

  return (
    <LayerCard className="flex flex-col gap-3 p-4">
      <div className="flex flex-col gap-1">
        <Text variant="heading" as="h3"><span id={`score-${score.approvalId}`}>{student}</span></Text>
        {item.className !== undefined && <Text variant="secondary" size="sm">{item.className}</Text>}
        <Text>{`${score.toolName} · ${score.lineItem.label}`}</Text>
        <Text>{given}</Text>
        <Text variant="secondary" size="sm">
          Received <time dateTime={score.queuedAt}>{formatDateTime(score.queuedAt)}</time>
        </Text>
        {score.comment !== undefined && <Text variant="secondary" size="sm">{`The tool's comment: ${score.comment}`}</Text>}
      </div>
      {state.status === "failed" && <Problem error={state.error} onRetry={onReload} />}
      <div className="flex flex-wrap gap-2">
        <Button
          variant="primary"
          icon={<CheckCircle aria-hidden />}
          aria-label={`Approve ${summary}`}
          aria-describedby={APPROVE_NOTE}
          loading={sending}
          onClick={() => void decide(
            () => lti.client.approveScore(score.approvalId, score.digest),
            `Approved ${summary}. The score is in the gradebook.`,
          )}
        >
          Approve
        </Button>
        <DeclineToolScoreDialog
          summary={summary}
          busy={sending}
          onDecline={(reason) => void decide(() => lti.client.declineScore(score.approvalId, reason), `Declined ${summary}.`)}
        />
      </div>
    </LayerCard>
  );
};
