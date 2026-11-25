import { StrictMode, useMemo } from "react";
import { createRoot } from "react-dom/client";
import { createDistrictApiClient } from "@educateos/api-client";
import { ThemeProvider } from "@gadgets/ui/theme";
import { educateosThemeMode, productAnalyticsSourceFrom, useProductAnalytics, useSchoolManifest } from "@educateos/shell";
import { AdminApp } from "./App.tsx";
import "./styles.css";

// Development sign-in: `?token=` takes a token the harness prints and keeps it for this tab only,
// then drops it from the address bar so it is not bookmarked or shared. Real sign-in comes from
// the platform, which attaches the credential itself.
const TOKEN_KEY = "educateos-admin-token";
const url = new URL(window.location.href);
const fromUrl = url.searchParams.get("token");
if (fromUrl !== null) {
  sessionStorage.setItem(TOKEN_KEY, fromUrl);
  url.searchParams.delete("token");
  window.history.replaceState(null, "", url);
}
const token = sessionStorage.getItem(TOKEN_KEY) ?? undefined;

// An Access operator's requests must also cross the path where Cloudflare adds the signed assertion.
const accessApi = document.querySelector('meta[name="educateos-access-api"]')?.getAttribute("content") === "/admin";
const client = createDistrictApiClient({
  baseUrl: window.location.origin,
  ...(token === undefined ? {} : { token }),
  ...(accessApi ? { fetch: (request: Request) => {
    const target = new URL(request.url);
    target.pathname = "/admin" + target.pathname;
    return fetch(new Request(target, request));
  } } : {}),
});
// Product analytics (SCHO-350): asked through the same client, so it signs in as every call does.
const analytics = productAnalyticsSourceFrom({ productAnalytics: () => client.call("me.productAnalytics"), me: () => client.call("me.get") });

/**
 * The console on its district's own origin (/admin/): framed in the shared SchoolShell and branded
 * from the school's manifest, which arrives after the first paint (SCHO-260).
 */
const OnTheDistrictOrigin = () => {
  useProductAnalytics(analytics, "admin");
  const { manifest } = useSchoolManifest();
  const shell = useMemo(() => ({ school: manifest }), [manifest]);
  return <AdminApp client={client} shell={shell} />;
};

// The theme starts from, and remembers, this browser's choice, under the one key every surface on
// the district origin shares (@educateos/shell). A host that sets the theme itself (the Workshop,
// once the app is embedded there) would hand the provider its own source instead.
createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <ThemeProvider source={educateosThemeMode()}>
      <OnTheDistrictOrigin />
    </ThemeProvider>
  </StrictMode>,
);
