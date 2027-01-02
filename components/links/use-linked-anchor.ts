'use client';

// Which row the URL's #fragment names, so a list can mark it. Not CSS
// :target: client-side navigation does not update that.

import { useSyncExternalStore } from 'react';

export function useLinkedAnchor(): string {
  return useSyncExternalStore(
    (onChange) => {
      window.addEventListener('hashchange', onChange);
      return () => {
        window.removeEventListener('hashchange', onChange);
      };
    },
    () => window.location.hash.slice(1),
    () => '',
  );
}
