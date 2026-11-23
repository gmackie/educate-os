import { useState } from "react";
import { Button, LayerCard, Select, Text } from "@cloudflare/kumo";
import { Plus } from "@phosphor-icons/react";
import { LEARNING_STANDARDS_HREF } from "../activities/LearningGoalPicker.tsx";
import { goalKey, goalLabel } from "../activities/activityForm.ts";
import type { CompetencyAttainment, LearningGoal, RosterEntry } from "../types.ts";

type StudentId = RosterEntry["enrollment"]["principalId"];

/**
 * Recording that a student attained one of the class's learning goals. A goal the student already
 * has an open (suggested or approved) record of is not offered again, since the district refuses a
 * second one.
 */
export const RecordAttainmentForm = ({ students, goals, approvedReleases, attainments, busy, onRecord }: {
  /** The class's actively enrolled students. */
  students: readonly RosterEntry[];
  goals: readonly LearningGoal[];
  /** How many standards releases the district approved at all, to tell "none approved" from "none fit". */
  approvedReleases: number;
  attainments: readonly CompetencyAttainment[];
  busy: boolean;
  /** Records it; resolves true once recorded, so the form clears. */
  onRecord: (studentId: StudentId, goal: LearningGoal) => Promise<boolean>;
}) => {
  const [studentId, setStudentId] = useState<StudentId | null>(null);
  const [chosenGoal, setChosenGoal] = useState("");

  if (goals.length === 0) {
    const why = approvedReleases === 0
      ? "Your district hasn't approved any learning standards yet, so there are no competencies to record."
      : "None of the learning standards your district approved cover this course's subject and grades.";
    return (
      <LayerCard className="p-4">
        <Text variant="secondary">
          {`${why} A district administrator can approve standards on the `}
          <a href={LEARNING_STANDARDS_HREF}>Learning standards page</a>.
        </Text>
      </LayerCard>
    );
  }
  if (students.length === 0) {
    return (
      <LayerCard className="p-4">
        <Text variant="secondary">No students are enrolled in this class yet, so there is no one to record a competency for.</Text>
      </LayerCard>
    );
  }

  const open = new Set(attainments
    .filter((a) => a.studentPrincipalId === studentId && a.status !== "withdrawn")
    .map((a) => goalKey(a.competency)));
  const available = goals.filter((goal) => !open.has(goalKey(goal)));
  const goal = available.find((g) => goalKey(g) === chosenGoal);

  const submit = async () => {
    if (goal === undefined || studentId === null) return;
    if (await onRecord(studentId, goal)) {
      setStudentId(null);
      setChosenGoal("");
    }
  };

  return (
    <LayerCard className="flex flex-col gap-3 p-4">
      <div className="grid gap-3 sm:grid-cols-[minmax(0,1fr)_minmax(0,2fr)]">
        <Select
          className="w-full"
          label="Student"
          placeholder="Choose a student"
          value={studentId}
          items={students.map((s) => ({ value: s.enrollment.principalId, label: s.displayName }))}
          onValueChange={(v) => {
            setStudentId(v);
            setChosenGoal("");
          }}
        />
        <Select
          className="w-full"
          label="Competency"
          placeholder={studentId === null ? "Choose a student first" : "Choose a competency"}
          disabled={studentId === null || available.length === 0}
          value={goal === undefined ? null : goalKey(goal)}
          items={available.map((g) => ({ value: goalKey(g), label: `${goalLabel(g)} · ${g.statement}` }))}
          // The list names each goal in full; the closed field shows its code alone, so it fits a phone.
          renderValue={(v: string | null) => {
            const shown = available.find((g) => goalKey(g) === v);
            return shown === undefined ? null : goalLabel(shown);
          }}
          onValueChange={(v) => setChosenGoal(v ?? "")}
        />
      </div>
      {studentId !== null && available.length === 0 && (
        <Text variant="secondary">This student already has a record of every competency this class offers.</Text>
      )}
      <div>
        <Button variant="primary" icon={<Plus aria-hidden />} disabled={goal === undefined || busy} loading={busy} onClick={() => void submit()}>
          Record competency
        </Button>
      </div>
    </LayerCard>
  );
};
