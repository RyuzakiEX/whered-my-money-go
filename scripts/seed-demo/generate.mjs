// The demo dataset (M4-B04): six months of plausible history for one user,
// generated from a fixed PRNG seed so the same anchor date always yields the
// same rows. Pure — no I/O, no clock: `anchor` is passed in, which is what
// lets tests assert exact figures.
//
// Shape of a month: two salary deposits, rent, three utilities, three
// subscriptions; every day several meals and rides, weekly groceries, and the
// occasional larger purchase; transfers for cash withdrawals, e-wallet
// top-ups, savings, and the credit card bill. Amounts are integer centavos
// (ADR-0005). Merchants are generic — nothing here is real data.

/** Changing this changes every generated row. Never change it casually. */
export const DEMO_SEED = 20_260_907;

/** Monthly limits, in centavos, by `[name, type]` of a default category. */
export const DEMO_BUDGETS = [
  { category: ['Housing', 'expense'], amountMinor: 20_000_00 },
  { category: ['Food', 'expense'], amountMinor: 50_000_00 },
  { category: ['Transportation', 'expense'], amountMinor: 12_000_00 },
];

/**
 * Savings goals (M6-B01): two of spec §13's three, at spec §13's saved
 * amounts (₱35,000 and ₱42,000) by the anchor's month. One is undated and
 * held in the savings account; one is dated six months out. Contributions are
 * ₱7,000 on the 16th of each of the last few whole months, so the projection
 * has a steady trailing rate to read. No PRNG: adding goals must not move a
 * single transaction.
 */
export const DEMO_GOALS = [
  {
    name: 'Emergency Fund',
    targetAmountMinor: 100_000_00,
    account: 'savings',
    monthsAhead: null,
    monthlyMinor: 7_000_00,
    monthsContributed: 5,
  },
  {
    name: 'Japan Trip',
    targetAmountMinor: 120_000_00,
    account: null,
    monthsAhead: 6,
    monthlyMinor: 7_000_00,
    monthsContributed: 6,
  },
];

/**
 * Recurring rules (M8-B11), by the day they fall on; 31 is a month's last day.
 * Every payment already in the history names its rule, and next month's rent is
 * paid early, so what is left to come is the rules' to project. No PRNG, and no
 * transaction is added or removed for them.
 */
export const DEMO_RULES = [
  {
    key: 'payday-mid',
    day: 15,
    type: 'income',
    account: 'bank',
    category: ['Salary', 'income'],
    amountMinor: 66_000_00,
    description: 'Payroll',
  },
  {
    key: 'payday-end',
    day: 31,
    type: 'income',
    account: 'bank',
    category: ['Salary', 'income'],
    amountMinor: 66_000_00,
    description: 'Payroll',
  },
  {
    key: 'rent',
    day: 1,
    type: 'expense',
    account: 'bank',
    category: ['Housing', 'expense'],
    amountMinor: 22_000_00,
    description: 'Rent',
  },
  {
    key: 'internet',
    day: 5,
    type: 'expense',
    account: 'card',
    category: ['Bills', 'expense'],
    amountMinor: 1_699_00,
    description: 'Home internet',
  },
  {
    key: 'streaming',
    day: 8,
    type: 'expense',
    account: 'card',
    category: ['Subscriptions', 'expense'],
    amountMinor: 549_00,
    description: 'Video streaming',
  },
];

export const DEMO_ACCOUNTS = [
  {
    key: 'cash',
    name: 'Wallet Cash',
    type: 'cash',
    openingBalanceMinor: 8_000_00,
  },
  {
    key: 'bank',
    name: 'Payroll Bank',
    type: 'bank',
    openingBalanceMinor: 140_000_00,
  },
  {
    key: 'ewallet',
    name: 'E-Wallet',
    type: 'ewallet',
    openingBalanceMinor: 2_000_00,
  },
  {
    key: 'card',
    name: 'Credit Card',
    type: 'credit_card',
    openingBalanceMinor: -25_000_00,
  },
  {
    key: 'savings',
    name: 'Emergency Fund',
    type: 'savings',
    openingBalanceMinor: 150_000_00,
    excludeFromSafeToSpend: true,
  },
];

/** mulberry32: a small, well-mixed 32-bit PRNG. Deterministic per seed. */
export function prng(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4_294_967_296;
  };
}

// --- calendar dates, as day numbers (no Date, no timezone) -----------------

function toDay(date) {
  let y = Number(date.slice(0, 4));
  const m = Number(date.slice(5, 7));
  const d = Number(date.slice(8, 10));
  y -= m <= 2 ? 1 : 0;
  const era = Math.floor(y / 400);
  const yoe = y - era * 400;
  const doy = Math.floor((153 * (m + (m > 2 ? -3 : 9)) + 2) / 5) + d - 1;
  return (
    era * 146_097 +
    yoe * 365 +
    Math.floor(yoe / 4) -
    Math.floor(yoe / 100) +
    doy -
    719_468
  );
}

function fromDay(n) {
  const z = n + 719_468;
  const era = Math.floor(z / 146_097);
  const doe = z - era * 146_097;
  const yoe = Math.floor(
    (doe -
      Math.floor(doe / 1460) +
      Math.floor(doe / 36_524) -
      Math.floor(doe / 146_096)) /
      365,
  );
  const doy = doe - (365 * yoe + Math.floor(yoe / 4) - Math.floor(yoe / 100));
  const mp = Math.floor((5 * doy + 2) / 153);
  const d = doy - Math.floor((153 * mp + 2) / 5) + 1;
  const m = mp + (mp < 10 ? 3 : -9);
  const y = yoe + era * 400 + (m <= 2 ? 1 : 0);
  return `${String(y).padStart(4, '0')}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
}

/** First day of the month `back` months before `date`'s month. */
function monthStart(date, back) {
  const index =
    Number(date.slice(0, 4)) * 12 + Number(date.slice(5, 7)) - 1 - back;
  const y = Math.floor(index / 12);
  const m = (index % 12) + 1;
  return `${String(y).padStart(4, '0')}-${String(m).padStart(2, '0')}-01`;
}

/** The `day` of the month starting on `start`, or its last day if shorter. */
function dayIn(start, day) {
  const last = toDay(monthStart(start, -1)) - 1;
  return fromDay(Math.min(toDay(start) + day - 1, last));
}

/**
 * Generates the dataset ending on `anchor` (the demo user's today).
 * Actuals run from the first day of the sixth month before the anchor's month
 * through the anchor — six whole months plus the month so far; a few scheduled rows fall after it.
 */
export function generateDemoData(anchor) {
  if (
    !/^\d{4}-\d{2}-\d{2}$/.test(anchor) ||
    fromDay(toDay(anchor)) !== anchor
  ) {
    throw new RangeError(
      `anchor must be a YYYY-MM-DD calendar date: ${anchor}`,
    );
  }
  const random = prng(DEMO_SEED);
  const int = (min, max) => min + Math.floor(random() * (max - min + 1));
  /** A peso amount between min and max, in centavos, often ending in .00. */
  const pesos = (min, max) => {
    const whole = int(min, max);
    return random() < 0.6 ? whole * 100 : whole * 100 + int(0, 99);
  };
  const pick = (items) => items[Math.floor(random() * items.length)];
  const uuid = () =>
    'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, (c) => {
      const r = Math.floor(random() * 16);
      return (c === 'x' ? r : (r & 0x3) | 0x8).toString(16);
    });

  const transactions = [];
  const add = (
    type,
    account,
    category,
    amountMinor,
    occurredOn,
    description,
  ) => {
    transactions.push({
      type,
      account,
      category,
      amountMinor,
      occurredOn,
      description,
      transferGroupId: null,
      transferDirection: null,
      rule: null,
      occurrenceOn: null,
    });
  };
  /** A payment of `key`'s occurrence on `occurrenceOn`, made on `on`. */
  const pay = (key, occurrenceOn, on, description) => {
    const rule = DEMO_RULES.find((r) => r.key === key);
    add(
      rule.type,
      rule.account,
      rule.category,
      rule.amountMinor,
      on,
      description ?? rule.description,
    );
    Object.assign(transactions.at(-1), { rule: key, occurrenceOn });
  };
  const expense = (account, category, amount, on, description) =>
    add('expense', account, category, amount, on, description);
  const income = (account, category, amount, on, description) =>
    add('income', account, category, amount, on, description);
  const transfer = (from, to, amountMinor, occurredOn, description) => {
    const transferGroupId = uuid();
    for (const [account, transferDirection] of [
      [from, 'out'],
      [to, 'in'],
    ]) {
      transactions.push({
        type: 'transfer',
        account,
        category: null,
        amountMinor,
        occurredOn,
        description,
        transferGroupId,
        transferDirection,
        rule: null,
        occurrenceOn: null,
      });
    }
  };

  const first = toDay(monthStart(anchor, 6));
  const last = toDay(anchor);
  const meals = [
    'Breakfast',
    'Lunch',
    'Merienda',
    'Dinner',
    'Coffee',
    'Snacks',
  ];
  const rides = ['Jeepney', 'Bus', 'Tricycle', 'Train', 'Ride-hailing'];

  for (let n = first; n <= last; n += 1) {
    const on = fromDay(n);
    const dayOfMonth = Number(on.slice(8, 10));
    const weekday = (((n + 4) % 7) + 7) % 7; // 0 = Sunday (1970-01-01 was a Thursday)

    // Monthly: payday on the 15th and the month's last day.
    if (dayOfMonth === 15) pay('payday-mid', on, on);
    if (on === dayIn(monthStart(on, 0), 31)) pay('payday-end', on, on);
    if (dayOfMonth === 1) {
      pay('rent', on, on);
      transfer('bank', 'savings', 8_000_00, on, 'Monthly savings');
    }
    if (dayOfMonth === 5) {
      expense(
        'bank',
        ['Bills', 'expense'],
        pesos(2_400, 4_800),
        on,
        'Electricity',
      );
      expense('bank', ['Bills', 'expense'], pesos(450, 900), on, 'Water');
      pay('internet', on, on);
    }
    if (dayOfMonth === 8) {
      pay('streaming', on, on);
      expense(
        'card',
        ['Subscriptions', 'expense'],
        279_00,
        on,
        'Music streaming',
      );
      expense(
        'card',
        ['Subscriptions', 'expense'],
        149_00,
        on,
        'Cloud storage',
      );
    }
    if (dayOfMonth === 20) {
      transfer('bank', 'card', pesos(28_000, 36_000), on, 'Card payment');
      if (random() < 0.5) {
        income(
          'bank',
          ['Freelance', 'income'],
          pesos(6_000, 18_000),
          on,
          'Design project',
        );
      }
    }
    if (dayOfMonth === 12) {
      expense(
        'ewallet',
        ['Education', 'expense'],
        pesos(800, 2_500),
        on,
        'Online course',
      );
    }

    // Weekly: groceries on Saturday, cash withdrawal and top-up on Monday.
    if (weekday === 6) {
      expense(
        pick(['card', 'bank']),
        ['Food', 'expense'],
        pesos(2_200, 5_200),
        on,
        'Groceries',
      );
    }
    if (weekday === 1) {
      transfer('bank', 'cash', 8_500_00, on, 'ATM withdrawal');
      transfer('bank', 'ewallet', 5_000_00, on, 'E-wallet top-up');
    }

    // Daily: meals and rides, the bulk of the history.
    const mealCount = int(12, 16);
    for (let i = 0; i < mealCount; i += 1) {
      expense(
        pick(['cash', 'cash', 'ewallet', 'card']),
        ['Food', 'expense'],
        pesos(25, 180),
        on,
        pick(meals),
      );
    }
    const rideCount = int(8, 11);
    for (let i = 0; i < rideCount; i += 1) {
      expense(
        pick(['cash', 'cash', 'ewallet']),
        ['Transportation', 'expense'],
        pesos(13, 60),
        on,
        pick(rides),
      );
    }

    // Occasional: shopping, entertainment, health, one-off big purchases.
    if (random() < 0.35) {
      expense(
        pick(['card', 'ewallet']),
        ['Shopping', 'expense'],
        pesos(250, 2_500),
        on,
        'Shopping',
      );
    }
    if (random() < 0.2) {
      expense(
        pick(['card', 'cash']),
        ['Entertainment', 'expense'],
        pesos(300, 1_500),
        on,
        'Movies',
      );
    }
    if (random() < 0.06) {
      expense(
        pick(['cash', 'card']),
        ['Health', 'expense'],
        pesos(200, 3_000),
        on,
        'Pharmacy',
      );
    }
    if (random() < 0.02) {
      expense(
        'card',
        ['Shopping', 'expense'],
        pesos(8_000, 25_000),
        on,
        'Appliance',
      );
    }
    if (random() < 0.08) {
      // Uncategorised: recorded in a hurry and never filed.
      expense('cash', null, pesos(50, 600), on, null);
    }
    if (random() < 0.03) {
      income('ewallet', ['Gift', 'income'], pesos(500, 3_000), on, 'Gift');
    }
  }

  // Bill paid early: next month's rent, paid three days before it is due.
  // The dedupe against the recurring rent needs this case to exist.
  const nextMonth = monthStart(anchor, -1);
  const early = fromDay(Math.min(last, toDay(nextMonth) - 3));
  pay('rent', nextMonth, early, 'Rent (paid early)');

  // Scheduled: rows after today, excluded from every actuals figure.
  expense(
    'bank',
    ['Bills', 'expense'],
    3_150_00,
    fromDay(last + 5),
    'Electricity (scheduled)',
  );
  income(
    'bank',
    ['Freelance', 'income'],
    15_000_00,
    fromDay(last + 10),
    'Invoice (expected)',
  );

  const firstMonth = fromDay(first);
  const rules = DEMO_RULES.map(({ day, ...rule }) => {
    // The start date is the anchor of every later one, so a rule for the 31st
    // must start on a 31st: in a short first month, that is the month before.
    const inFirst = dayIn(firstMonth, day);
    const startOn =
      Number(inFirst.slice(8)) === day
        ? inFirst
        : dayIn(monthStart(firstMonth, 1), day);
    const thisMonth = dayIn(monthStart(anchor, 0), day);
    return {
      ...rule,
      frequency: 'monthly',
      startOn,
      // The cache the app keeps: the first date from today on, paid or not.
      nextOn: thisMonth >= anchor ? thisMonth : dayIn(nextMonth, day),
    };
  });

  // Budgets (M5-B01): the anchor's month and the one before, so "copy last
  // month's budgets" (M5-B06) has a source. Over budget is the normal case
  // (m5-budgets.md): Housing is always over, because next month's rent is
  // paid early within this month; Food usually is; Transportation is under.
  const budgets = [monthStart(anchor, 1), monthStart(anchor, 0)].flatMap(
    (periodStart) => DEMO_BUDGETS.map((budget) => ({ ...budget, periodStart })),
  );

  const goals = DEMO_GOALS.map((goal) => ({
    name: goal.name,
    targetAmountMinor: goal.targetAmountMinor,
    account: goal.account,
    targetDate:
      goal.monthsAhead === null ? null : monthStart(anchor, -goal.monthsAhead),
    contributions: Array.from({ length: goal.monthsContributed }, (_, i) => ({
      amountMinor: goal.monthlyMinor,
      occurredOn: fromDay(
        toDay(monthStart(anchor, goal.monthsContributed - i)) + 15,
      ),
    })),
  }));

  return {
    anchor,
    accounts: DEMO_ACCOUNTS,
    rules,
    transactions,
    budgets,
    goals,
  };
}
