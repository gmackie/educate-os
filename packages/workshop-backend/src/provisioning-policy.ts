// The provisioning policy for auto-provisioning ("ambient") gatekeepers — those that mint a connected
// account with no OAuth flow (VendorDescription.autoProvisionsAccount, e.g. the Context Library).
//
// Each such vendor has a three-state mode (see AmbientGatekeeperMode), set per deployment by the
// admin and stored in AdminConfig.ambientGatekeeperModes:
//   - 'disabled': not available; no account is provisioned, and any existing one stays dormant.
//   - 'optional': users opt in from the Connectors page; not forced on anyone. THE DEFAULT — we don't
//                 impose ambient authority on every user unless an admin explicitly turns it on.
//   - 'enabled':  auto-provisioned for every user (forced); they can't remove it.
//
// These helpers are the single chokepoint for that decision; UserDurableObject reads AdminConfig and
// calls them when provisioning, listing, and surfacing ambient accounts.

import { AmbientGatekeeperMode } from "@gadgets/workshop-shared/api";
import type { VendorDescription } from "@gadgets/workshop-shared/gatekeeper";
import type { AdminConfig } from "./storage-schema/admin-settings-storage.js";

export const DEFAULT_AMBIENT_GATEKEEPER_MODE: AmbientGatekeeperMode = "optional";

/**
 * The configured mode for an ambient vendor, defaulting to "optional" when the admin hasn't set one.
 * Tolerates a config persisted before this field existed (ambientGatekeeperModes may be undefined).
 */
export function ambientGatekeeperMode(config: AdminConfig, vendorId: string): AmbientGatekeeperMode {
  return config.ambientGatekeeperModes?.[vendorId.toLowerCase()] ?? DEFAULT_AMBIENT_GATEKEEPER_MODE;
}

/**
 * Whether this vendor's account is auto-provisioned for every user ("enabled" mode). Such accounts
 * are "forced": created for everyone, not user-removable, and hidden from the Connectors list.
 * ("optional" accounts are user-managed; "disabled" ones aren't offered.)
 */
export function shouldAutoProvisionAccount(config: AdminConfig, vendorId: string): boolean {
  return ambientGatekeeperMode(config, vendorId) === "enabled";
}

/**
 * Whether a vendor mints its accounts with no connect flow on this deployment: it says it can
 * (autoProvisionsAccount) and, when each account must act as one principal (accountOwner), a
 * principal resolver signs people in and so can vouch for the account's owner. A vendor that
 * cannot is an ordinary one here, connected through its connect flow.
 */
export function provisionsAccounts(
    env: Pick<Cloudflare.Env, "PRINCIPAL_RESOLVER">, description: VendorDescription): boolean {
  if (description.autoProvisionsAccount !== true) return false;
  return description.accountOwner !== "principal" || env.PRINCIPAL_RESOLVER !== undefined;
}

/** `description` as this deployment offers the vendor: autoProvisionsAccount only if it does. */
export function offeredDescription(
    env: Pick<Cloudflare.Env, "PRINCIPAL_RESOLVER">, description: VendorDescription): VendorDescription {
  if (description.autoProvisionsAccount !== true || provisionsAccounts(env, description)) return description;
  let { autoProvisionsAccount: _, ...connected } = description;
  return connected;
}
