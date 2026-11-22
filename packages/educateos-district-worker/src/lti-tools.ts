// The district's LMS connection tools (LTI Advantage: Canvas, Moodle and any other LTI 1.3 platform),
// for the one tool catalog the MCP endpoint and the EducateOS connector share (see `startDistrict`).
// Each tool is decided twice: by the runner on the target below, and again by `LtiAdvantageService`
// inside the handler, so the two targets are built the way the service builds its own.
import { z } from "zod";
import type { AcademicStore } from "@educateos/academics";
import { EducateOsError, OfferingId, type Authorizer, type DistrictDirectorySnapshot, type ResourceRef } from "@educateos/contracts";
import type { LmsToolDescriptor } from "@educateos/external-mcp/lms-tools";
import {
  GradePublishInput,
  PlatformContextInput,
  type ContextServicesStore,
  type DistrictRegistrationStore,
  type LtiAdvantageService,
} from "@educateos/lti-district";
import { LTI_SCOPES, type GradeRouteStore } from "@educateos/lti";
import { defineSchoolTool, type SchoolToolContext, type ToolTarget } from "@educateos/policy";

/** The catalog domain the tools are listed under. */
export const LTI_TOOL_DOMAIN = "Canvas & LTI";

/** What the LMS tools read and call. */
export interface LtiToolOptions {
  /** The district's policy engine: decides which offerings `list_lms_connections` shows. */
  readonly authorizer: Authorizer;
  /** The district directory, read live on every call. */
  readonly directory: AcademicStore;
  readonly registrations: DistrictRegistrationStore;
  readonly contextServices: ContextServicesStore;
  readonly gradeRoutes: GradeRouteStore;
  /** Every platform call and its own authorization. */
  readonly advantage: LtiAdvantageService;
}

/** One offering's link to a platform context, as `list_lms_connections` shows it. */
export interface LmsConnection {
  readonly offeringId: OfferingId;
  readonly course: string | null;
  readonly section: string | null;
  readonly platform: { readonly issuer: string; readonly clientId: string; readonly provider: string };
  readonly contextId: string;
  /**
   * What the last launch from the context reported, or `null` if nobody has launched from it yet,
   * in which case neither the roster nor the gradebook can be reached.
   */
  readonly services: { readonly roster: boolean; readonly gradebook: boolean; readonly scores: boolean; readonly observedAt: string } | null;
  /** Whether this context's gradebook is where the offering's approved grades are returned. */
  readonly gradesReturnedHere: boolean;
}

const READ = { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false } as const;
const PLATFORM_READ = { ...READ, openWorldHint: true } as const;
/** A grade is sent once per version (the passback ledger), so a repeated call changes nothing more. */
const PLATFORM_WRITE = { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: true } as const;

/**
 * The LMS tools over a district's LTI Tool. Only built when the deployment runs the LTI Tool
 * (`LTI_TOOL_ORIGIN`), so a district without one lists none.
 *
 * - `list_lms_connections` lists the platform contexts linked to offerings the caller may read as
 *   staff (`read` on the offering as `teacher-only` material: its teachers and co-teachers, and
 *   administrators over it). Students, guardians and other teachers see none of it.
 * - `get_lms_roster` reads a linked context's roster through NRPS. It is authorized exactly as
 *   `LtiAdvantageService.readRoster` authorizes it, `update` on the offering, which the default
 *   rules give district and school administrators, not teachers. It writes nothing.
 * - `return_grade_to_lms` returns one teacher-approved grade version to the platform gradebook
 *   through AGS. Requested as an `update` of the student's official grade, which the default rules
 *   hold for a teacher's approval; the tool requires an approver besides. The handler then
 *   publishes as the person who approved the request, never as the requester: `publishGrade`
 *   publishes only for the teacher who approved that exact grade version.
 */
export function ltiToolDescriptors(options: LtiToolOptions): LmsToolDescriptor[] {
  const snapshot = async (): Promise<DistrictDirectorySnapshot> => (await options.directory.load()).snapshot;

  const listConnections = defineSchoolTool({
    name: "list_lms_connections",
    description: "List the LMS courses (Canvas, Moodle or another LTI 1.3 platform) linked to the class offerings you teach or administer, with the platform, its course ID, whether its roster (NRPS) and gradebook (AGS) can be reached, and whether approved grades are returned there.",
    inputSchema: z.strictObject({ offeringId: OfferingId.optional() }),
    action: "invoke-tool",
    effect: "read",
    annotations: READ,
    // Each offering is then authorized on its own, in the handler.
    resource: async () => {
      const { district } = await snapshot();
      return { resource: { kind: "district", classification: "district-internal", scope: { level: "district", districtId: district.id } } };
    },
    handler: async (input, context): Promise<LmsConnection[]> => {
      const directory = await snapshot();
      const readable = new Map<string, boolean>();
      const mayRead = async (offeringId: OfferingId): Promise<boolean> => {
        const known = readable.get(offeringId);
        if (known !== undefined) return known;
        const offering = directory.offerings.find((o) => o.id === offeringId);
        const allowed = offering !== undefined && (await options.authorizer.authorize({
          subject: context.principal,
          action: "read",
          resource: {
            kind: "offering",
            id: offering.id,
            scope: { level: "offering", districtId: offering.districtId, schoolId: offering.schoolId, offeringId: offering.id },
            classification: "teacher-only",
          },
          context: { channel: context.channel },
        }, { correlationId: context.correlationId })).effect === "allow";
        readable.set(offeringId, allowed);
        return allowed;
      };

      const connections: LmsConnection[] = [];
      for (const registration of await options.registrations.list()) {
        for (const { contextId, offeringId } of registration.offerings) {
          if (input.offeringId !== undefined && offeringId !== input.offeringId) continue;
          if (!(await mayRead(offeringId))) continue;
          const offering = directory.offerings.find((o) => o.id === offeringId)!;
          const course = directory.courses.find((c) => c.id === offering.courseId);
          const recorded = (await options.contextServices.list(offeringId)).find(({ services }) =>
            services.registration.issuer === registration.issuer && services.registration.clientId === registration.clientId && services.contextId === contextId);
          const route = await options.gradeRoutes.routeFor(offeringId);
          connections.push({
            offeringId,
            course: course?.title ?? null,
            section: offering.sectionName,
            platform: { issuer: registration.issuer, clientId: registration.clientId, provider: registration.provider },
            contextId,
            services: recorded === undefined ? null : {
              roster: recorded.services.nrps !== undefined,
              gradebook: recorded.services.ags !== undefined,
              scores: recorded.services.ags?.scopes.includes(LTI_SCOPES.score) === true,
              observedAt: recorded.observedAt,
            },
            gradesReturnedHere: route !== undefined && route.authority !== "local" && route.via === "lti-ags"
              && route.services.registration.issuer === registration.issuer
              && route.services.registration.clientId === registration.clientId
              && route.services.contextId === contextId,
          });
        }
      }
      return connections;
    },
  });

  const getRoster = defineSchoolTool({
    name: "get_lms_roster",
    description: "Read a linked LMS course's roster live from the platform (NRPS), each member matched to the EducateOS person their account is linked to, if any. Platform roles are shown as the platform states them and grant nothing. Reads only; nothing is changed in EducateOS or the LMS. Find the platform and course IDs with list_lms_connections.",
    inputSchema: PlatformContextInput,
    // As `LtiAdvantageService.readRoster` authorizes it: offering configuration.
    action: "update",
    effect: "read",
    annotations: PLATFORM_READ,
    resource: async (input) => offeringConfiguration(await snapshot(), input.offeringId),
    handler: (input, context) => options.advantage.readRoster(callerOf(context), input),
  });

  const returnGrade = defineSchoolTool({
    name: "return_grade_to_lms",
    description: "Return one teacher-approved grade version to the linked LMS gradebook (AGS), with the score the teacher approved. Always waits for the teacher who approved that grade to approve this request in EducateOS; no one else can send it.",
    inputSchema: GradePublishInput,
    action: "update",
    effect: "write",
    approval: "approver",
    annotations: PLATFORM_WRITE,
    resource: async (input) => officialGrade(await snapshot(), input),
    handler: async (input, context) => {
      // Only reached on an approver's decision (`approval: "approver"` queues every call). The grade
      // is published as theirs: they decided in person over http, and the service publishes only
      // for the teacher who approved this grade version.
      if (context.approvedBy === undefined) {
        throw new EducateOsError("forbidden", "Only the teacher who approved this grade can return it to the LMS.");
      }
      return options.advantage.publishGrade({ principal: context.approvedBy, channel: "http" }, input);
    },
  });

  return [listConnections, getRoster, returnGrade].map((tool) => ({ tool, domain: LTI_TOOL_DOMAIN }));
}

/** The service's caller for a tool call: the principal the call acts for, on its own channel. */
function callerOf(context: SchoolToolContext) {
  return { principal: context.principal, channel: context.channel };
}

/** The offering as `authorizeLtiOffering` names it, or `undefined` for one this district lacks. */
function offeringConfiguration(directory: DistrictDirectorySnapshot, offeringId: OfferingId): ToolTarget | undefined {
  const offering = directory.offerings.find((o) => o.id === offeringId);
  if (offering === undefined || offering.districtId !== directory.district.id) return undefined;
  const resource: ResourceRef = {
    kind: "offering",
    id: offering.id,
    scope: { level: "offering", districtId: offering.districtId, schoolId: offering.schoolId, offeringId: offering.id },
    classification: "district-internal",
  };
  return { resource };
}

/** The student's official grade as `LtiAdvantageService.publishGrade` names it. */
function officialGrade(directory: DistrictDirectorySnapshot, input: GradePublishInput): ToolTarget | undefined {
  const offering = directory.offerings.find((o) => o.id === input.offeringId);
  if (offering === undefined || offering.districtId !== directory.district.id) return undefined;
  const resource: ResourceRef = {
    kind: "official-grade",
    id: input.column,
    scope: { level: "offering", districtId: offering.districtId, schoolId: offering.schoolId, offeringId: offering.id },
    classification: "course",
    ownerPrincipalId: input.studentId,
  };
  return { resource, version: String(input.gradeVersion) };
}
