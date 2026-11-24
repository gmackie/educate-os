import { useState } from "react";
import { Banner, Button, Surface, Text } from "@cloudflare/kumo";
import { ArrowSquareOutIcon, WarningCircleIcon } from "@phosphor-icons/react";
import { DistrictApiError, type PlatformToolOffer } from "@educateos/api-client";
import { messageFor, useQuery } from "../api.tsx";
import { ErrorState } from "../ErrorState.tsx";
import { useLtiPlatform, type LtiPlatformAccess } from "./ltiPlatform.tsx";

/** Whether the district refused to list a class's tools: no LTI Platform (404), or not enrolled (403). */
const isRefusal = (error: unknown) => error instanceof DistrictApiError && (error.code === "not-found" || error.code === "forbidden");

/**
 * The outside learning tools a class offers (SCHO-179), each with a button that opens it. Nothing
 * shows while they load, when the class offers none, or when the district runs no LTI Platform.
 * `young` is the K-2 presentation: large buttons and type.
 */
export const CourseLearningTools = ({ offeringId, young }: { offeringId: string; young: boolean }) => {
  const lti = useLtiPlatform();
  if (lti === undefined) return null;
  return <ToolList key={offeringId} lti={lti} offeringId={offeringId} young={young} />;
};

const ToolList = ({ lti, offeringId, young }: { lti: LtiPlatformAccess; offeringId: string; young: boolean }) => {
  const [tools, reload] = useQuery(`lti-tools:${offeringId}`, async (): Promise<PlatformToolOffer[]> => {
    try {
      return await lti.client.offeringTools(offeringId);
    } catch (error) {
      if (isRefusal(error)) return [];
      throw error;
    }
  });
  const [opening, setOpening] = useState<{ deploymentId: string } | { failed: unknown; name: string } | undefined>(undefined);

  if (tools.status === "loading") return null;
  if (tools.status === "ready" && tools.data.length === 0) return null;

  const launch = async (tool: PlatformToolOffer) => {
    setOpening({ deploymentId: tool.deploymentId });
    try {
      const { loginUrl } = await lti.client.startLaunch({ deploymentId: tool.deploymentId, offeringId });
      lti.open(loginUrl);
      // Ready again if the student comes back to this page from the browser's history.
      setOpening(undefined);
    } catch (error) {
      setOpening({ failed: error, name: tool.name });
    }
  };
  const busy = opening !== undefined && "deploymentId" in opening ? opening.deploymentId : undefined;

  return (
    <section aria-labelledby="learning-tools" className="flex flex-col gap-3">
      <Text variant="heading" as="h2">
        <span id="learning-tools" className={young ? "text-2xl" : undefined}>Learning tools</span>
      </Text>
      {tools.status === "error" ? (
        <ErrorState error={tools.error} title="We couldn't load this class's learning tools" onRetry={reload} />
      ) : (
        <>
          {opening !== undefined && "failed" in opening ? (
            <div role="alert">
              <Banner variant="error" icon={<WarningCircleIcon weight="fill" />} title={`We couldn't open ${opening.name}`} description={messageFor(opening.failed)} />
            </div>
          ) : null}
          <ul className="flex flex-col gap-3">
            {tools.data.map((tool) => (
              <li key={tool.deploymentId}>
                <Surface className="flex flex-col gap-2 rounded-lg border border-kumo-hairline p-4 sm:flex-row sm:items-center sm:justify-between">
                  <Text variant="heading" as="h3">
                    <span className={young ? "text-xl" : undefined}>{tool.name}</span>
                  </Text>
                  <Button
                    variant="primary"
                    size={young ? "lg" : "base"}
                    {...(young ? { className: "min-h-14 px-6 text-lg" } : {})}
                    icon={<ArrowSquareOutIcon aria-hidden />}
                    aria-label={`Open ${tool.name}`}
                    loading={busy === tool.deploymentId}
                    disabled={busy !== undefined && busy !== tool.deploymentId}
                    onClick={() => void launch(tool)}
                  >
                    Open
                  </Button>
                </Surface>
              </li>
            ))}
          </ul>
        </>
      )}
    </section>
  );
};
