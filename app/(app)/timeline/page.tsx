import type { Metadata } from 'next';

export const metadata: Metadata = { title: 'Timeline' };

// Placeholder — built in M8.
export default function Page() {
  return (
    <>
      <h1 className="text-2xl font-semibold">Timeline</h1>
      <p className="mt-2 text-muted-foreground">
        Coming soon: your upcoming bills and income in date order, and what your
        balance will look like after each one.
      </p>
    </>
  );
}
