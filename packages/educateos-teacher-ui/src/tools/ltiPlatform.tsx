// The district's LTI Platform as Teacher Studio reaches it (SCHO-179): the outside tools a class
// offers, launched as its instructor, and the scores they send back. Only the district's own origin
// has it; a host that embeds Teacher Studio passes none.
import { createContext, use, type ReactNode } from "react";
import { DistrictApiError, type LtiPlatformClient } from "@educateos/api-client";

/**
 * Whether the district refused an LTI Platform read: it runs no platform (404), or the teacher may
 * not read this class's (403). Either way there is nothing for them here, which is not a fault.
 */
export const isLtiRefusal = (error: unknown): boolean =>
  error instanceof DistrictApiError && (error.code === "not-found" || error.code === "forbidden");

/** The LTI Platform calls, and how the browser goes to a tool. */
export interface LtiPlatformAccess {
  client: LtiPlatformClient;
  /**
   * Sends the browser, top-level, to a started launch's login URL. The district bound the launch
   * to this browser with a cookie the tool's way back must carry, so it is a navigation, never a fetch.
   */
  open: (loginUrl: string) => void;
}

const LtiPlatformContext = createContext<LtiPlatformAccess | undefined>(undefined);

/** Provides the LTI Platform, where Teacher Studio has it. */
export const LtiPlatformProvider = ({ access, children }: { access: LtiPlatformAccess | undefined; children: ReactNode }) => (
  <LtiPlatformContext value={access}>{children}</LtiPlatformContext>
);

/** The LTI Platform, or undefined where Teacher Studio has none. */
export const useLtiPlatform = (): LtiPlatformAccess | undefined => use(LtiPlatformContext);
