// Teacher Studio's entry point. Real sign-in arrives with the kernel seam; until then a dev sign-in
// link carries a harness token as `?token=`, which is kept for the tab's session and removed from
// the address bar so it is not bookmarked or shared.
import { StrictMode, useMemo } from "react";
import { createRoot } from "react-dom/client";
import { createDistrictApiClient, createLtiPlatformClient } from "@educateos/api-client";
import { ThemeProvider } from "@gadgets/ui/theme";
import { educateosThemeMode, productAnalyticsSourceFrom, useProductAnalytics, useSchoolManifest } from "@educateos/shell";
import { App } from "./App.tsx";
import { DistrictApiProvider } from "./DistrictApi.tsx";
import "./styles.css";

const TOKEN_KEY = "educateos.teacher.token";

const url = new URL(window.location.href);
const fromLink = url.searchParams.get("token");
if (fromLink !== null) {
  sessionStorage.setItem(TOKEN_KEY, fromLink);
  url.searchParams.delete("token");
  history.replaceState(null, "", url);
}
const token = sessionStorage.getItem(TOKEN_KEY) ?? undefined;

const connection = { baseUrl: window.location.origin, ...(token === undefined ? {} : { token }) };
const client = createDistrictApiClient(connection);
// The class's outside tools (SCHO-179): a launch is followed in this tab, top-level, as its cookie needs.
const lti = { client: createLtiPlatformClient(connection), open: (loginUrl: string) => window.location.assign(loginUrl) };
// Product analytics (SCHO-350): asked through the same client, so it signs in as every call does.
const analytics = productAnalyticsSourceFrom({ productAnalytics: () => client.call("me.productAnalytics"), me: () => client.call("me.get") });

/**
 * Teacher Studio on its district's own origin (/teach/): framed in the shared SchoolShell and
 * branded from the school's manifest, which arrives after the first paint (SCHO-260).
 */
const OnTheDistrictOrigin = () => {
  useProductAnalytics(analytics, "teach");
  const { manifest } = useSchoolManifest();
  const shell = useMemo(() => ({ school: manifest }), [manifest]);
  return <App shell={shell} lti={lti} />;
};

// The theme starts from, and remembers, this browser's choice, under the one key every surface on
// the district origin shares (@educateos/shell). A host that sets the theme itself (the Workshop,
// once the app is embedded there) would hand the provider its own source instead.
createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <ThemeProvider source={educateosThemeMode()}>
      <DistrictApiProvider client={client}>
        <OnTheDistrictOrigin />
      </DistrictApiProvider>
    </ThemeProvider>
  </StrictMode>,
);
