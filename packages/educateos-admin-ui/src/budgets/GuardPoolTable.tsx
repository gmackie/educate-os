import { Table, Text } from "@cloudflare/kumo";
import { useDirectoryNames } from "../app/useDirectoryNames.ts";
import { TableScroll } from "../app/TableScroll.tsx";
import { formatUsdNanoExact, PURPOSE_LABELS, scopeLabel, type GuardFunding } from "./budgetFormat.ts";
import { ThresholdBadge, UtilizationMeter } from "./FundingPoolTable.tsx";

/**
 * The AI call guard's own pools, which pay for the Workshop's AI (and its safety checks), with what
 * the guard has charged and is holding this month. Shown apart from the district's pools because
 * they are other pools, set in the guard's configuration, which the allocation form cannot change.
 */
export const GuardPoolTable = ({ guard }: { guard: GuardFunding }) => {
  const names = useDirectoryNames();
  return (
    <section aria-labelledby="guard-pools-heading" className="flex flex-col gap-2">
      <Text as="h3" variant="heading" id="guard-pools-heading">Workshop AI pools</Text>
      <Text variant="secondary">
        These pools pay for AI in the Workshop, including its safety checks. They are set in the AI call guard's configuration, not with the allocations below, and their spend is recorded by the guard.
      </Text>
      {guard.pools.length === 0 ? <Text>The AI call guard has no pools, so it funds no AI requests.</Text> : (
        <TableScroll label="Workshop AI pools">
          <Table>
            <Table.Header>
              <Table.Row>
                <Table.Head>Pool</Table.Head>
                <Table.Head>Funds</Table.Head>
                <Table.Head>Monthly allocation</Table.Head>
                <Table.Head>Charged</Table.Head>
                <Table.Head>Held</Table.Head>
                <Table.Head>Remaining</Table.Head>
                <Table.Head>Used</Table.Head>
                <Table.Head>Status</Table.Head>
              </Table.Row>
            </Table.Header>
            <Table.Body>
              {guard.pools.map((pool) => (
                <Table.Row key={pool.poolId}>
                  <Table.Cell>{pool.name}</Table.Cell>
                  <Table.Cell>{PURPOSE_LABELS[pool.purpose]}: {scopeLabel(pool.scope, names)}</Table.Cell>
                  <Table.Cell>{formatUsdNanoExact(pool.monthlyAllocationUsdNano)}</Table.Cell>
                  <Table.Cell>{formatUsdNanoExact(pool.chargedUsdNano)}</Table.Cell>
                  <Table.Cell>{formatUsdNanoExact(pool.heldUsdNano)}</Table.Cell>
                  <Table.Cell>{formatUsdNanoExact(pool.remainingUsdNano)}</Table.Cell>
                  <Table.Cell className="min-w-40"><UtilizationMeter pool={pool} /></Table.Cell>
                  <Table.Cell><ThresholdBadge pool={pool} /></Table.Cell>
                </Table.Row>
              ))}
            </Table.Body>
          </Table>
        </TableScroll>
      )}
    </section>
  );
};
