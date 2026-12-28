import { and, desc, eq, inArray, ne, sql } from 'drizzle-orm';
import { db } from '../db/index.ts';
import {
  auditLogs,
  capitalContributions,
  expenseCategories,
  expenseRecords,
  goldProduction,
  miningActivityRecords,
  notifications,
  operationalLockEvents,
  reportRequests,
  taskAssignments,
  tasks,
  userProfiles,
  users,
} from '../db/schema.ts';
import {
  DEFAULT_EXPENSE_CATEGORIES,
  formatMiningUnitLabel,
  generateTaskPerformanceReport,
  getMiningTaskSpec,
  getUtcBoundsForTZDateRange,
  resolveTaskStatus,
  SYSTEM_TASK_COST_CATEGORY,
  toKg,
  type TaskPerformanceReport,
  type TaskStatus,
} from '../lib/shared.ts';

export async function ensureDefaultExpenseCategories() {
  try {
    for (const name of DEFAULT_EXPENSE_CATEGORIES) {
      await db
        .insert(expenseCategories)
        .values({ name, isDefault: true })
        .onConflictDoNothing({ target: expenseCategories.name });
    }
    await db
      .insert(expenseCategories)
      .values({ name: SYSTEM_TASK_COST_CATEGORY, isDefault: true })
      .onConflictDoNothing({ target: expenseCategories.name });
  } catch (err) {
    console.error('Failed to ensure default expense categories:', err);
  }
}

export async function getOrCreateTaskCostCategoryId(): Promise<number> {
  const existing = await db
    .select({ id: expenseCategories.id })
    .from(expenseCategories)
    .where(eq(expenseCategories.name, SYSTEM_TASK_COST_CATEGORY))
    .limit(1);
  if (existing.length > 0) return existing[0].id;
  const [created] = await db
    .insert(expenseCategories)
    .values({ name: SYSTEM_TASK_COST_CATEGORY, isDefault: true })
    .onConflictDoNothing({ target: expenseCategories.name })
    .returning({ id: expenseCategories.id });
  if (created) return created.id;
  const [refetched] = await db
    .select({ id: expenseCategories.id })
    .from(expenseCategories)
    .where(eq(expenseCategories.name, SYSTEM_TASK_COST_CATEGORY))
    .limit(1);
  return refetched.id;
}

export async function writeAuditLog(params: {
  actorUserId?: number | null;
  actorEmail?: string | null;
  actorRole?: string | null;
  action: string;
  entityType: string;
  entityId?: string | number | null;
  summary: string;
  metadata?: Record<string, unknown>;
  isBackdated?: boolean;
  backdateReason?: string | null;
}) {
  try {
    await db.insert(auditLogs).values({
      actorUserId: params.actorUserId ?? null,
      actorEmail: params.actorEmail ?? null,
      actorRole: params.actorRole ?? null,
      action: params.action,
      entityType: params.entityType,
      entityId: params.entityId !== undefined && params.entityId !== null ? String(params.entityId) : null,
      summary: params.summary,
      metadata: params.metadata ?? {},
      isBackdated: Boolean(params.isBackdated),
      backdateReason: params.backdateReason ?? null,
    });
  } catch (err) {
    console.error('Audit log write failed:', err);
  }
}

export async function createNotification(params: {
  recipientUserId: number;
  title: string;
  message: string;
  type: string;
  entityType?: string;
  entityId?: number;
}) {
  try {
    await db.insert(notifications).values({
      recipientUserId: params.recipientUserId,
      title: params.title,
      message: params.message,
      type: params.type,
      entityType: params.entityType ?? null,
      entityId: params.entityId ?? null,
      isRead: false,
    });
  } catch (err) {
    console.error('Notification write failed:', err);
  }
}

export async function notifyRole(
  role: 'admin' | 'manager',
  payload: {
    title: string;
    message: string;
    type: string;
    entityType?: string;
    entityId?: number;
  },
  excludeUserId?: number,
) {
  try {
    const recipients = await db
      .select({ id: users.id })
      .from(users)
      .where(and(eq(users.role, role), eq(users.isActive, true)));
    for (const r of recipients) {
      if (excludeUserId && r.id === excludeUserId) continue;
      await createNotification({ recipientUserId: r.id, ...payload });
    }
  } catch (err) {
    console.error('Role notification failed:', err);
  }
}

export interface FinancialSummary {
  openingCapital: number;
  additionalCapital: number;
  totalCapital: number;
  periodCapital: number;
  openingExpenses: number;
  openingCashBalance: number;
  totalActualExpenses: number;
  periodActualExpenses: number;
  cashBalance: number;
  totalAllocatedBudget: number;
  remainingActiveBudgetCommitments: number;
  unallocatedFunds: number;
  budgetUtilizationPercent: number;
  negativeCashFlag: boolean;
  budgetOverrunFlag: boolean;
  expensesByCategory: Array<{ categoryName: string; amount: number; count: number }>;
  expensesByTask: Array<{
    taskId: number | null;
    taskTitle: string;
    plannedBudget: number;
    actualSpent: number;
    remainingBudget: number;
    overrun: boolean;
    status: string;
  }>;
  periodCapitalEntries: Array<{
    id: number;
    amountTzs: number;
    contributionDate: string;
    description: string;
    source: string;
    referenceNumber: string;
    recordedByName: string;
    createdAt: string;
    isBackdated: boolean;
    backdateReason: string | null;
  }>;
  allCapitalEntriesCount: number;
  dailySummary: Array<{ date: string; expenses: number }>;
  weeklySummary: Array<{ weekStart: string; expenses: number }>;
  monthlySummary: Array<{ month: string; expenses: number }>;
}

/**
 * Authoritative financial calculation directly from saved PostgreSQL rows.
 * Formulas strictly match JBC Miner specification Section 11:
 *  - Total Capital = Sum of all capital contributions (up to endDate if specified)
 *  - Total Actual Expenses = Sum of actual expense records (expenses + adjustments + reversals)
 *  - Cash Balance = Total Capital - Total Actual Expenses
 *  - Remaining Task Budget = max(0, Allocated Task Budget - Actual Spending on that Task)
 *  - Remaining Active Budget Commitments = Sum of remaining budgets on active (non-completed) tasks
 *  - Unallocated Funds = Total Capital - Total Actual Expenses - Remaining Active Budget Commitments
 *  - Budget Utilization = (Total Actual Expenses / Total Allocated Budget) * 100
 */
export async function getFinancialSummary(options?: {
  startDate?: string;
  endDate?: string;
}): Promise<FinancialSummary> {
  const allCap = await db
    .select({
      id: capitalContributions.id,
      amountTzs: capitalContributions.amountTzs,
      contributionDate: capitalContributions.contributionDate,
      description: capitalContributions.description,
      source: capitalContributions.source,
      referenceNumber: capitalContributions.referenceNumber,
      isBackdated: capitalContributions.isBackdated,
      backdateReason: capitalContributions.backdateReason,
      createdAt: capitalContributions.createdAt,
      recordedByName: userProfiles.fullName,
    })
    .from(capitalContributions)
    .leftJoin(userProfiles, eq(capitalContributions.recordedBy, userProfiles.userId))
    .orderBy(desc(capitalContributions.contributionDate), desc(capitalContributions.createdAt));

  // Strictly exclude 'budget_allocation' rows from actual expenses to prevent double-counting
  const allExpenses = await db
    .select()
    .from(expenseRecords)
    .where(ne(expenseRecords.entryType, 'budget_allocation'))
    .orderBy(desc(expenseRecords.createdAt));

  const allTasks = await db.select().from(tasks).orderBy(desc(tasks.createdAt));

  const bounds =
    options?.startDate && options?.endDate
      ? getUtcBoundsForTZDateRange(options.startDate, options.endDate)
      : null;

  const endDateStr = options?.endDate;

  // Lifetime cumulative capital up to report endDate (if provided)
  const cumulativeCapRows = endDateStr
    ? allCap.filter((c) => c.contributionDate <= endDateStr)
    : allCap;

  const periodCapRows =
    options?.startDate && options?.endDate
      ? allCap.filter(
          (c) => c.contributionDate >= options.startDate! && c.contributionDate <= options.endDate!,
        )
      : allCap;

  // Determine effective date of an expense (eventDate if backdated, else createdAt)
  const getExpenseEffectiveDate = (e: (typeof allExpenses)[number]): Date => {
    if (e.eventDate && /^\d{4}-\d{2}-\d{2}$/.test(e.eventDate)) {
      return new Date(`${e.eventDate}T12:00:00+03:00`);
    }
    return e.createdAt;
  };

  const cumulativeExpenses = bounds
    ? allExpenses.filter((e) => getExpenseEffectiveDate(e) <= bounds.endUtc)
    : allExpenses;

  const periodExpenses = bounds
    ? allExpenses.filter((e) => {
        const dt = getExpenseEffectiveDate(e);
        return dt >= bounds.startUtc && dt <= bounds.endUtc;
      })
    : allExpenses;

  const openingCapRows = options?.startDate
    ? allCap.filter((c) => c.contributionDate < options.startDate!)
    : [];

  const openingExpensesRows = bounds
    ? allExpenses.filter((e) => getExpenseEffectiveDate(e) < bounds.startUtc)
    : [];

  const openingCapital = openingCapRows.reduce((sum, r) => sum + Number(r.amountTzs || 0), 0);
  const openingExpenses = openingExpensesRows.reduce((sum, r) => sum + Number(r.amountTzs || 0), 0);
  const openingCashBalance = openingCapital - openingExpenses;

  const totalCapital = cumulativeCapRows.reduce((sum, r) => sum + Number(r.amountTzs || 0), 0);
  const periodCapital = periodCapRows.reduce((sum, r) => sum + Number(r.amountTzs || 0), 0);
  const totalActualExpenses = cumulativeExpenses.reduce(
    (sum, r) => sum + Number(r.amountTzs || 0),
    0,
  );
  const periodActualExpenses = periodExpenses.reduce(
    (sum, r) => sum + Number(r.amountTzs || 0),
    0,
  );

  // Actual spending per task (lifetime cumulative to avoid double-counting or resetting commitments)
  const spendByTaskId = new Map<number, number>();
  let unlinkedSpend = 0;
  for (const exp of cumulativeExpenses) {
    const amt = Number(exp.amountTzs || 0);
    if (exp.taskId) {
      spendByTaskId.set(exp.taskId, (spendByTaskId.get(exp.taskId) ?? 0) + amt);
    } else {
      unlinkedSpend += amt;
    }
  }

  let totalAllocatedBudget = 0;
  let remainingActiveBudgetCommitments = 0;
  let anyTaskOverrun = false;

  const now = new Date();
  const expensesByTask: FinancialSummary['expensesByTask'] = allTasks.map((t) => {
    const plannedBudget = Number(t.plannedBudgetTzs || 0);
    const actualSpent = spendByTaskId.get(t.id) ?? 0;
    const rawRemaining = plannedBudget - actualSpent;
    const status = resolveTaskStatus(Number(t.progressPercent || 0), t.deadline, now);
    totalAllocatedBudget += plannedBudget;
    if (status !== 'completed' && rawRemaining > 0) {
      remainingActiveBudgetCommitments += rawRemaining;
    }
    const overrun = plannedBudget > 0 && actualSpent > plannedBudget;
    if (overrun) anyTaskOverrun = true;
    return {
      taskId: t.id,
      taskTitle: t.title,
      plannedBudget,
      actualSpent,
      remainingBudget: rawRemaining,
      overrun,
      status,
    };
  });

  if (unlinkedSpend !== 0) {
    expensesByTask.push({
      taskId: null,
      taskTitle: 'General / Unassigned Expenses',
      plannedBudget: 0,
      actualSpent: unlinkedSpend,
      remainingBudget: 0,
      overrun: false,
      status: 'general',
    });
  }

  const cashBalance = totalCapital - totalActualExpenses;
  const unallocatedFunds = totalCapital - totalActualExpenses - remainingActiveBudgetCommitments;
  const budgetUtilizationPercent =
    totalAllocatedBudget > 0 ? Number(((totalActualExpenses / totalAllocatedBudget) * 100).toFixed(2)) : 0;

  // Expenses by category (scoped to selected period for charts & weekly reports)
  const catMap = new Map<string, { amount: number; count: number }>();
  for (const exp of periodExpenses) {
    const prev = catMap.get(exp.categoryName) ?? { amount: 0, count: 0 };
    catMap.set(exp.categoryName, {
      amount: prev.amount + Number(exp.amountTzs || 0),
      count: prev.count + 1,
    });
  }
  const expensesByCategory = Array.from(catMap.entries())
    .map(([categoryName, info]) => ({
      categoryName,
      amount: Number(info.amount.toFixed(2)),
      count: info.count,
    }))
    .sort((a, b) => b.amount - a.amount);

  // Daily, weekly, monthly expense rollups (using Tanzania UTC+3 date keys)
  const dayFmt = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Africa/Dar_es_Salaam',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  });
  const dailyMap = new Map<string, number>();
  const weeklyMap = new Map<string, number>();
  const monthlyMap = new Map<string, number>();

  for (const exp of periodExpenses) {
    const dt = getExpenseEffectiveDate(exp);
    const dayKey = exp.eventDate && /^\d{4}-\d{2}-\d{2}$/.test(exp.eventDate) ? exp.eventDate : dayFmt.format(dt);
    const amt = Number(exp.amountTzs || 0);
    dailyMap.set(dayKey, (dailyMap.get(dayKey) ?? 0) + amt);

    const monthKey = dayKey.slice(0, 7);
    monthlyMap.set(monthKey, (monthlyMap.get(monthKey) ?? 0) + amt);

    const dObj = new Date(`${dayKey}T00:00:00Z`);
    const dayOfWeek = dObj.getUTCDay() || 7; // Monday = 1..Sunday = 7
    dObj.setUTCDate(dObj.getUTCDate() - (dayOfWeek - 1));
    const weekStart = dObj.toISOString().slice(0, 10);
    weeklyMap.set(weekStart, (weeklyMap.get(weekStart) ?? 0) + amt);
  }

  return {
    openingCapital: Number(openingCapital.toFixed(2)),
    additionalCapital: Number(periodCapital.toFixed(2)),
    totalCapital: Number(totalCapital.toFixed(2)),
    periodCapital: Number(periodCapital.toFixed(2)),
    openingExpenses: Number(openingExpenses.toFixed(2)),
    openingCashBalance: Number(openingCashBalance.toFixed(2)),
    totalActualExpenses: Number(totalActualExpenses.toFixed(2)),
    periodActualExpenses: Number(periodActualExpenses.toFixed(2)),
    cashBalance: Number(cashBalance.toFixed(2)),
    totalAllocatedBudget: Number(totalAllocatedBudget.toFixed(2)),
    remainingActiveBudgetCommitments: Number(remainingActiveBudgetCommitments.toFixed(2)),
    unallocatedFunds: Number(unallocatedFunds.toFixed(2)),
    budgetUtilizationPercent,
    negativeCashFlag: cashBalance < 0 || unallocatedFunds < 0,
    budgetOverrunFlag: anyTaskOverrun || (totalAllocatedBudget > 0 && totalActualExpenses > totalAllocatedBudget),
    expensesByCategory,
    expensesByTask,
    periodCapitalEntries: periodCapRows.map((c) => ({
      id: c.id,
      amountTzs: Number(c.amountTzs),
      contributionDate: c.contributionDate,
      description: c.description,
      source: c.source ?? '',
      referenceNumber: c.referenceNumber ?? '',
      recordedByName: c.recordedByName ?? 'Admin',
      createdAt: c.createdAt.toISOString(),
      isBackdated: c.isBackdated,
      backdateReason: c.backdateReason,
    })),
    allCapitalEntriesCount: cumulativeCapRows.length,
    dailySummary: Array.from(dailyMap.entries())
      .map(([date, expenses]) => ({ date, expenses: Number(expenses.toFixed(2)) }))
      .sort((a, b) => a.date.localeCompare(b.date)),
    weeklySummary: Array.from(weeklyMap.entries())
      .map(([weekStart, expenses]) => ({ weekStart, expenses: Number(expenses.toFixed(2)) }))
      .sort((a, b) => a.weekStart.localeCompare(b.weekStart)),
    monthlySummary: Array.from(monthlyMap.entries())
      .map(([month, expenses]) => ({ month, expenses: Number(expenses.toFixed(2)) }))
      .sort((a, b) => a.month.localeCompare(b.month)),
  };
}

export async function enrichTasks(taskRows: Array<typeof tasks.$inferSelect>) {
  if (taskRows.length === 0) return [];
  const taskIds = taskRows.map((t) => t.id);

  const assignments = await db
    .select()
    .from(taskAssignments)
    .where(inArray(taskAssignments.taskId, taskIds));

  const spendRows = await db
    .select({
      taskId: expenseRecords.taskId,
      totalSpent: sql<string>`COALESCE(SUM(${expenseRecords.amountTzs}), 0)`,
    })
    .from(expenseRecords)
    .where(
      and(
        inArray(expenseRecords.taskId, taskIds),
        ne(expenseRecords.entryType, 'budget_allocation'),
      ),
    )
    .groupBy(expenseRecords.taskId);

  const creatorIds = Array.from(new Set(taskRows.map((t) => t.createdBy)));
  const creatorProfiles = await db
    .select({ userId: userProfiles.userId, fullName: userProfiles.fullName })
    .from(userProfiles)
    .where(inArray(userProfiles.userId, creatorIds));

  const assignmentMap = new Map<number, string[]>();
  for (const a of assignments) {
    const arr = assignmentMap.get(a.taskId) ?? [];
    arr.push(a.teamOrWorkerName);
    assignmentMap.set(a.taskId, arr);
  }
  const spendMap = new Map<number, number>();
  for (const s of spendRows) {
    if (s.taskId) spendMap.set(s.taskId, Number(s.totalSpent || 0));
  }
  const creatorMap = new Map<number, string>();
  for (const p of creatorProfiles) {
    creatorMap.set(p.userId, p.fullName);
  }

  const now = new Date();
  return taskRows.map((t) => {
    const progressPercent = Number(t.progressPercent || 0);
    const effectiveStatus: TaskStatus = resolveTaskStatus(progressPercent, t.deadline, now);
    const plannedBudgetTzs = Number(t.plannedBudgetTzs || 0);
    const actualSpentTzs = spendMap.get(t.id) ?? 0;
    const targetQuantity = t.targetQuantity !== null ? Number(t.targetQuantity) : null;
    const actualCompletedQuantity = Number(t.actualCompletedQuantity || 0);
    const measurementUnit = t.measurementUnit ?? '';
    const performanceReport = generateTaskPerformanceReport({
      id: t.id,
      title: t.title,
      category: t.category,
      targetQuantity,
      actualCompletedQuantity,
      measurementUnit,
      useMilestoneMode: t.useMilestoneMode,
      progressPercent,
    });
    return {
      id: t.id,
      title: t.title,
      category: t.category,
      isCustomCategory: t.isCustomCategory,
      description: t.description ?? '',
      targetQuantity,
      measurementUnit,
      actualCompletedQuantity,
      useMilestoneMode: t.useMilestoneMode,
      progressPercent,
      plannedBudgetTzs,
      actualSpentTzs,
      remainingBudgetTzs: plannedBudgetTzs - actualSpentTzs,
      deadline: t.deadline.toISOString(),
      status: effectiveStatus,
      operationalNotes: t.operationalNotes ?? '',
      assignedTeam: assignmentMap.get(t.id)?.join(', ') || 'Unassigned',
      assignedAt: t.assignedAt.toISOString(),
      completedAt: t.completedAt ? t.completedAt.toISOString() : null,
      reopenedCount: t.reopenedCount,
      lastUpdatedAt: t.lastUpdatedAt.toISOString(),
      createdBy: t.createdBy,
      createdByName: creatorMap.get(t.createdBy) ?? 'Staff',
      isBackdated: t.isBackdated,
      eventDate: t.eventDate,
      backdateReason: t.backdateReason,
      createdAt: t.createdAt.toISOString(),
      performanceReport,
    };
  });
}

/**
 * Generates an authoritative, reproducible Weekly Report snapshot from saved PostgreSQL records.
 * Clearly separates lifetime cumulative totals from period-specific totals and carry-over tasks.
 */
export async function buildWeeklyReportSnapshot(periodStart: string, periodEnd: string) {
  const { startUtc, endUtc } = getUtcBoundsForTZDateRange(periodStart, periodEnd);
  const financial = await getFinancialSummary({ startDate: periodStart, endDate: periodEnd });

  const allTaskRows = await db.select().from(tasks).orderBy(desc(tasks.createdAt));
  const enrichedAll = await enrichTasks(allTaskRows);

  const periodTasks = enrichedAll.filter((t) => {
    const dt = new Date(t.assignedAt);
    return dt >= startUtc && dt <= endUtc;
  });

  // Carry-over tasks: assigned before periodStart and still not completed before periodStart
  const carryOverTasks = enrichedAll.filter((t) => {
    const assigned = new Date(t.assignedAt);
    if (assigned >= startUtc) return false;
    if (!t.completedAt) return true;
    return new Date(t.completedAt) >= startUtc;
  });

  const combinedTasks = [...periodTasks, ...carryOverTasks.map((t) => ({ ...t, isCarryOver: true }))];

  // Overall Achievement Percentage using budget-weighted progress when budgets exist,
  // otherwise equal-weight average across tasks in scope (explicitly documented in PDF!).
  const totalTaskBudgetWeight = combinedTasks.reduce((sum, t) => sum + Math.max(0, t.plannedBudgetTzs), 0);
  let overallAchievementPercent = 0;
  let achievementMethod = 'Equal-weighted average of task progress percentages across reporting-period and active carry-over tasks.';
  if (combinedTasks.length > 0) {
    if (totalTaskBudgetWeight > 0) {
      const weighted = combinedTasks.reduce(
        (sum, t) => sum + t.progressPercent * Math.max(0, t.plannedBudgetTzs),
        0,
      );
      overallAchievementPercent = Number((weighted / totalTaskBudgetWeight).toFixed(2));
      achievementMethod =
        'Budget-weighted progress calculation: Sum(Task Progress % × Planned Budget) ÷ Sum(Planned Budgets) across reporting-period and carry-over tasks.';
    } else {
      const avg = combinedTasks.reduce((sum, t) => sum + t.progressPercent, 0) / combinedTasks.length;
      overallAchievementPercent = Number(avg.toFixed(2));
    }
  }

  const taskCounts = {
    total: combinedTasks.length,
    periodNew: periodTasks.length,
    carryOver: carryOverTasks.length,
    completed: combinedTasks.filter((t) => t.status === 'completed').length,
    almostCompleted: combinedTasks.filter((t) => t.status === 'almost_completed').length,
    inProgress: combinedTasks.filter((t) => t.status === 'in_progress').length,
    pending: combinedTasks.filter((t) => t.status === 'pending').length,
    overdue: combinedTasks.filter((t) => t.status === 'overdue').length,
  };

  // Detailed expense records within the period
  const periodExpenseRows = await db
    .select({
      id: expenseRecords.id,
      categoryName: expenseRecords.categoryName,
      amountTzs: expenseRecords.amountTzs,
      description: expenseRecords.description,
      payee: expenseRecords.payee,
      taskId: expenseRecords.taskId,
      reviewStatus: expenseRecords.reviewStatus,
      entryType: expenseRecords.entryType,
      isBackdated: expenseRecords.isBackdated,
      eventDate: expenseRecords.eventDate,
      createdAt: expenseRecords.createdAt,
      recordedByName: userProfiles.fullName,
    })
    .from(expenseRecords)
    .leftJoin(userProfiles, eq(expenseRecords.recordedBy, userProfiles.userId))
    .where(ne(expenseRecords.entryType, 'budget_allocation'))
    .orderBy(desc(expenseRecords.createdAt));

  const taskTitleMap = new Map(enrichedAll.map((t) => [t.id, t.title]));

  const filteredPeriodExpenses = periodExpenseRows
    .filter((e) => {
      const dt =
        e.eventDate && /^\d{4}-\d{2}-\d{2}$/.test(e.eventDate)
          ? new Date(`${e.eventDate}T12:00:00+03:00`)
          : e.createdAt;
      return dt >= startUtc && dt <= endUtc;
    })
    .map((e) => ({
      id: e.id,
      categoryName: e.categoryName,
      amountTzs: Number(e.amountTzs),
      description: e.description,
      payee: e.payee,
      taskTitle: e.taskId ? taskTitleMap.get(e.taskId) ?? `Task #${e.taskId}` : 'General',
      reviewStatus: e.reviewStatus,
      entryType: e.entryType,
      isBackdated: e.isBackdated,
      eventDate: e.eventDate,
      recordedByName: e.recordedByName ?? 'Staff',
      createdAt: e.createdAt.toISOString(),
    }));

  // Gold Production within period + previous period comparison
  const allProd = await db
    .select()
    .from(goldProduction)
    .orderBy(desc(goldProduction.productionTimestamp));

  const periodProd = allProd.filter(
    (p) => p.productionTimestamp >= startUtc && p.productionTimestamp <= endUtc,
  );
  const periodDays = Math.max(
    1,
    Math.round((endUtc.getTime() - startUtc.getTime()) / (24 * 60 * 60 * 1000)),
  );
  const prevEnd = new Date(startUtc.getTime() - 1);
  const prevStart = new Date(prevEnd.getTime() - periodDays * 24 * 60 * 60 * 1000);
  const priorProd = allProd.filter(
    (p) => p.productionTimestamp >= prevStart && p.productionTimestamp <= prevEnd,
  );

  const sumProd = (rows: Array<typeof goldProduction.$inferSelect>) => {
    const oreMinedKg = rows.reduce(
      (s, r) => s + toKg(Number(r.oreMinedValue), r.oreMinedUnit as 'kg' | 'tonnes'),
      0,
    );
    const oreProcessedKg = rows.reduce(
      (s, r) => s + toKg(Number(r.oreProcessedValue), r.oreProcessedUnit as 'kg' | 'tonnes'),
      0,
    );
    const estGrades = rows.map((r) => (r.estimatedGradeGt !== null ? Number(r.estimatedGradeGt) : null)).filter((v): v is number => v !== null);
    const labGrades = rows.map((r) => (r.labAssayGradeGt !== null ? Number(r.labAssayGradeGt) : null)).filter((v): v is number => v !== null);
    const recoveredGoldGrams = Number(rows.reduce((s, r) => s + Number(r.recoveredGoldGrams), 0).toFixed(3));
    const grossDoreWeightGrams = Number(rows.reduce((s, r) => s + Number(r.grossDoreWeightGrams), 0).toFixed(3));
    const fineGoldGrams = Number(rows.reduce((s, r) => s + Number(r.fineGoldGrams), 0).toFixed(3));
    const targetGoldGrams = Number(rows.reduce((s, r) => s + Number(r.targetGoldGrams || 0), 0).toFixed(3));
    const actualForTarget = fineGoldGrams > 0 ? fineGoldGrams : recoveredGoldGrams;
    const targetAchievementPercent =
      targetGoldGrams > 0 ? Number(((actualForTarget / targetGoldGrams) * 100).toFixed(2)) : 0;

    return {
      entriesCount: rows.length,
      oreMinedKg: Number(oreMinedKg.toFixed(2)),
      oreProcessedKg: Number(oreProcessedKg.toFixed(2)),
      avgEstimatedGradeGt: estGrades.length ? Number((estGrades.reduce((a, b) => a + b, 0) / estGrades.length).toFixed(3)) : null,
      avgLabAssayGradeGt: labGrades.length ? Number((labGrades.reduce((a, b) => a + b, 0) / labGrades.length).toFixed(3)) : null,
      recoveredGoldGrams,
      grossDoreWeightGrams,
      fineGoldGrams,
      targetGoldGrams,
      targetAchievementPercent,
    };
  };

  return {
    generatedAtUtc: new Date().toISOString(),
    periodStart,
    periodEnd,
    financial,
    expensesDetail: filteredPeriodExpenses,
    tasks: {
      counts: taskCounts,
      overallAchievementPercent,
      achievementMethod,
      periodTasks,
      carryOverTasks,
      allInScope: combinedTasks,
    },
    goldProduction: {
      currentPeriod: sumProd(periodProd),
      previousPeriod: priorProd.length > 0 ? sumProd(priorProd) : null,
      records: periodProd.map((p) => ({
        id: p.id,
        oreMinedValue: Number(p.oreMinedValue),
        oreMinedUnit: p.oreMinedUnit,
        oreProcessedValue: Number(p.oreProcessedValue),
        oreProcessedUnit: p.oreProcessedUnit,
        estimatedGradeGt: p.estimatedGradeGt !== null ? Number(p.estimatedGradeGt) : null,
        labAssayGradeGt: p.labAssayGradeGt !== null ? Number(p.labAssayGradeGt) : null,
        recoveredGoldGrams: Number(p.recoveredGoldGrams),
        grossDoreWeightGrams: Number(p.grossDoreWeightGrams),
        finenessPpt: Number(p.finenessPpt),
        fineGoldGrams: Number(p.fineGoldGrams),
        targetGoldGrams: Number(p.targetGoldGrams || 0),
        targetAchievementPercent: Number(p.targetAchievementPercent || 0),
        operationalNotes: p.operationalNotes ?? '',
        productionTimestamp: p.productionTimestamp.toISOString(),
      })),
    },
    miningActivities: await getMiningProductionSummary({ startUtc, endUtc }),
    taskProductionSync: await getSynchronizedTaskProduction({ startUtc, endUtc }),
  };
}

export interface SynchronizedTaskProductionItem {
  taskId: number;
  taskTitle: string;
  category: string;
  isMiningTask: boolean;
  useMilestoneMode: boolean;
  assignedTarget: number | null;
  actualCompletedQuantity: number;
  measurementUnit: string;
  unitDisplay: string;
  achievementPercent: number | null;
  remainingQuantity: number | null;
  exceededQuantity: number;
  targetStatus: TaskPerformanceReport['targetStatus'];
  targetStatusLabel: string;
  taskStatus: TaskStatus;
  assignedTeam: string;
  assignedAt: string;
  lastUpdatedAt: string;
  completedAt: string | null;
  isCarryOver: boolean;
  linkedActivityCount: number;
  linkedDoreBatchCount: number;
}

export interface SynchronizedCategoryUnitSummary {
  taskType: string;
  measurementUnit: 'VIROBA' | 'VINDOO' | 'GRAMS';
  unitDisplay: string;
  taskCount: number;
  totalAssignedTarget: number;
  totalActualCompleted: number;
  totalRemainingQuantity: number;
  totalExceededQuantity: number;
  achievementPercent: number | null;
}

export interface SynchronizedTaskProductionResult {
  categorySummaries: SynchronizedCategoryUnitSummary[];
  tasks: SynchronizedTaskProductionItem[];
  miningTasksCount: number;
  otherTasksCount: number;
}

const SYNC_CATEGORY_BUCKETS: Array<{
  taskType: 'KUSHUSHA MAWE' | 'KUSAGA MAWE' | 'KUOSHA MCHANGA' | 'KUKAMATISHA';
  measurementUnit: 'VIROBA' | 'VINDOO' | 'GRAMS';
}> = [
  { taskType: 'KUSHUSHA MAWE', measurementUnit: 'VIROBA' },
  { taskType: 'KUSHUSHA MAWE', measurementUnit: 'VINDOO' },
  { taskType: 'KUSAGA MAWE', measurementUnit: 'VIROBA' },
  { taskType: 'KUOSHA MCHANGA', measurementUnit: 'VIROBA' },
  { taskType: 'KUKAMATISHA', measurementUnit: 'GRAMS' },
];

/**
 * Single source of truth connecting assigned tasks (by taskId) to Gold Production & Reports.
 * Strictly separates Assigned Target from Actual Completed Quantity and never combines
 * different measurement units or double-counts manual mining_activity_records.
 */
export async function getSynchronizedTaskProduction(bounds?: {
  startUtc: Date;
  endUtc: Date;
}): Promise<SynchronizedTaskProductionResult> {
  const allTaskRows = await db.select().from(tasks).orderBy(desc(tasks.lastUpdatedAt), desc(tasks.id));

  // Filter to reporting period + active carry-over tasks when bounds are supplied (for weekly/monthly reports)
  const scopedRows = bounds
    ? allTaskRows.filter((t) => {
        if (t.assignedAt >= bounds.startUtc && t.assignedAt <= bounds.endUtc) return true;
        if (t.assignedAt < bounds.startUtc) {
          if (!t.completedAt) return true;
          return t.completedAt >= bounds.startUtc;
        }
        return false;
      })
    : allTaskRows;

  const taskIds = scopedRows.map((t) => t.id);

  const assignmentMap = new Map<number, string[]>();
  const linkedActivityMap = new Map<number, number>();
  const linkedBatchMap = new Map<number, number>();

  if (taskIds.length > 0) {
    const [assignments, actCounts, prodCounts] = await Promise.all([
      db
        .select({
          taskId: taskAssignments.taskId,
          teamOrWorkerName: taskAssignments.teamOrWorkerName,
        })
        .from(taskAssignments)
        .where(inArray(taskAssignments.taskId, taskIds)),
      db
        .select({
          taskId: miningActivityRecords.taskId,
          cnt: sql<number>`COUNT(*)::int`,
        })
        .from(miningActivityRecords)
        .where(inArray(miningActivityRecords.taskId, taskIds))
        .groupBy(miningActivityRecords.taskId),
      db
        .select({
          taskId: goldProduction.taskId,
          cnt: sql<number>`COUNT(*)::int`,
        })
        .from(goldProduction)
        .where(inArray(goldProduction.taskId, taskIds))
        .groupBy(goldProduction.taskId),
    ]);

    for (const a of assignments) {
      const list = assignmentMap.get(a.taskId) ?? [];
      list.push(a.teamOrWorkerName);
      assignmentMap.set(a.taskId, list);
    }
    for (const row of actCounts) {
      if (row.taskId !== null) linkedActivityMap.set(row.taskId, Number(row.cnt || 0));
    }
    for (const row of prodCounts) {
      if (row.taskId !== null) linkedBatchMap.set(row.taskId, Number(row.cnt || 0));
    }
  }

  const now = new Date();
  const syncedTasks: SynchronizedTaskProductionItem[] = scopedRows.map((t) => {
    const spec = getMiningTaskSpec(t.category);
    const canonicalCategory = spec ? spec.taskType : t.category;
    const rawUnit = (t.measurementUnit ?? '').trim();
    const resolvedUnit = spec
      ? rawUnit.toUpperCase() || spec.defaultUnit
      : rawUnit;
    const targetQuantity = t.targetQuantity !== null ? Number(t.targetQuantity) : null;
    const actualCompletedQuantity = Number(t.actualCompletedQuantity || 0);
    const progressPercent = Number(t.progressPercent || 0);
    const effectiveStatus: TaskStatus = resolveTaskStatus(progressPercent, t.deadline, now);

    const perf = generateTaskPerformanceReport({
      id: t.id,
      title: t.title,
      category: canonicalCategory,
      targetQuantity,
      actualCompletedQuantity,
      measurementUnit: resolvedUnit,
      useMilestoneMode: t.useMilestoneMode,
      progressPercent,
    });

    const isCarryOver = Boolean(bounds && t.assignedAt < bounds.startUtc);

    return {
      taskId: t.id,
      taskTitle: t.title,
      category: canonicalCategory,
      isMiningTask: Boolean(spec),
      useMilestoneMode: t.useMilestoneMode,
      assignedTarget: perf.targetQuantity,
      actualCompletedQuantity: perf.actualAchievedQuantity,
      measurementUnit: resolvedUnit,
      unitDisplay: resolvedUnit ? formatMiningUnitLabel(resolvedUnit) : '—',
      achievementPercent: perf.achievementPercent,
      remainingQuantity: perf.remainingQuantity,
      exceededQuantity: perf.exceededQuantity,
      targetStatus: perf.targetStatus,
      targetStatusLabel: perf.targetStatusLabel,
      taskStatus: effectiveStatus,
      assignedTeam: assignmentMap.get(t.id)?.join(', ') || 'Unassigned',
      assignedAt: t.assignedAt.toISOString(),
      lastUpdatedAt: t.lastUpdatedAt.toISOString(),
      completedAt: t.completedAt ? t.completedAt.toISOString() : null,
      isCarryOver,
      linkedActivityCount: linkedActivityMap.get(t.id) ?? 0,
      linkedDoreBatchCount: linkedBatchMap.get(t.id) ?? 0,
    };
  });

  // Strictly separate totals per (mining category, measurement unit) — never combine units!
  const categorySummaries: SynchronizedCategoryUnitSummary[] = SYNC_CATEGORY_BUCKETS.map(
    ({ taskType, measurementUnit }) => {
      const matching = syncedTasks.filter(
        (t) =>
          t.isMiningTask &&
          !t.useMilestoneMode &&
          t.category === taskType &&
          t.measurementUnit.toUpperCase() === measurementUnit,
      );
      const totalAssignedTarget = Number(
        matching.reduce((s, t) => s + (t.assignedTarget ?? 0), 0).toFixed(3),
      );
      const totalActualCompleted = Number(
        matching.reduce((s, t) => s + t.actualCompletedQuantity, 0).toFixed(3),
      );
      const totalRemainingQuantity = Number(
        Math.max(0, totalAssignedTarget - totalActualCompleted).toFixed(3),
      );
      const totalExceededQuantity = Number(
        Math.max(0, totalActualCompleted - totalAssignedTarget).toFixed(3),
      );
      const achievementPercent =
        totalAssignedTarget > 0
          ? Number(((totalActualCompleted / totalAssignedTarget) * 100).toFixed(2))
          : null;
      return {
        taskType,
        measurementUnit,
        unitDisplay: formatMiningUnitLabel(measurementUnit),
        taskCount: matching.length,
        totalAssignedTarget,
        totalActualCompleted,
        totalRemainingQuantity,
        totalExceededQuantity,
        achievementPercent,
      };
    },
  );

  return {
    categorySummaries,
    tasks: syncedTasks,
    miningTasksCount: syncedTasks.filter((t) => t.isMiningTask).length,
    otherTasksCount: syncedTasks.filter((t) => !t.isMiningTask).length,
  };
}

export interface MiningProductionSummaryResult {
  totals: {
    unloadedViroba: number;
    unloadedVindoo: number;
    crushedViroba: number;
    washedViroba: number;
    goldRecoveredGrams: number;
  };
  counts: {
    unloadedViroba: number;
    unloadedVindoo: number;
    crushedViroba: number;
    washedViroba: number;
    goldRecoveredGrams: number;
    totalRecords: number;
  };
  records: Array<{
    id: number;
    taskType: string;
    quantity: number;
    measurementUnit: string;
    description: string;
    taskId: number | null;
    taskTitle: string | null;
    recordedBy: number;
    recordedByName: string;
    recordedAt: string;
  }>;
}

export async function getMiningProductionSummary(bounds?: {
  startUtc: Date;
  endUtc: Date;
}): Promise<MiningProductionSummaryResult> {
  const rows = await db
    .select({
      id: miningActivityRecords.id,
      taskType: miningActivityRecords.taskType,
      quantity: miningActivityRecords.quantity,
      measurementUnit: miningActivityRecords.measurementUnit,
      description: miningActivityRecords.description,
      taskId: miningActivityRecords.taskId,
      taskTitle: tasks.title,
      recordedBy: miningActivityRecords.recordedBy,
      recordedByName: userProfiles.fullName,
      recordedAt: miningActivityRecords.recordedAt,
    })
    .from(miningActivityRecords)
    .leftJoin(tasks, eq(miningActivityRecords.taskId, tasks.id))
    .leftJoin(userProfiles, eq(miningActivityRecords.recordedBy, userProfiles.userId))
    .orderBy(desc(miningActivityRecords.recordedAt), desc(miningActivityRecords.id));

  const filtered = bounds
    ? rows.filter((r) => r.recordedAt >= bounds.startUtc && r.recordedAt <= bounds.endUtc)
    : rows;

  const totals = {
    unloadedViroba: 0,
    unloadedVindoo: 0,
    crushedViroba: 0,
    washedViroba: 0,
    goldRecoveredGrams: 0,
  };
  const counts = {
    unloadedViroba: 0,
    unloadedVindoo: 0,
    crushedViroba: 0,
    washedViroba: 0,
    goldRecoveredGrams: 0,
    totalRecords: filtered.length,
  };

  for (const r of filtered) {
    const qty = Number(r.quantity || 0);
    const tType = r.taskType.trim().toUpperCase();
    const unit = r.measurementUnit.trim().toUpperCase();
    if (tType === 'KUSHUSHA MAWE' && unit === 'VIROBA') {
      totals.unloadedViroba += qty;
      counts.unloadedViroba += 1;
    } else if (tType === 'KUSHUSHA MAWE' && unit === 'VINDOO') {
      totals.unloadedVindoo += qty;
      counts.unloadedVindoo += 1;
    } else if (tType === 'KUSAGA MAWE' && unit === 'VIROBA') {
      totals.crushedViroba += qty;
      counts.crushedViroba += 1;
    } else if (tType === 'KUOSHA MCHANGA' && unit === 'VIROBA') {
      totals.washedViroba += qty;
      counts.washedViroba += 1;
    } else if (tType === 'KUKAMATISHA' && unit === 'GRAMS') {
      totals.goldRecoveredGrams += qty;
      counts.goldRecoveredGrams += 1;
    }
  }

  return {
    totals: {
      unloadedViroba: Number(totals.unloadedViroba.toFixed(3)),
      unloadedVindoo: Number(totals.unloadedVindoo.toFixed(3)),
      crushedViroba: Number(totals.crushedViroba.toFixed(3)),
      washedViroba: Number(totals.washedViroba.toFixed(3)),
      goldRecoveredGrams: Number(totals.goldRecoveredGrams.toFixed(3)),
    },
    counts,
    records: filtered.map((r) => ({
      id: r.id,
      taskType: r.taskType,
      quantity: Number(r.quantity),
      measurementUnit: r.measurementUnit,
      description: r.description ?? '',
      taskId: r.taskId,
      taskTitle: r.taskTitle ?? null,
      recordedBy: r.recordedBy,
      recordedByName: r.recordedByName ?? 'Manager',
      recordedAt: r.recordedAt.toISOString(),
    })),
  };
}

export interface OperationalLockState {
  isLocked: boolean;
  activeRequestCount: number;
  activeRequests: Array<{
    id: number;
    reportType: string;
    periodStart: string;
    periodEnd: string;
    instructions: string;
    status: string;
    reportId: number | null;
    parentRequestId: number | null;
    requestedBy: number;
    requestedByName: string;
    requestedAt: string;
  }>;
}

export async function getOperationalLockState(): Promise<OperationalLockState> {
  const rows = await db
    .select({
      id: reportRequests.id,
      reportType: reportRequests.reportType,
      periodStart: reportRequests.periodStart,
      periodEnd: reportRequests.periodEnd,
      instructions: reportRequests.instructions,
      status: reportRequests.status,
      reportId: reportRequests.reportId,
      parentRequestId: reportRequests.parentRequestId,
      requestedBy: reportRequests.requestedBy,
      requestedByName: userProfiles.fullName,
      requestedAt: reportRequests.requestedAt,
    })
    .from(reportRequests)
    .leftJoin(userProfiles, eq(reportRequests.requestedBy, userProfiles.userId))
    .where(inArray(reportRequests.status, ['pending_submission', 'revision_requested']))
    .orderBy(desc(reportRequests.requestedAt), desc(reportRequests.id));

  return {
    isLocked: rows.length > 0,
    activeRequestCount: rows.length,
    activeRequests: rows.map((r) => ({
      id: r.id,
      reportType: r.reportType,
      periodStart: r.periodStart,
      periodEnd: r.periodEnd,
      instructions: r.instructions ?? '',
      status: r.status,
      reportId: r.reportId,
      parentRequestId: r.parentRequestId,
      requestedBy: r.requestedBy,
      requestedByName: r.requestedByName ?? 'Admin',
      requestedAt: r.requestedAt.toISOString(),
    })),
  };
}

export async function getRecentLockEvents(limit = 30) {
  const rows = await db
    .select({
      id: operationalLockEvents.id,
      eventType: operationalLockEvents.eventType,
      reason: operationalLockEvents.reason,
      reportRequestId: operationalLockEvents.reportRequestId,
      reportId: operationalLockEvents.reportId,
      triggeredByUserId: operationalLockEvents.triggeredByUserId,
      triggeredByName: userProfiles.fullName,
      activePendingCount: operationalLockEvents.activePendingCount,
      createdAt: operationalLockEvents.createdAt,
    })
    .from(operationalLockEvents)
    .leftJoin(userProfiles, eq(operationalLockEvents.triggeredByUserId, userProfiles.userId))
    .orderBy(desc(operationalLockEvents.createdAt), desc(operationalLockEvents.id))
    .limit(limit);

  return rows.map((e) => ({
    id: e.id,
    eventType: e.eventType,
    reason: e.reason,
    reportRequestId: e.reportRequestId,
    reportId: e.reportId,
    triggeredByUserId: e.triggeredByUserId,
    triggeredByName: e.triggeredByName ?? 'System',
    activePendingCount: e.activePendingCount,
    createdAt: e.createdAt.toISOString(),
  }));
}

