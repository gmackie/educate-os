/**
 * Which product owns each MCP school tool, under ADR-0018 (the product family boundary).
 *
 * - `educateos`: identity, roster, policy, student safety, AI guidance, curriculum activities,
 *   feedback and grade proposals. These stay in EducateOS.
 * - `lms`: course delivery and the official gradebook. These move to CourseKeep when LMS-lite is spun
 *   out, and until then are served by the built-in LMS-lite.
 * - `lms-bridge`: EducateOS's adapters to an outside LMS (Google Classroom, Canvas over LTI). They
 *   stay in EducateOS and are expected to fold into the `LmsProvider` port.
 *
 * Every tool must be classified here (directory tools are `educateos` by construction). An
 * unclassified tool fails when the catalog is built, so a new tool cannot land without choosing a
 * side of the boundary.
 */
export type ToolProduct = "educateos" | "lms" | "lms-bridge";

/** Explicit classification of every non-directory school tool. */
export const TOOL_PRODUCTS = {
  // Profile & Schedule
  get_my_profile: "educateos",
  get_my_calendar: "lms",
  list_my_notifications: "educateos",
  // Directory (hand-built)
  list_my_teaching_offerings: "educateos",
  list_principals: "educateos",
  // Modules & Pages
  list_modules: "lms",
  create_module: "lms",
  update_module: "lms",
  add_course_page: "lms",
  update_course_page: "lms",
  place_module_activity: "lms",
  // Curriculum & Activities
  list_learning_goals: "educateos",
  create_activity: "educateos",
  get_activity: "educateos",
  publish_activity: "educateos",
  install_activity: "educateos",
  list_course_library: "educateos",
  // Assignments & Gradebook: the records are the LMS's; feedback and grade proposals are EducateOS's.
  list_assignments: "lms",
  get_assignment: "lms",
  get_assignment_rubric: "educateos",
  update_assignment: "lms",
  list_submissions: "lms",
  get_submitted_work: "lms",
  get_gradebook: "lms",
  get_submission_feedback: "educateos",
  add_feedback_comment: "educateos",
  score_submission_criterion: "educateos",
  release_feedback: "educateos",
  propose_grade: "educateos",
  list_pending_grades: "educateos",
  // Google Classroom & Sync
  get_classroom_grades: "lms-bridge",
  get_roster_sync_status: "educateos",
  run_roster_sync: "educateos",
  // Quizzes
  list_quizzes: "lms",
  get_quiz: "lms",
  create_quiz: "lms",
  update_quiz: "lms",
  publish_quiz: "lms",
  get_quiz_results: "lms",
  get_quiz_attempt: "lms",
  grade_quiz_item: "lms",
  // Discussions: posts are the LMS's; moderation is a student-safety function.
  list_discussions: "lms",
  get_discussion_thread: "lms",
  create_discussion_topic: "lms",
  update_discussion_topic: "lms",
  create_discussion_post: "lms",
  get_moderation_queue: "educateos",
  moderate_discussion_post: "educateos",
  // Announcements
  list_announcements: "lms",
  create_announcement: "lms",
  get_weekly_note: "educateos",
  set_weekly_note: "educateos",
  // Resources
  list_resource_releases: "educateos",
  list_resource_review_queue: "educateos",
  get_resource_report: "educateos",
  // Workspaces & Planner
  list_class_workspaces: "educateos",
  list_workspace_artifacts: "educateos",
  get_class_planner: "educateos",
  get_class_guidance: "educateos",
  get_class_recipes: "educateos",
  // Canvas & LTI (built in the district Worker)
  list_lms_connections: "lms-bridge",
  get_lms_roster: "lms-bridge",
  return_grade_to_lms: "lms-bridge",
} as const satisfies Record<string, ToolProduct>;

/** The product that owns the named tool; throws for a tool nobody has classified. */
export function toolProduct(name: string, directoryTools: ReadonlySet<string>): ToolProduct {
  if (directoryTools.has(name)) return "educateos";
  const product = (TOOL_PRODUCTS as Readonly<Record<string, ToolProduct>>)[name];
  if (product === undefined) {
    throw new Error(`MCP tool ${name} has no product under ADR-0018; classify it in tool-products.ts`);
  }
  return product;
}
