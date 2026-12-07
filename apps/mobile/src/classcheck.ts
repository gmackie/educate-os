/**
 * ClassCheck, the family's attendance and bus app (ADR-0018, amended 2026-11-29). This app keeps
 * learning and AI. Attendance and buses live in ClassCheck's parent app, and the Family tab only
 * links out to it: there is no attendance or bus screen here.
 */

/** Where the ClassCheck parent app is found, in the order the Family tab tries them. */
export const CLASSCHECK_PARENT = {
  /** The parent app's own scheme (`apps/parent/app.config.ts` in gmackie/classcheck). */
  app: 'classcheck://',
  /**
   * The parent app's store listings. Unset until ClassCheck's parent app is published; Preflight
   * has no store lane for `com.gmacko.classcheck` yet. Fill each one when its listing goes live.
   */
  store: { ios: undefined as string | undefined, android: undefined as string | undefined },
  /** ClassCheck's family pages on the web, which work without the app. */
  web: 'https://classcheck.io/family',
} as const;

/** The URLs to try for `platform`, in order: the app, its store listing if there is one, the web. */
export function classCheckParentUrls(platform: string): string[] {
  const store = platform === 'ios' ? CLASSCHECK_PARENT.store.ios
    : platform === 'android' ? CLASSCHECK_PARENT.store.android : undefined;
  return [CLASSCHECK_PARENT.app, ...(store === undefined ? [] : [store]), CLASSCHECK_PARENT.web];
}

/**
 * Opens the ClassCheck parent app, or the first fallback that opens. `open` is React Native's
 * `Linking.openURL`, which rejects when nothing handles a URL; that needs no `canOpenURL` query
 * declarations. Returns the URL that opened, or null when none did.
 */
export async function openClassCheckParent(open: (url: string) => Promise<unknown>, platform: string): Promise<string | null> {
  for (const url of classCheckParentUrls(platform)) {
    try {
      await open(url);
      return url;
    } catch {
      // Not installed or no handler: try the next one.
    }
  }
  return null;
}
