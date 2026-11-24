import { useState } from "react";
import { Button, Empty, LayerCard, Text } from "@cloudflare/kumo";
import { ArrowSquareOut, PuzzlePiece } from "@phosphor-icons/react";
import type { PlatformToolOffer } from "@educateos/api-client";
import { Loading } from "../Loading.tsx";
import { Problem } from "../Problem.tsx";
import { useLoad } from "../useLoad.ts";
import { isLtiRefusal, type LtiPlatformAccess } from "./ltiPlatform.tsx";

/**
 * The outside tools a class offers, each launched as the class's instructor: the district starts
 * the launch and binds it to this browser, which then goes to the tool.
 */
export const ToolLaunchList = ({ lti, offeringId }: { lti: LtiPlatformAccess; offeringId: string }) => {
  const tools = useLoad(`lti-tools:${offeringId}`, async (): Promise<PlatformToolOffer[]> => {
    try {
      return await lti.client.offeringTools(offeringId);
    } catch (error) {
      // A district with no LTI Platform has no tools to offer, which is not a fault.
      if (isLtiRefusal(error)) return [];
      throw error;
    }
  });
  const [opening, setOpening] = useState<{ deploymentId: string } | { failed: unknown } | undefined>(undefined);

  const launch = async (tool: PlatformToolOffer) => {
    setOpening({ deploymentId: tool.deploymentId });
    try {
      const { loginUrl } = await lti.client.startLaunch({ deploymentId: tool.deploymentId, offeringId });
      lti.open(loginUrl);
      // Ready again if the teacher comes back to this page from the browser's history.
      setOpening(undefined);
    } catch (error) {
      setOpening({ failed: error });
    }
  };
  const busy = opening !== undefined && "deploymentId" in opening ? opening.deploymentId : undefined;

  return (
    <section aria-labelledby="class-tools" className="flex flex-col gap-3">
      <Text variant="heading" as="h2"><span id="class-tools">Tools in this class</span></Text>
      {tools.status === "loading" && <Loading label="Loading this class's tools…" />}
      {tools.status === "error" && <Problem error={tools.error} onRetry={tools.reload} />}
      {tools.status === "ready" && tools.data.length === 0 && (
        <Empty
          size="sm"
          icon={<PuzzlePiece size={32} aria-hidden />}
          title="No learning tools in this class"
          description="Tools appear here once your district adds them to this class."
        />
      )}
      {tools.status === "ready" && tools.data.length > 0 && (
        <>
          {opening !== undefined && "failed" in opening && <Problem error={opening.failed} />}
          <ul className="flex flex-col gap-2">
            {tools.data.map((tool) => (
              <li key={tool.deploymentId}>
                <LayerCard className="flex flex-wrap items-center justify-between gap-3 p-4">
                  <Text variant="heading" as="h3">{tool.name}</Text>
                  <Button
                    variant="primary"
                    icon={<ArrowSquareOut aria-hidden />}
                    aria-label={`Launch ${tool.name}`}
                    loading={busy === tool.deploymentId}
                    disabled={busy !== undefined && busy !== tool.deploymentId}
                    onClick={() => void launch(tool)}
                  >
                    Launch
                  </Button>
                </LayerCard>
              </li>
            ))}
          </ul>
        </>
      )}
    </section>
  );
};
