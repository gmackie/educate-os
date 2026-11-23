import { useState } from "react";
import { Badge, Banner, Button, Empty, LayerCard, Table, Text } from "@cloudflare/kumo";
import { Check, Info, Medal } from "@phosphor-icons/react";
import { useAnnounce } from "../Announcer.tsx";
import { classLabel } from "../classes/classLabel.ts";
import { useDistrictApi } from "../DistrictApi.tsx";
import { Loading } from "../Loading.tsx";
import { PageHeading } from "../PageHeading.tsx";
import { Problem } from "../Problem.tsx";
import { Refused } from "../Refused.tsx";
import type { CompetencyAttainment, LearningGoal, RosterEntry, TeachingOffering } from "../types.ts";
import { useSteadyLoad } from "../useSteadyLoad.ts";
import { competencyLabel, proposerText, STATUS_TEXT } from "./attainmentText.ts";
import { RecordAttainmentForm } from "./RecordAttainmentForm.tsx";
import { WithdrawAttainmentDialog } from "./WithdrawAttainmentDialog.tsx";

/**
 * A class's competency records (ADR-0009 A2): which students attained which of the class's learning
 * goals, whether each is only suggested, approved or withdrawn, and who recorded it. Only approved
 * records reach a student's learner record (CLR), so a suggestion from a co-teacher or an AI agent
 * waits here for the teacher.
 */
export const CompetenciesPage = ({ teaching }: { teaching: TeachingOffering }) => {
  const client = useDistrictApi();
  const announce = useAnnounce();
  const offeringId = teaching.offering.id;
  const loaded = useSteadyLoad(`competencies:${offeringId}`, async (c) => {
    const [attainments, roster, goals, me] = await Promise.all([
      c.call("teacher.competencyAttainments", { params: { offeringId } }),
      c.call("teacher.roster", { params: { offeringId } }),
      c.call("teacher.learningGoals", { params: { offeringId } }),
      c.call("me.get"),
    ]);
    return { attainments, roster, goals, me: me.principalId };
  });
  const [busy, setBusy] = useState<string>();
  const [actionError, setActionError] = useState<unknown>();

  const act = async (key: string, run: () => Promise<CompetencyAttainment>, done: (record: CompetencyAttainment) => string) => {
    setBusy(key);
    setActionError(undefined);
    try {
      const record = await run();
      announce(done(record));
      loaded.reload();
      return true;
    } catch (error) {
      setActionError(error);
      return false;
    } finally {
      setBusy(undefined);
    }
  };

  const data = loaded.data;
  if (data === undefined) {
    return (
      <div className="flex flex-col gap-4">
        <PageHeading>{`Competencies · ${classLabel(teaching)}`}</PageHeading>
        {loaded.error === undefined
          ? <Loading label="Loading competency records…" />
          : <Problem error={loaded.error} onRetry={loaded.reload} />}
      </div>
    );
  }

  const nameOf = (principalId: string) =>
    data.roster.find((entry) => entry.enrollment.principalId === principalId)?.displayName ?? "A former student";
  const students = data.roster.filter((entry) => entry.enrollment.role === "student" && entry.enrollment.status === "active");
  const rows = data.attainments.toSorted((a, b) =>
    nameOf(a.studentPrincipalId).localeCompare(nameOf(b.studentPrincipalId)) || a.competency.code.localeCompare(b.competency.code));
  const waiting = data.attainments.filter((a) => a.status === "suggested").length;

  const record = (studentId: RosterEntry["enrollment"]["principalId"], goal: LearningGoal) => act(
    "record",
    () => client.call("teacher.recordCompetencyAttainment", {
      params: { offeringId },
      body: { studentId, frameworkKey: goal.frameworkKey, competencyUri: goal.competencyUri },
    }),
    (r) => `Recorded ${competencyLabel(r.competency)} for ${nameOf(r.studentPrincipalId)}.`,
  );
  const approve = (a: CompetencyAttainment) => void act(
    a.id,
    () => client.call("teacher.approveCompetencyAttainment", { params: { offeringId, attainmentId: a.id } }),
    (r) => `Approved ${competencyLabel(r.competency)} for ${nameOf(r.studentPrincipalId)}. It now appears in their learner record.`,
  );
  const withdraw = (a: CompetencyAttainment) => void act(
    a.id,
    () => client.call("teacher.withdrawCompetencyAttainment", { params: { offeringId, attainmentId: a.id } }),
    (r) => `Withdrew ${competencyLabel(r.competency)} for ${nameOf(r.studentPrincipalId)}.`,
  );

  return (
    <div className="flex flex-col gap-6">
      <PageHeading>{`Competencies · ${classLabel(teaching)}`}</PageHeading>
      <Banner
        variant="default"
        icon={<Info aria-hidden />}
        title="Only approved competencies appear in a student's learner record (CLR)"
        description="When you record one yourself it counts straight away. One suggested by a co-teacher or an AI agent counts only once you approve it. A withdrawn one is kept here but never counts."
      />
      {loaded.error !== undefined && <Problem error={loaded.error} onRetry={loaded.reload} />}
      {actionError !== undefined && (
        <Refused
          error={actionError}
          title="The district didn't allow that"
          hint="Co-teachers, other staff and AI agents can only suggest a competency; a teacher of the class records, approves and withdraws them."
        />
      )}

      <section aria-labelledby="competency-records" className="flex flex-col gap-3">
        <div className="flex flex-wrap items-center gap-2">
          <Text as="h2" variant="heading" id="competency-records">Records</Text>
          {waiting > 0 && <Badge variant="warning">{`${waiting} waiting for you`}</Badge>}
        </div>
        {rows.length === 0 ? (
          <Empty
            icon={<Medal size={32} aria-hidden />}
            title="No competency records yet"
            description="Record a competency below when a student shows it. Suggestions from co-teachers or AI agents will also wait here for you."
          />
        ) : (
          <LayerCard className="overflow-x-auto p-0">
            <Table>
              <caption className="sr-only">{`Competency records in ${classLabel(teaching)}`}</caption>
              <Table.Header>
                <Table.Row>
                  <Table.Head>Student</Table.Head>
                  <Table.Head>Competency</Table.Head>
                  <Table.Head>State</Table.Head>
                  <Table.Head>Recorded by</Table.Head>
                  <Table.Head>Actions</Table.Head>
                </Table.Row>
              </Table.Header>
              <Table.Body>
                {rows.map((a) => {
                  const student = nameOf(a.studentPrincipalId);
                  const label = competencyLabel(a.competency);
                  return (
                    <Table.Row key={a.id}>
                      <Table.Cell>{student}</Table.Cell>
                      <Table.Cell className="min-w-64">
                        <span className="font-medium">{label}</span>
                        <span className="block text-sm text-kumo-subtle">{a.competency.statement}</span>
                      </Table.Cell>
                      <Table.Cell><Badge variant={STATUS_TEXT[a.status].variant}>{STATUS_TEXT[a.status].label}</Badge></Table.Cell>
                      <Table.Cell>{proposerText(a, data.me, data.roster)}</Table.Cell>
                      <Table.Cell>
                        <div className="flex flex-wrap gap-2">
                          {a.status === "suggested" && (
                            <Button
                              size="sm"
                              variant="primary"
                              icon={<Check aria-hidden />}
                              disabled={busy !== undefined}
                              loading={busy === a.id}
                              aria-label={`Approve ${label} for ${student}`}
                              onClick={() => approve(a)}
                            >
                              Approve
                            </Button>
                          )}
                          {a.status !== "withdrawn" && (
                            <WithdrawAttainmentDialog student={student} competency={label} busy={busy === a.id} onWithdraw={() => withdraw(a)} />
                          )}
                        </div>
                      </Table.Cell>
                    </Table.Row>
                  );
                })}
              </Table.Body>
            </Table>
          </LayerCard>
        )}
      </section>

      <section aria-labelledby="competency-record" className="flex flex-col gap-3">
        <Text as="h2" variant="heading" id="competency-record">Record a competency</Text>
        <RecordAttainmentForm
          students={students}
          goals={data.goals.goals}
          approvedReleases={data.goals.approvedReleases}
          attainments={data.attainments}
          busy={busy === "record"}
          onRecord={record}
        />
      </section>
    </div>
  );
};
