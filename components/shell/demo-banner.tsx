// The notice on every app page of a demo (M9-B13): what it is, when it goes,
// and the way to a real account. A form rather than a link, because leaving
// has to sign the demo out first (endDemo).

export function DemoBanner({ endAction }: { endAction: () => Promise<void> }) {
  return (
    <section
      aria-label="Demo"
      className="flex flex-wrap items-center gap-x-3 border-b bg-muted px-6 py-1 text-sm"
    >
      <p className="py-2">
        You’re in a demo with sample data. Change anything you like: only you
        can see it, and it’s deleted after 24 hours. Ending it is final, and a
        new account starts empty.
      </p>
      <form action={endAction}>
        <button
          type="submit"
          className="inline-flex min-h-11 items-center font-medium underline underline-offset-4"
        >
          End demo and create an account
        </button>
      </form>
    </section>
  );
}
