import { Empty } from "@cloudflare/kumo";
import { Question } from "@phosphor-icons/react";
import { CreateActivityPage } from "../activities/CreateActivityPage.tsx";
import { GradebookPage } from "../gradebook/GradebookPage.tsx";
import { AnnouncementsPage } from "../announcements/AnnouncementsPage.tsx";
import { DiscussionsPage } from "../discussions/DiscussionsPage.tsx";
import { QuizBuilderPage } from "../quizzes/QuizBuilderPage.tsx";
import { QuizResultsPage } from "../quizzes/QuizResultsPage.tsx";
import { QuizzesPage } from "../quizzes/QuizzesPage.tsx";
import { ClassroomSetupPage } from "../onboarding/ClassroomSetupPage.tsx";
import { Loading } from "../Loading.tsx";
import { ModulesPage } from "../modules/ModulesPage.tsx";
import { Problem } from "../Problem.tsx";
import { ResourceReviewPage } from "../resources/ResourceReviewPage.tsx";
import { ResourcesPage } from "../resources/ResourcesPage.tsx";
import { CLASS_SECTIONS, routeHref, type Route } from "../route.ts";
import { RosterPage } from "../roster/RosterPage.tsx";
import { SubmissionReviewPage } from "../submissions/SubmissionReviewPage.tsx";
import { SubmissionsPage } from "../submissions/SubmissionsPage.tsx";
import type { TeachingOffering } from "../types.ts";
import { useLoad } from "../useLoad.ts";
import { classLabel } from "./classLabel.ts";
import { PlannerPage } from "../planner/PlannerPage.tsx";
import { GuidancePage } from "../guidance/GuidancePage.tsx";
import { CompetenciesPage } from "../competencies/CompetenciesPage.tsx";
import { LearningToolsPage } from "../tools/LearningToolsPage.tsx";

type ClassRoute = Exclude<Route, { screen: "classes" } | { screen: "mcp" }>;

const sectionOf = (route: ClassRoute): (typeof CLASS_SECTIONS)[number]["screen"] => {
  switch (route.screen) {
    case "resource":
      return "resources";
    case "review":
      return "submissions";
    case "quiz":
    case "quiz-results":
      return "quizzes";
    default:
      return route.screen;
  }
};

/** One class: where the teacher is, the class's sections, and the section the URL names. */
export const ClassPage = ({ route }: { route: ClassRoute }) => {
  const classes = useLoad("classes", (client) => client.call("teacher.listOfferings"));
  if (classes.status === "loading") return <Loading label="Opening your class…" />;
  if (classes.status === "error") return <Problem error={classes.error} onRetry={classes.reload} />;
  const teaching = classes.data.find((c) => c.offering.id === route.offeringId);
  if (teaching === undefined) {
    return (
      <Empty
        icon={<Question size={32} aria-hidden />}
        title="This class isn't one of yours"
        description="Only the teachers of a class can open it."
        contents={<a href={routeHref({ screen: "classes" })}>Back to my classes</a>}
      />
    );
  }
  const current = sectionOf(route);
  return (
    <div className="flex flex-col gap-6">
      <nav aria-label="Breadcrumb">
        <ol className="flex flex-wrap items-center gap-2 text-sm">
          <li><a href={routeHref({ screen: "classes" })}>My classes</a></li>
          <li aria-hidden>/</li>
          <li aria-current="page">{classLabel(teaching)}</li>
        </ol>
      </nav>
      {/* One row that scrolls sideways on a narrow screen rather than wrapping, so the current section's underline stays on the line. */}
      <nav aria-label="Class sections" className="border-b border-kumo-line">
        <ul className="flex gap-0.5 overflow-x-auto">
          {CLASS_SECTIONS.map((section) => (
            <li key={section.screen} className="shrink-0">
              <a
                href={routeHref({ screen: section.screen, offeringId: teaching.offering.id })}
                aria-current={section.screen === current ? "page" : undefined}
                className="block whitespace-nowrap rounded-t border-b-2 border-transparent px-2.5 py-2 text-kumo-subtle no-underline focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-kumo-brand aria-[current=page]:border-kumo-brand aria-[current=page]:text-kumo-default"
              >
                {section.label}
              </a>
            </li>
          ))}
        </ul>
      </nav>
      {route.screen === "setup"
        ? <ClassroomSetupPage key={teaching.offering.id} teaching={teaching} />
        : <ClassSection route={route} teaching={teaching} />}
    </div>
  );
};

const ClassSection = ({ route, teaching }: { route: Exclude<ClassRoute, { screen: "setup" }>; teaching: TeachingOffering }) => {
  switch (route.screen) {
    case "planner":
      return <PlannerPage key={teaching.offering.id} teaching={teaching} />;
    case "guidance":
      return <GuidancePage key={teaching.offering.id} teaching={teaching} />;
    case "competencies":
      return <CompetenciesPage key={teaching.offering.id} teaching={teaching} />;
    case "roster":
      return <RosterPage teaching={teaching} />;
    case "modules":
      return <ModulesPage teaching={teaching} />;
    case "resources":
      return <ResourcesPage teaching={teaching} />;
    case "resource":
      return <ResourceReviewPage teaching={teaching} itemId={route.itemId} />;
    case "create":
      return <CreateActivityPage teaching={teaching} />;
    case "submissions":
      return <SubmissionsPage teaching={teaching} {...(route.assignmentId === undefined ? {} : { assignmentId: route.assignmentId })} />;
    case "review":
      return <SubmissionReviewPage key={route.submissionId} teaching={teaching} assignmentId={route.assignmentId} submissionId={route.submissionId} />;
    // Gradebook (SCHO-187)
    case "gradebook":
      return <GradebookPage teaching={teaching} />;
    case "announcements":
      return <AnnouncementsPage teaching={teaching} />;
    case "discussions":
      return <DiscussionsPage teaching={teaching} />;
    // Quizzes (SCHO-191).
    case "quizzes":
      return <QuizzesPage teaching={teaching} />;
    case "quiz":
      return <QuizBuilderPage key={route.quizId} teaching={teaching} quizId={route.quizId} />;
    case "quiz-results":
      return <QuizResultsPage key={route.quizId} teaching={teaching} quizId={route.quizId} />;
    // Outside learning tools (SCHO-179).
    case "tools":
      return <LearningToolsPage key={teaching.offering.id} teaching={teaching} />;
  }
};
