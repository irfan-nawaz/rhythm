// Browser-side API client. Every call goes to /api/* on the same origin as the
// pages, so the httpOnly session cookie is sent automatically.

export interface Me {
  id: string;
  email: string;
  name: string;
  timezone: string;
  theme: 'system' | 'light' | 'dark' | 'kids' | 'large';
  locale: 'en' | 'hi';
  notifyPush: boolean;
  notifyEmail: boolean;
  kcalTarget: number | null;
  proteinTargetG: number | null;
  carbsTargetG: number | null;
  fatTargetG: number | null;
  /** For amounts: bills, spending, balances. Set on the Money accounts page. */
  currency: string;
  /** Whether this server has Ask Rhythm. */
  assistant?: boolean;
}

export type Status = 'pending' | 'due' | 'overdue' | 'done';
export type ScheduleType = 'daily' | 'weekly' | 'weekly_quota' | 'once' | 'monthly' | 'yearly' | 'every_n_days' | 'after_done';
export type Meal = 'breakfast' | 'lunch' | 'dinner' | 'snack';
/** Logging this meal, a workout or your weight ticks the task off. */
export type AutoComplete = Meal | 'workout' | 'weight';

export interface TodayItem {
  id: string;
  title: string;
  emoji: string | null;
  groupName: string;
  groupKind: 'personal' | 'shared';
  scheduleType: ScheduleType;
  dueTime: string;
  /** The day it was due. Earlier than the viewed day for a bill or one-off that's still waiting. */
  dueDate: string;
  /** The day a tick counts for: send this when ticking or unticking. */
  occurrenceDate: string;
  autoComplete: AutoComplete | null;
  /** A bill: ticking it off records this much as spent. */
  amount: number | null;
  assigneeName: string | null;
  completedAt: string | null;
  streak: number;
  status: Status;
}

export interface WeeklyItem {
  id: string;
  title: string;
  emoji: string | null;
  groupName: string;
  groupKind: 'personal' | 'shared';
  assigneeName: string | null;
  target: number;
  countThisWeek: number;
  doneToday: boolean;
  status: Status;
}

export interface TodayResponse {
  date: string;
  today: string;
  summary: { total: number; done: number };
  items: TodayItem[];
  weekly: WeeklyItem[];
}

export interface Group {
  id: string;
  name: string;
  kind: 'personal' | 'shared';
  timezone: string;
  role: 'owner' | 'admin' | 'member';
  memberId: string;
  memberCount: number;
}

export interface Member {
  id: string;
  name: string;
  role: 'owner' | 'admin' | 'member';
  hasAccount: boolean;
  isYou: boolean;
  email: string | null;
}

export interface Task {
  id: string;
  groupId: string;
  title: string;
  emoji: string | null;
  notes: string | null;
  scheduleType: ScheduleType;
  daysOfWeek: number[] | null;
  dueTime: string;
  timesPerWeek: number | null;
  graceMinutes: number;
  notify: boolean;
  /** Also a heads-up at the due time, not only once it's late. */
  remindAtDue: boolean;
  /** once: the date. every_n_days: the first date. after_done: when it's first due. */
  startDate: string | null;
  intervalDays: number | null;
  /** monthly and yearly; 31 means the last day of a shorter month. */
  dayOfMonth: number | null;
  monthOfYear: number | null;
  /** Tell this member if it's still not done escalateAfterMinutes after the reminder. */
  escalateMemberId: string | null;
  escalateAfterMinutes: number;
  escalateName: string | null;
  autoComplete: AutoComplete | null;
  /** A bill's amount and spending category. */
  amount: number | null;
  moneyCategory: ExpenseCategory | null;
  active: boolean;
  assigneeMemberId: string | null;
  groupName: string;
  groupKind: 'personal' | 'shared';
  assigneeName: string | null;
}

/** done: ticked. late: a bill or one-off ticked after its day. missed: its day passed. open: still to do. upcoming: still to come. */
export type CellState = 'done' | 'late' | 'missed' | 'open' | 'upcoming';

export interface CalendarTask {
  id: string;
  title: string;
  emoji: string | null;
  groupName: string;
  groupKind: 'personal' | 'shared';
  scheduleType: ScheduleType;
  dueTime: string;
  daysOfWeek: number[] | null;
  timesPerWeek: number | null;
  intervalDays: number | null;
  amount: number | null;
  assigneeName: string | null;
}

/** GET /api/calendar?from&to: the week, month and year views. */
export interface CalendarResponse {
  from: string;
  to: string;
  today: string;
  tasks: CalendarTask[];
  /** Every day in the range; weekly quotas aren't counted per day. */
  days: { date: string; scheduled: number; done: number }[];
  /** Per task, per day; only for ranges up to 42 days. */
  cells?: Record<string, Record<string, CellState>>;
  weeks: { taskId: string; weekStart: string; count: number; target: number; state: 'met' | 'missed' | 'open' | 'upcoming' }[];
  /** One-offs, monthly and yearly dates, and anything every two weeks or less often. */
  dated: { taskId: string; date: string; state: CellState }[];
  /** Per task: occurrences whose day has passed (or done today), and how many were done. */
  stats: { taskId: string; due: number; done: number }[];
}

/** What logging a meal or a set ticked off on Today. */
export interface Ticked {
  taskId: string;
  title: string;
}

export type ExerciseKind = 'weight_reps' | 'bodyweight_reps' | 'duration' | 'distance_duration';

export interface Exercise {
  id: string;
  name: string;
  muscleGroup: string;
  equipment: string;
  kind: ExerciseKind;
  custom: boolean;
}

export interface WorkoutSummary {
  id: string;
  title: string;
  startedAt: string;
  endedAt: string | null;
  routineId: string | null;
  setCount: number;
  volumeKg: number;
  exercises: string[];
}

/** One exercise of a routine or a workout's plan: sets, and reps to aim for (none for timed ones). */
export interface PlanItem {
  exerciseId: string;
  sets: number;
  reps: number | null;
}

export interface SetValues {
  reps: number | null;
  weightKg: number | null;
  durationSec: number | null;
  distanceM: number | null;
}

/** GET /api/routines */
export interface Routine {
  id: string;
  name: string;
  emoji: string | null;
  /** When a workout from it last had sets logged. */
  lastDone: string | null;
  timesDone: number;
  exercises: (PlanItem & { name: string; kind: ExerciseKind })[];
}
export interface RoutinesResponse {
  routines: Routine[];
  /** The routine done longest ago, for a rotation like push, pull, legs. */
  upNext: string | null;
}

/** A card on the workout page. */
export interface WorkoutExercise {
  exerciseId: string;
  name: string;
  kind: ExerciseKind;
  equipment: string;
  muscleGroup: string;
  target: { sets: number; reps: number | null } | null;
  last: { workoutId: string; startedAt: string; sets: SetValues[] } | null;
  /** What to fill in for the next set; `up` when it's a step heavier than last time. */
  suggestion: SetValues & { up: boolean };
}

/** GET /api/workouts/:id */
export interface WorkoutDetail {
  workout: { id: string; title: string; routineId: string | null; startedAt: string; endedAt: string | null; notes: string | null; plan: PlanItem[] };
  exercises: WorkoutExercise[];
  sets: WorkoutSet[];
}

export interface WorkoutSet {
  id: string;
  exerciseId: string;
  exerciseName: string;
  exerciseKind: ExerciseKind;
  position: number;
  reps: number | null;
  weightKg: number | null;
  durationSec: number | null;
  distanceM: number | null;
}

/** A weight, in kilos, on a day. */
export interface WeightPoint {
  day: string;
  kg: number;
}

/** GET /api/weight */
export interface WeightOverview {
  today: string;
  /** Oldest first, one a day. */
  entries: WeightPoint[];
  /** The line through the daily ups and downs, on the same days. */
  trend: WeightPoint[];
  latest: WeightPoint | null;
  trendKg: number | null;
  /** Kilos a week, negative when losing. Null until there are two weeks to go on. */
  perWeek: number | null;
  losingTooFast: boolean;
  goal: {
    targetKg: number;
    targetDay: string | null;
    startKg: number;
    startDay: string;
    percent: number;
    leftKg: number;
    reached: boolean;
    /** The day it's reached at the current pace. */
    expectedDay: string | null;
    schedule: 'on_time' | 'late' | null;
    /** When it's late: a date that works at a healthy pace. */
    laterDay: string | null;
  } | null;
  heightCm: number | null;
  /** The lowest healthy goal for their height. */
  lowestGoalKg: number | null;
  /** The task that ticks itself off when they log their weight. */
  reminder: Pick<Task, 'id' | 'title' | 'scheduleType' | 'daysOfWeek' | 'dueTime'> | null;
}

export interface Food {
  id: string;
  name: string;
  brand: string | null;
  kcal: number;
  proteinG: number;
  carbsG: number;
  fatG: number;
  servingG: number;
  servingLabel: string | null;
  custom: boolean;
  lastQuantityG?: number;
}

export interface FoodEntry {
  id: string;
  foodName: string;
  meal: Meal;
  /** Null for a planned meal logged in servings. */
  quantityG: number | null;
  servings: number | null;
  recipeId: string | null;
  mealPlanId: string | null;
  kcal: number;
  proteinG: number;
  carbsG: number;
  fatG: number;
}

export interface AppNotification {
  id: string;
  kind: string;
  title: string;
  body: string;
  status: 'queued' | 'sent' | 'skipped' | 'failed' | 'cancelled';
  channels: ('push' | 'email' | 'ntfy' | 'webhook')[];
  error: string | null;
  createdAt: string;
}

export class ApiError extends Error {
  constructor(
    public readonly status: number,
    public readonly code: string,
    message: string,
    public readonly details?: { path: string; message: string }[],
  ) {
    super(message);
  }
}

async function request<T>(method: string, path: string, body?: unknown): Promise<T> {
  const res = await fetch(path, {
    method,
    credentials: 'same-origin',
    headers: body === undefined ? undefined : { 'content-type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  if (res.status === 204) return undefined as T;
  const data = await res.json().catch(() => null);
  if (!res.ok) {
    if (res.status === 401 && !path.startsWith('/api/auth')) window.location.assign('/login');
    const error = data?.error ?? {};
    throw new ApiError(res.status, error.code ?? 'error', error.message ?? `Request failed (${res.status})`, error.details);
  }
  return data as T;
}

export const api = {
  get: <T>(path: string) => request<T>('GET', path),
  post: <T>(path: string, body: unknown = {}) => request<T>('POST', path, body),
  patch: <T>(path: string, body: unknown) => request<T>('PATCH', path, body),
  put: <T>(path: string, body: unknown) => request<T>('PUT', path, body),
  del: <T = void>(path: string, body?: unknown) => request<T>('DELETE', path, body),
};

/** ntfy on this server, and the person's private topic if they turned it on (GET /api/ntfy). */
export interface NtfySettings {
  available: boolean;
  /** The address phones subscribe to. */
  server: string | null;
  topic: string | null;
  /** ntfy:// link that opens the Android app on the topic. */
  link: string | null;
}

export interface Webhook {
  id: string;
  url: string;
  description: string | null;
  lastStatus: number | null;
  lastDeliveryAt: string | null;
  secret?: string;
}

/** An invite link that still works. The link itself is shown once, when it's made. */
export interface Invite {
  id: string;
  /** Set: the link lets this managed member sign in on their own phone. */
  memberId: string | null;
  memberName?: string | null;
  uses: number;
  maxUses: number;
  expiresAt: string;
  createdAt: string;
}

/** What /join/[token] shows before you accept. */
export interface InvitePreview {
  invite: { groupName: string; memberName: string | null; invitedBy: string | null; expiresAt: string };
  signedIn: boolean;
  alreadyMember: boolean;
  groupId: string | null;
}

/**
 * A message to show next to a form. Validation details come from the API in
 * English; pass the translated "can't connect" text for network failures.
 */
export function errorMessage(err: unknown, offline = "Can't reach Rhythm. Check your connection and try again."): string {
  if (err instanceof ApiError) {
    if (err.details?.length) return err.details.map((d) => (d.path ? `${d.path}: ${d.message}` : d.message)).join('. ');
    return err.message;
  }
  if (err instanceof TypeError) return offline;
  return err instanceof Error ? err.message : 'Something went wrong';
}

// ---------------------------------------------------------------- money

export const EXPENSE_CATEGORIES = [
  'groceries', 'housing', 'bills', 'eating_out', 'transport', 'health', 'kids', 'shopping',
  'fun', 'travel', 'family', 'insurance', 'loans', 'saving', 'other',
] as const;
export const INCOME_CATEGORIES = ['salary', 'business', 'interest', 'gift', 'other_income'] as const;
export type ExpenseCategory = (typeof EXPENSE_CATEGORIES)[number];
export type IncomeCategory = (typeof INCOME_CATEGORIES)[number];
export type MoneyCategory = ExpenseCategory | IncomeCategory;

export const ACCOUNT_KINDS = ['bank', 'cash', 'deposit', 'stocks', 'funds', 'retirement', 'gold', 'property', 'other'] as const;
export type AccountKind = (typeof ACCOUNT_KINDS)[number];
export const ASSET_CLASSES = ['cash', 'debt', 'equity', 'gold', 'other'] as const;
export type AssetClass = (typeof ASSET_CLASSES)[number];
export type Targets = Record<AssetClass, number | null>;

export interface MoneySettings {
  currency: string;
  cushion: number;
  emergencyMonths: number;
  mainAccountId: string | null;
  targets: Targets;
}

export interface Allocation {
  total: number;
  hasTarget: boolean;
  classes: { assetClass: AssetClass; value: number; share: number; target: number | null; drift: number | null }[];
}

export interface ForecastEvent {
  date: string;
  /** Earlier than `date` for an overdue bill, which counts as due today. */
  dueDate: string;
  kind: 'bill' | 'income';
  title: string;
  amount: number;
  taskId: string | null;
  emoji: string | null;
}

/** GET /api/money */
export interface MoneyOverview {
  currency: string;
  today: string;
  horizonDays: number;
  accounts: { id: string; name: string; spendable: boolean }[];
  mainAccountId: string | null;
  available: { total: number; accounts: { id: string; name: string; value: number }[] };
  forecast: {
    start: number;
    cushion: number;
    everydayPerDay: number;
    days: { date: string; balance: number }[];
    events: ForecastEvent[];
    lowest: { date: string; balance: number };
    shortfall: { date: string; amount: number; bill: { taskId: string; title: string; amount: number; dueDate: string } | null } | null;
    billsTotal: number;
    incomeTotal: number;
  };
  month: {
    month: string;
    spent: number;
    saved: number;
    received: number;
    categories: { category: ExpenseCategory; spent: number; budget: number | null }[];
  };
  portfolio: {
    netWorth: number;
    allocation: Allocation;
    emergency: { reachable: number; monthlySpend: number; months: number | null; target: number };
  };
  goals: MoneyGoal[];
  trend: { month: string; value: number }[];
  setup: { accounts: number; spendable: number; income: number; bills: number; staleDays: number | null };
}

export interface MoneyGoal {
  id: string;
  name: string;
  emoji: string | null;
  targetAmount: number;
  targetDate: string | null;
  accountId: string | null;
  accountName: string | null;
  savedAmount: number;
  saved: number;
  remaining: number;
  percent: number;
  perMonth: number | null;
  monthsLeft: number | null;
}

export interface MoneyAccount {
  id: string;
  name: string;
  kind: AccountKind;
  assetClass: AssetClass;
  spendable: boolean;
  archived: boolean;
  recordedBalance: number | null;
  recordedOn: string | null;
  value: number;
  staleDays: number | null;
}

/** GET /api/money/accounts */
export interface MoneyAccountsResponse {
  currency: string;
  today: string;
  settings: MoneySettings;
  accounts: MoneyAccount[];
  netWorth: number;
  allocation: Allocation;
}

export interface MoneyEntry {
  id: string;
  kind: 'expense' | 'income';
  amount: number;
  category: MoneyCategory;
  note: string | null;
  spentOn: string;
  accountId: string | null;
  accountName: string | null;
  /** Set when paying a bill recorded it. */
  taskId: string | null;
  occurrenceDate: string | null;
}

/** GET /api/money/entries?month= */
export interface MoneyEntriesResponse {
  currency: string;
  today: string;
  month: string;
  mainAccountId: string | null;
  entries: MoneyEntry[];
  budgets: { category: ExpenseCategory; monthlyLimit: number }[];
  accounts: { id: string; name: string; spendable: boolean }[];
}

export type IncomeSchedule = 'weekly' | 'every_n_days' | 'monthly' | 'yearly' | 'once';

export interface MoneyIncome {
  id: string;
  name: string;
  amount: number;
  scheduleType: IncomeSchedule;
  daysOfWeek: number[] | null;
  dayOfMonth: number | null;
  monthOfYear: number | null;
  intervalDays: number | null;
  startDate: string | null;
  accountId: string | null;
  next: string | null;
  perMonth: number;
}

export interface MoneyBill {
  id: string;
  title: string;
  emoji: string | null;
  amount: number;
  moneyCategory: ExpenseCategory | null;
  scheduleType: ScheduleType;
  daysOfWeek: number[] | null;
  dayOfMonth: number | null;
  monthOfYear: number | null;
  intervalDays: number | null;
  startDate: string | null;
  dueTime: string;
  groupName: string;
  groupKind: 'personal' | 'shared';
  assigneeName: string | null;
  next: string | null;
  lastPaid: string | null;
  perMonth: number;
}

/** GET /api/money/bills */
export interface MoneyBillsResponse {
  currency: string;
  today: string;
  everydayPerDay: number;
  bills: MoneyBill[];
  income: MoneyIncome[];
}

// ---------------------------------------------------------------- kitchen

export const UNITS = ['g', 'kg', 'ml', 'l', 'pcs', 'tsp', 'tbsp', 'cup', 'bunch', 'pack'] as const;
export type Unit = (typeof UNITS)[number];
export const AISLES = ['produce', 'dairy', 'meat', 'bakery', 'grains', 'pulses', 'spices', 'pantry', 'frozen', 'household', 'other'] as const;
export type Aisle = (typeof AISLES)[number];

export interface Ingredient {
  name: string;
  /** Null: "to taste". */
  quantity: number | null;
  unit: Unit | null;
}

export interface RecipeSummary {
  id: string;
  title: string;
  emoji: string | null;
  servings: number;
  prepMinutes: number | null;
  kcal: number | null;
  proteinG: number | null;
  carbsG: number | null;
  fatG: number | null;
  ingredientCount: number;
  nextDay: string | null;
  upcoming: number;
}

export interface Recipe extends Omit<RecipeSummary, 'ingredientCount' | 'nextDay' | 'upcoming'> {
  groupId: string;
  steps: string | null;
  ingredients: Ingredient[];
}

/** GET /api/groups/:id/recipes */
export interface RecipesResponse {
  recipes: RecipeSummary[];
  ingredientNames: string[];
}

export interface KitchenWeek {
  start: string;
  end: string;
  /** The first day still to cook or shop for: today in the current week. */
  from: string;
  today: string;
}

export interface KitchenGroup {
  id: string;
  name: string;
  kind: 'personal' | 'shared';
}

export interface PlanEntry {
  id: string;
  day: string;
  meal: Meal;
  servings: number;
  note: string | null;
  recipe: { id: string; title: string; emoji: string | null; servings: number; prepMinutes: number | null; kcal: number | null } | null;
  /** Whether you've logged it to your food log. */
  logged: boolean;
}

export interface PrepItem {
  recipeId: string;
  title: string;
  emoji: string | null;
  servings: number;
  prepMinutes: number | null;
  meals: { day: string; meal: Meal }[];
  ingredients: Ingredient[];
}

/** GET /api/groups/:id/meal-plan?week= */
export interface PlanResponse {
  group: KitchenGroup;
  week: KitchenWeek;
  entries: PlanEntry[];
  prep: PrepItem[];
  previousWeekCount: number;
}

export interface QuantityPart {
  quantity: number;
  unit: Unit;
}

export type GroceryState = 'todo' | 'more' | 'bought' | 'have' | 'staple';

export interface GroceryItem {
  key: string;
  name: string;
  aisle: Aisle;
  parts: QuantityPart[];
  coveredParts: QuantityPart[];
  toTaste: boolean;
  state: GroceryState;
  staple: boolean;
  checkedBy: string | null;
  sources: { recipeId: string; title: string; emoji: string | null; days: string[] }[];
}

export interface GroceryExtra {
  id: string;
  name: string;
  note: string | null;
  aisle: Aisle;
  bought: boolean;
  addedBy: string | null;
}

/** GET /api/groups/:id/groceries?week= */
export interface GroceriesResponse {
  group: KitchenGroup;
  week: KitchenWeek;
  items: GroceryItem[];
  extras: GroceryExtra[];
  plannedMeals: number;
}

/** GET /api/meal-plan/today?date= */
export interface PlannedToday {
  id: string;
  day: string;
  meal: Meal;
  servings: number;
  note: string | null;
  groupId: string;
  groupName: string;
  groupKind: 'personal' | 'shared';
  recipeId: string | null;
  title: string | null;
  emoji: string | null;
  kcal: number | null;
  logged: boolean;
}

// ---------------------------------------------------------------- home

export type Severity = 'critical' | 'high' | 'medium' | 'low';

/** One line of "Needs you" on Home, most urgent first. */
export type AttentionItem =
  | {
      kind: 'task' | 'bill';
      key: string;
      severity: Severity;
      taskId: string;
      title: string;
      emoji: string | null;
      occurrenceDate: string;
      dueAt: string;
      status: 'due' | 'overdue';
      assigneeName: string | null;
      amount: number | null;
    }
  | { kind: 'bill_soon'; key: string; severity: Severity; taskId: string; title: string; emoji: string | null; date: string; amount: number }
  | { kind: 'weekly'; key: string; severity: Severity; taskId: string; title: string; emoji: string | null; count: number; target: number; daysLeft: number }
  | {
      kind: 'catch_up';
      key: string;
      severity: Severity;
      count: number;
      tasks: { title: string; emoji: string | null; assigneeName: string | null }[];
    }
  | { kind: 'shortfall'; key: string; severity: Severity; date: string; amount: number; bill: string | null }
  | { kind: 'budget'; key: string; severity: Severity; category: string; spent: number; budget: number }
  | { kind: 'stale_balances'; key: string; severity: Severity; days: number };

/** GET /api/dashboard. A section is null when the person doesn't use that part of the app. */
export interface DashboardResponse {
  today: string;
  attention: AttentionItem[];
  tasks: {
    done: number;
    total: number;
    next: { id: string; title: string; emoji: string | null; dueAt: string; assigneeName: string | null } | null;
    weekly: { id: string; title: string; emoji: string | null; count: number; target: number; status: Status }[];
  } | null;
  money: {
    currency: string;
    available: number;
    cushion: number;
    lowest: { date: string; balance: number };
    /** What could go on extras without dipping into the cushion. */
    safeToSpend: number;
    short: { date: string; amount: number } | null;
    nextBill: { title: string; emoji: string | null; amount: number; date: string } | null;
    nextIncome: { title: string; amount: number; date: string } | null;
    monthSpent: number;
  } | null;
  food: {
    kcal: { value: number; goal: number | null };
    proteinG: { value: number; goal: number | null };
    entries: number;
    /** Planned for today and not logged yet. */
    planned: { id: string; meal: Meal; servings: number; recipeId: string; title: string; emoji: string | null; kcal: number | null; groupId: string; groupName: string }[];
  } | null;
  groceries: { groupId: string; groupName: string; week: string; done: number; total: number; toBuy: number } | null;
  fitness: {
    thisWeek: number;
    last: { id: string; title: string; startedAt: string } | null;
    /** A workout left open with sets in it. */
    inProgress: { id: string; title: string } | null;
    upNext: { id: string; name: string; emoji: string | null } | null;
    /** Their weight now (the trend), for people who log it. leftKg: still to go to the goal. */
    weight: { kg: number; day: string; perWeek: number | null; leftKg: number | null } | null;
  } | null;
  /** Changes the assistant or an AI app prepared that wait for a yes. */
  waitingForYou?: number;
  /** Sections that failed or took too long this time. */
  unavailable: ('tasks' | 'money' | 'food' | 'groceries' | 'fitness')[];
}

// ---------------------------------------------------------------- ask rhythm

export type Specialist = 'tasks' | 'fitness' | 'support' | 'other';

/** A change that was prepared. It happens when the person approves it, and not before. */
export interface AssistantDraft {
  id: string;
  /** The AI app that prepared it, or null for Ask Rhythm itself. */
  app: string | null;
  tool: string;
  card: { title: string; lines: { label: string; value: string; before?: string }[]; note?: string };
  status: 'waiting' | 'applying' | 'approved' | 'declined' | 'failed';
  error: string | null;
  /** Where to see it once it's done. */
  href: string | null;
}

export interface AssistantMessage {
  id: string;
  role: 'person' | 'assistant';
  text: string;
  status: 'queued' | 'working' | 'done' | 'failed' | 'stopped';
  specialists: Specialist[];
  /** What it looked at, in order. */
  steps: { specialist: Specialist; tool: string; ok: boolean }[];
  error: 'unreachable' | 'missing' | 'busy' | 'broken' | 'late' | null;
  /** The model that wrote it. Null for a plain "Okay, nothing changed", which needs none. */
  model: string | null;
  /** The second model answered, because the first one was down. */
  fallback: boolean;
  /** They reported it as wrong. */
  reported: boolean;
  createdAt: string;
  drafts: AssistantDraft[];
}

/** GET /api/assistant */
export interface AssistantResponse {
  available: boolean;
  model: string | null;
  /** When questions leave your own machines and go to Claude: never, always, or while your own model is down. */
  sentOut: 'never' | 'always' | 'when_down';
  chat: { id: string; messages: AssistantMessage[] } | null;
  /** Changes other AI apps prepared, waiting for a yes. */
  fromApps: AssistantDraft[];
  keptDays: number;
}

// ---------------------------------------------------------------- connected apps

/** GET /api/oauth/request: who asks to be let in, or where to send people back to when the link is wrong. */
export type ConnectRequest = { app: { name: string; host: string | null } } | { back: string };

/** An AI app somebody connected to Rhythm. */
export interface ConnectedApp {
  id: string;
  name: string;
  /** Where it sent them back to. Null for an app on their own computer. */
  host: string | null;
  createdAt: string;
  lastUsedAt: string | null;
}

/** GET /api/connected-apps */
export interface ConnectedAppsResponse {
  /** What to paste into the other app. */
  address: string;
  apps: ConnectedApp[];
}
