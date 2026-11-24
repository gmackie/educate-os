// The district's LTI Platform as the Learning Home reaches it (SCHO-179): where outside tools a
// class offers are listed and launched. Only the district's own origin has it; a host that embeds
// the app passes none, and no tools are offered.
import { createContext, use, type ReactNode } from "react";
import type { LtiPlatformClient } from "@educateos/api-client";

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

/** Provides the LTI Platform, where the app has it. */
export const LtiPlatformProvider = ({ access, children }: { access: LtiPlatformAccess | undefined; children: ReactNode }) => (
  <LtiPlatformContext value={access}>{children}</LtiPlatformContext>
);

/** The LTI Platform, or undefined where the app has none. */
export const useLtiPlatform = (): LtiPlatformAccess | undefined => use(LtiPlatformContext);
