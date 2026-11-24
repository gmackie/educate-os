import { Empty } from "@cloudflare/kumo";
import { PuzzlePiece } from "@phosphor-icons/react";
import { classLabel } from "../classes/classLabel.ts";
import { PageHeading } from "../PageHeading.tsx";
import type { TeachingOffering } from "../types.ts";
import { useLtiPlatform } from "./ltiPlatform.tsx";
import { ToolLaunchList } from "./ToolLaunchList.tsx";
import { ToolScoreQueue } from "./ToolScoreQueue.tsx";

/**
 * A class's outside learning tools (SCHO-179): the ones it offers, launched as its instructor, and
 * the scores they sent back waiting for the teacher's review.
 */
export const LearningToolsPage = ({ teaching }: { teaching: TeachingOffering }) => {
  const lti = useLtiPlatform();
  return (
    <div className="flex flex-col gap-6">
      <PageHeading>{`Learning tools · ${classLabel(teaching)}`}</PageHeading>
      {lti === undefined ? (
        <Empty
          icon={<PuzzlePiece size={32} aria-hidden />}
          title="Learning tools open from your district's site"
          description="Open Teacher Studio from your district's own address to use this class's learning tools."
        />
      ) : (
        <>
          <ToolLaunchList lti={lti} offeringId={teaching.offering.id} />
          <ToolScoreQueue lti={lti} offeringId={teaching.offering.id} />
        </>
      )}
    </div>
  );
};
