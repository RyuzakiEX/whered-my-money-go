'use client';

// Client boundary justification: reads the URL's #fragment, which the server
// never receives.
//
// A link to a goal can name one in a folded section (Reached, Archived).
// Client-side navigation neither opens the section nor scrolls into it.

import { useEffect } from 'react';

export function RevealLinkedGoal() {
  useEffect(() => {
    function reveal() {
      const { hash } = window.location;
      if (!hash.startsWith('#goal-')) return;
      const goal = document.getElementById(hash.slice(1));
      const section = goal?.closest('details');
      if (!goal || !section || section.open) return;
      section.open = true;
      goal.scrollIntoView({ block: 'center' });
    }
    reveal();
    window.addEventListener('hashchange', reveal);
    return () => {
      window.removeEventListener('hashchange', reveal);
    };
  }, []);
  return null;
}
