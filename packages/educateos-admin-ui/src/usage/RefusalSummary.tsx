import { Table, Text } from "@cloudflare/kumo";
import type { RouteResponse } from "@educateos/api-client";
import { count } from "../app/labels.ts";
import { TableScroll } from "../app/TableScroll.tsx";
import { refusalReasonLabel } from "./refusalReasons.ts";

/** The AI call guard's refusals this month, as the usage report carries them. */
export type RefusalReport = NonNullable<RouteResponse<"admin.aiUsage">["refusals"]>;

/**
 * How many AI requests the AI call guard turned away this month, and why. Like the rest of the page,
 * people are only counted: no one's refusals are listed, and what was asked is never recorded.
 */
export const RefusalSummary = ({ refusals }: { refusals: RefusalReport }) => {
  const reasons = Object.entries(refusals.district.byReason).toSorted(([, a], [, b]) => b - a);
  const people = Object.keys(refusals.byPrincipal).length;
  return (
    <section aria-labelledby="refusals-heading" className="flex flex-col gap-2">
      <Text as="h3" variant="heading" id="refusals-heading">Refused requests this month</Text>
      {refusals.district.total === 0 ? <Text variant="secondary">The AI call guard has refused no requests this month.</Text> : (
        <>
          <Text>
            The AI call guard refused {count(refusals.district.total, "request")}: {count(refusals.district.total - refusals.unattributed.total, "request")} from {count(people, "person", "people")} in the district{refusals.unattributed.total > 0 ? `, and ${count(refusals.unattributed.total, "request")} from sign-ins not linked to anyone in it` : ""}.
          </Text>
          <TableScroll label="Refused requests by reason">
            <Table>
              <Table.Header>
                <Table.Row>
                  <Table.Head>Reason</Table.Head>
                  <Table.Head>Requests</Table.Head>
                </Table.Row>
              </Table.Header>
              <Table.Body>
                {reasons.map(([reason, n]) => (
                  <Table.Row key={reason}>
                    <Table.Cell>{refusalReasonLabel(reason)}</Table.Cell>
                    <Table.Cell>{n.toLocaleString("en-US")}</Table.Cell>
                  </Table.Row>
                ))}
              </Table.Body>
            </Table>
          </TableScroll>
        </>
      )}
    </section>
  );
};
