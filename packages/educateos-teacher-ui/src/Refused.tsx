import { Banner } from "@cloudflare/kumo";
import { WarningCircle } from "@phosphor-icons/react";
import { DistrictApiError } from "@educateos/api-client";
import { Problem } from "./Problem.tsx";

/**
 * A failed action, where the district's refusal (`forbidden`) is shown with its own reason: a screen
 * whose action can be refused for several reasons (who the teacher is, where the request came from)
 * can't say which from the code alone, and the district words its refusals for the person refused.
 * Any other failure is a {@link Problem}.
 */
export const Refused = ({ error, title, hint }: { error: unknown; title: string; hint: string }) =>
  error instanceof DistrictApiError && error.code === "forbidden"
    ? (
      <div role="alert">
        <Banner variant="error" icon={<WarningCircle aria-hidden />} title={title} description={`${error.message} ${hint}`} />
      </div>
    )
    : <Problem error={error} />;
