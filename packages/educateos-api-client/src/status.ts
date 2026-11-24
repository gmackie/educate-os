// The error code an HTTP status stands for, for the district routes outside the route table
// (pairing, the LTI Platform), whose refusals may not carry a district error body.
import type { ErrorCode } from "@educateos/contracts";

/**
 * The error code `status` stands for when the body is not a district error. Status 0 and a 3xx are
 * a redirect not followed: on a district host the only one is Access sending an ended session to
 * its login page, which is a sign-in to report.
 */
export const codeForStatus = (status: number): ErrorCode => {
  if (status === 0 || (status >= 300 && status < 400) || status === 401) return "unauthenticated";
  if (status === 403) return "forbidden";
  if (status === 404 || status === 410) return "not-found";
  if (status === 409) return "conflict";
  if (status === 400 || status === 422) return "validation-failed";
  return "unavailable";
};
