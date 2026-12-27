// Shared domain constants, formatting, status rules, and deterministic calculations
// Used identically by Express backend and React frontend.

export const PROJECT_INFO = {
  name: 'JBC Miner',
  activity: 'Gold Mining and Extraction',
  location: 'Tunguli, Handeni District, Tanga Region, Tanzania',
  currency: 'TZS',
  timezone: 'Africa/Dar_es_Salaam',
  dateFormat: 'DD/MM/YYYY',
} as const;

export const MINING_TASK_TYPES = [
  'KUSHUSHA MAWE',
  'KUSAGA MAWE',
  'KUOSHA MCHANGA',
  'KUKAMATISHA',
] as const;

export type MiningTaskType = (typeof MINING_TASK_TYPES)[number];
export type MiningMeasurementUnit = 'VIROBA' | 'VINDOO' | 'GRAMS';

export interface MiningTaskSpec {
  taskType: MiningTaskType;
  label: string;
  englishName: string;
  allowedUnits: readonly MiningMeasurementUnit[];
  defaultUnit: MiningMeasurementUnit;
  requiresUnitChoice: boolean;
  quantityLabel: string;
}

export const MINING_TASK_CONFIG: Record<MiningTaskType, MiningTaskSpec> = {
  'KUSHUSHA MAWE': {
    taskType: 'KUSHUSHA MAWE',
    label: 'KUSHUSHA MAWE (Stone Unloading)',
    englishName: 'Stone Unloading',
    allowedUnits: ['VIROBA', 'VINDOO'],
    defaultUnit: 'VIROBA',
    requiresUnitChoice: true,
    quantityLabel: 'Quantity Unloaded',
  },
  'KUSAGA MAWE': {
    taskType: 'KUSAGA MAWE',
    label: 'KUSAGA MAWE (Stone Crushing)',
    englishName: 'Stone Crushing',
    allowedUnits: ['VIROBA'],
    defaultUnit: 'VIROBA',
    requiresUnitChoice: false,
    quantityLabel: 'Quantity Crushed',
  },
  'KUOSHA MCHANGA': {
    taskType: 'KUOSHA MCHANGA',
    label: 'KUOSHA MCHANGA (Gold-Bearing Sand Washing)',
    englishName: 'Gold-Bearing Sand Washing',
    allowedUnits: ['VIROBA'],
    defaultUnit: 'VIROBA',
    requiresUnitChoice: false,
    quantityLabel: 'Quantity Washed',
  },
  KUKAMATISHA: {
    taskType: 'KUKAMATISHA',
    label: 'KUKAMATISHA (Gold Recovery)',
    englishName: 'Gold Recovery',
    allowedUnits: ['GRAMS'],
    defaultUnit: 'GRAMS',
    requiresUnitChoice: false,
    quantityLabel: 'Gold Recovered (g)',
  },
};

export function getMiningTaskSpec(categoryOrTaskType: string | null | undefined): MiningTaskSpec | null {
  if (!categoryOrTaskType) return null;
  const normalized = categoryOrTaskType.trim().toUpperCase();
  if (normalized in MINING_TASK_CONFIG) {
    return MINING_TASK_CONFIG[normalized as MiningTaskType];
  }
  if (normalized === 'STONE UNLOADING') return MINING_TASK_CONFIG['KUSHUSHA MAWE'];
  if (normalized === 'STONE CRUSHING') return MINING_TASK_CONFIG['KUSAGA MAWE'];
  if (normalized === 'GOLD-BEARING SAND WASHING' || normalized === 'SAND WASHING') {
    return MINING_TASK_CONFIG['KUOSHA MCHANGA'];
  }
  if (normalized === 'GOLD RECOVERY') return MINING_TASK_CONFIG.KUKAMATISHA;
  return null;
}

export function formatMiningUnitLabel(unit: string | null | undefined): string {
  const u = (unit ?? '').trim().toUpperCase();
  if (u === 'GRAMS' || u === 'G') return 'GRAMS (g)';
  if (u === 'VIROBA') return 'VIROBA';
  if (u === 'VINDOO') return 'VINDOO';
  return unit ?? '';
}

export const DEFAULT_TASK_CATEGORIES = [
  'KUSHUSHA MAWE',
  'KUSAGA MAWE',
  'KUOSHA MCHANGA',
  'KUKAMATISHA',
] as const;

export const DEFAULT_EXPENSE_CATEGORIES = [
  'Stone Unloading Costs',
  'Loader Operating Fuel',
  'Casual Labour Costs',
  'Equipment Operator Wages',
  'Gold Recovery Costs',
  "Miners' Wages",
  'Transport Fares',
] as const;

export const SYSTEM_TASK_COST_CATEGORY = 'Task Cost';
export const SYSTEM_BUDGET_ALLOCATION_CATEGORY = 'Task Budget Allocation';

export type TaskTargetStatus =
  | 'no_target'
  | 'not_started'
  | 'in_progress'
  | 'achieved'
  | 'exceeded';

export interface TaskPerformanceReport {
  taskId: number;
  taskTitle: string;
  category: string;
  targetQuantity: number | null;
  actualAchievedQuantity: number;
  remainingQuantity: number | null;
  exceededQuantity: number;
  measurementUnit: string;
  unitDisplay: string;
  achievementPercent: number | null;
  targetStatus: TaskTargetStatus;
  targetStatusLabel: string;
  writtenReport: string;
}

function formatReadableUnit(rawUnit: string, quantity: number, forProse = false): string {
  const upper = (rawUnit || '').trim().toUpperCase();
  if (upper === 'GRAMS' || upper === 'G') {
    if (forProse) return Math.abs(quantity) === 1 ? 'gram' : 'grams';
    return 'GRAMS (g)';
  }
  if (upper === 'VIROBA') return forProse ? 'Viroba' : 'VIROBA';
  if (upper === 'VINDOO') return forProse ? 'Vindoo' : 'VINDOO';
  return rawUnit.trim() || 'units';
}

function formatPctLabel(pct: number): string {
  const rounded = Math.round(pct * 100) / 100;
  return `${Number.isInteger(rounded) ? rounded.toFixed(0) : rounded.toFixed(1)}%`;
}

function formatQtyLabel(qty: number, isGrams: boolean): string {
  const rounded = Math.round(qty * 1000) / 1000;
  if (Number.isInteger(rounded)) return new Intl.NumberFormat('en-TZ').format(rounded);
  return new Intl.NumberFormat('en-TZ', {
    minimumFractionDigits: 0,
    maximumFractionDigits: isGrams ? 3 : 2,
  }).format(rounded);
}

/**
 * Generates an individual written Target Achievement Report for a task.
 * Strictly separates measurement units and never outputs misleading percentages
 * when target quantity is zero or missing.
 */
export function generateTaskPerformanceReport(input: {
  id: number;
  title: string;
  category: string;
  targetQuantity: number | null | undefined;
  actualCompletedQuantity: number | null | undefined;
  measurementUnit: string | null | undefined;
  useMilestoneMode?: boolean;
  progressPercent?: number | null;
}): TaskPerformanceReport {
  const spec = getMiningTaskSpec(input.category);
  const resolvedUnitRaw = (input.measurementUnit ?? '').trim() || (spec?.defaultUnit ?? '');
  const isGrams = resolvedUnitRaw.toUpperCase() === 'GRAMS' || resolvedUnitRaw.toUpperCase() === 'G';
  const unitDisplay = formatReadableUnit(resolvedUnitRaw, 2, false);
  const actual = Math.max(0, Number(input.actualCompletedQuantity ?? 0) || 0);
  const targetNum =
    input.targetQuantity !== null && input.targetQuantity !== undefined
      ? Number(input.targetQuantity)
      : NaN;
  const hasValidTarget = !input.useMilestoneMode && Number.isFinite(targetNum) && targetNum > 0;

  if (!hasValidTarget) {
    return {
      taskId: input.id,
      taskTitle: input.title,
      category: input.category,
      targetQuantity: null,
      actualAchievedQuantity: Number(actual.toFixed(3)),
      remainingQuantity: null,
      exceededQuantity: 0,
      measurementUnit: resolvedUnitRaw,
      unitDisplay: resolvedUnitRaw ? unitDisplay : '—',
      achievementPercent: null,
      targetStatus: 'no_target',
      targetStatusLabel: 'No Target Set',
      writtenReport: input.useMilestoneMode
        ? `Task "${input.title}" is tracked by milestone completion (${formatPctLabel(clampNumber(Number(input.progressPercent ?? 0), 0, 100))}) rather than a measurable quantity target.`
        : `No measurable quantity target has been set for "${input.title}", so target achievement percentage is not calculated.`,
    };
  }

  const rawPct = (actual / targetNum) * 100;
  const achievementPercent = Number(rawPct.toFixed(2));
  const remainingRaw = targetNum - actual;
  const remainingQuantity = Number(Math.max(0, remainingRaw).toFixed(3));
  const exceededQuantity = Number(Math.max(0, actual - targetNum).toFixed(3));

  let targetStatus: TaskTargetStatus;
  let targetStatusLabel: string;
  if (actual <= 0) {
    targetStatus = 'not_started';
    targetStatusLabel = 'In Progress';
  } else if (actual > targetNum) {
    targetStatus = 'exceeded';
    targetStatusLabel = 'Target Exceeded';
  } else if (actual >= targetNum) {
    targetStatus = 'achieved';
    targetStatusLabel = 'Target Achieved';
  } else {
    targetStatus = 'in_progress';
    targetStatusLabel = 'In Progress';
  }

  const actStr = formatQtyLabel(actual, isGrams);
  const tgtStr = formatQtyLabel(targetNum, isGrams);
  const remStr = formatQtyLabel(remainingQuantity, isGrams);
  const excStr = formatQtyLabel(exceededQuantity, isGrams);
  const pctStr = formatPctLabel(achievementPercent);
  const unitProseAct = formatReadableUnit(resolvedUnitRaw, actual, true);
  const unitProseTgt = formatReadableUnit(resolvedUnitRaw, targetNum, true);
  const unitProseRem = formatReadableUnit(resolvedUnitRaw, remainingQuantity, true);
  const unitProseExc = formatReadableUnit(resolvedUnitRaw, exceededQuantity, true);

  let writtenReport = '';
  if (spec?.taskType === 'KUKAMATISHA') {
    if (targetStatus === 'not_started') {
      writtenReport = `No gold has been recovered yet toward the targeted ${tgtStr} ${unitProseTgt}. An additional ${tgtStr} ${unitProseTgt} are required to reach the target.`;
    } else if (targetStatus === 'achieved') {
      writtenReport = `We have recovered ${actStr} ${unitProseAct} of gold, achieving 100% of the targeted ${tgtStr} ${unitProseTgt}. The gold recovery target has been achieved.`;
    } else if (targetStatus === 'exceeded') {
      writtenReport = `We have recovered ${actStr} ${unitProseAct} of gold out of the targeted ${tgtStr} ${unitProseTgt}, representing ${pctStr} achievement and exceeding the target by ${excStr} ${unitProseExc}.`;
    } else {
      writtenReport = `We have recovered ${actStr} ${unitProseAct} of gold out of the targeted ${tgtStr} ${unitProseTgt}, representing ${pctStr} achievement. An additional ${remStr} ${unitProseRem} are required to reach the target.`;
    }
  } else if (
    spec?.taskType === 'KUSHUSHA MAWE' ||
    spec?.taskType === 'KUSAGA MAWE' ||
    spec?.taskType === 'KUOSHA MCHANGA'
  ) {
    const activityPhrases: Record<string, { noun: string; verb: string }> = {
      'KUSHUSHA MAWE': { noun: 'unloading stones', verb: 'unloaded' },
      'KUSAGA MAWE': { noun: 'crushing stones', verb: 'crushed' },
      'KUOSHA MCHANGA': { noun: 'washing gold-bearing sand', verb: 'washed' },
    };
    const p = activityPhrases[spec.taskType];
    if (targetStatus === 'not_started') {
      writtenReport = `We have achieved 0% of the target for ${p.noun}. A total of 0 out of ${tgtStr} ${unitProseTgt} have been ${p.verb}, leaving ${tgtStr} ${unitProseTgt} to complete the target.`;
    } else if (targetStatus === 'achieved') {
      writtenReport = `We have achieved 100% of the target for ${p.noun}. A total of ${actStr} out of ${tgtStr} ${unitProseTgt} have been ${p.verb}, completing the target.`;
    } else if (targetStatus === 'exceeded') {
      writtenReport = `We have exceeded the target for ${p.noun} at ${pctStr}. A total of ${actStr} out of ${tgtStr} ${unitProseTgt} have been ${p.verb} (${excStr} ${unitProseExc} above target).`;
    } else {
      writtenReport = `We have achieved ${pctStr} of the target for ${p.noun}. A total of ${actStr} out of ${tgtStr} ${unitProseTgt} have been ${p.verb}, leaving ${remStr} ${unitProseRem} to complete the target.`;
    }
  } else {
    if (targetStatus === 'not_started') {
      writtenReport = `We have achieved 0% of the target for "${input.title}". A total of 0 out of ${tgtStr} ${unitProseTgt} have been completed, leaving ${tgtStr} ${unitProseTgt} to reach the target.`;
    } else if (targetStatus === 'achieved') {
      writtenReport = `We have achieved 100% of the target for "${input.title}". A total of ${actStr} out of ${tgtStr} ${unitProseTgt} have been completed.`;
    } else if (targetStatus === 'exceeded') {
      writtenReport = `We have exceeded the target for "${input.title}" at ${pctStr}. A total of ${actStr} out of ${tgtStr} ${unitProseTgt} have been completed (${excStr} ${unitProseExc} above target).`;
    } else {
      writtenReport = `We have achieved ${pctStr} of the target for "${input.title}". A total of ${actStr} out of ${tgtStr} ${unitProseTgt} have been completed, leaving ${remStr} ${unitProseRem} to complete the target.`;
    }
  }

  return {
    taskId: input.id,
    taskTitle: input.title,
    category: input.category,
    targetQuantity: Number(targetNum.toFixed(3)),
    actualAchievedQuantity: Number(actual.toFixed(3)),
    remainingQuantity,
    exceededQuantity,
    measurementUnit: resolvedUnitRaw,
    unitDisplay,
    achievementPercent,
    targetStatus,
    targetStatusLabel,
    writtenReport,
  };
}

export type UserRole = 'admin' | 'manager';
export type TimeFormat = '24h' | '12h';
export type TaskStatus = 'pending' | 'in_progress' | 'almost_completed' | 'completed' | 'overdue';
export type ReportStatus =
  | 'draft'
  | 'submitted'
  | 'under_review'
  | 'correction_required'
  | 'resubmitted'
  | 'approved';

export const TASK_STATUS_META: Record<
  TaskStatus,
  { emoji: string; label: string; textClass: string; barClass: string; bgTint: string }
> = {
  completed: {
    emoji: '🎉',
    label: 'Completed',
    textClass: 'text-[#0E5A3D]',
    barClass: 'bg-[#16794F]',
    bgTint: 'bg-[#E9F5EF]',
  },
  almost_completed: {
    emoji: '😊',
    label: 'Almost Completed',
    textClass: 'text-[#1B634E]',
    barClass: 'bg-[#2C8C6C]',
    bgTint: 'bg-[#ECF5F1]',
  },
  in_progress: {
    emoji: '🚧',
    label: 'In Progress',
    textClass: 'text-[#8B6510]',
    barClass: 'bg-[#C89B2E]',
    bgTint: 'bg-[#FBF4E0]',
  },
  pending: {
    emoji: '⏳',
    label: 'Pending',
    textClass: 'text-[#4B5A53]',
    barClass: 'bg-[#8FA098]',
    bgTint: 'bg-[#EEF1EF]',
  },
  overdue: {
    emoji: '⚠️',
    label: 'Overdue',
    textClass: 'text-[#B42318]',
    barClass: 'bg-[#D92D20]',
    bgTint: 'bg-[#FEECEB]',
  },
};

export const REPORT_STATUS_LABEL: Record<ReportStatus, string> = {
  draft: 'Draft',
  submitted: 'Submitted – Pending Review',
  under_review: 'Under Review',
  correction_required: 'Correction Required',
  resubmitted: 'Submitted – Pending Review',
  approved: 'Approved',
};

export type ReportRequestStatus =
  | 'pending_submission'
  | 'submitted_pending_review'
  | 'revision_requested'
  | 'approved';

export const REPORT_REQUEST_STATUS_LABEL: Record<ReportRequestStatus, string> = {
  pending_submission: 'Pending Submission (Locked)',
  submitted_pending_review: 'Submitted – Pending Review',
  revision_requested: 'Revision Requested (Locked)',
  approved: 'Approved',
};

export function clampNumber(value: number, min: number, max: number): number {
  if (!Number.isFinite(value)) return min;
  return Math.min(max, Math.max(min, value));
}

export function calculateTaskProgress(
  actualQty: number,
  targetQty: number | null | undefined,
  useMilestoneMode: boolean,
  explicitPercent?: number,
): number {
  if (useMilestoneMode || !targetQty || targetQty <= 0) {
    return clampNumber(Number((explicitPercent ?? 0).toFixed(2)), 0, 100);
  }
  if (actualQty <= 0) return 0;
  const pct = (actualQty / targetQty) * 100;
  return clampNumber(Number(pct.toFixed(2)), 0, 100);
}

export function resolveTaskStatus(
  progressPercent: number,
  deadlineIso: string | Date,
  now: Date = new Date(),
): TaskStatus {
  const pct = clampNumber(progressPercent, 0, 100);
  if (pct >= 100) return 'completed';
  const deadline = typeof deadlineIso === 'string' ? new Date(deadlineIso) : deadlineIso;
  if (!Number.isNaN(deadline.getTime()) && deadline.getTime() < now.getTime()) {
    return 'overdue';
  }
  if (pct >= 75) return 'almost_completed';
  if (pct >= 1) return 'in_progress';
  return 'pending';
}

export function calculateFineGoldGrams(grossDoreWeightGrams: number, finenessPpt: number): number {
  const gross = Math.max(0, Number(grossDoreWeightGrams) || 0);
  const fineness = clampNumber(Number(finenessPpt) || 0, 0, 1000);
  return Number(((gross * fineness) / 1000).toFixed(3));
}

export function calculateTargetAchievementPercent(
  actualGoldGrams: number,
  targetGoldGrams: number,
): number {
  const actual = Math.max(0, Number(actualGoldGrams) || 0);
  const target = Math.max(0, Number(targetGoldGrams) || 0);
  if (target <= 0) return 0;
  return Number(((actual / target) * 100).toFixed(2));
}

export type ReportType = 'weekly' | 'monthly' | 'custom';

export const REPORT_TYPE_LABEL: Record<ReportType, string> = {
  weekly: 'Weekly Report',
  monthly: 'Monthly Report',
  custom: 'Custom Period Report',
};

export function toKg(value: number, unit: 'kg' | 'tonnes'): number {
  const n = Math.max(0, Number(value) || 0);
  return unit === 'tonnes' ? n * 1000 : n;
}

export function formatTZS(amount: number | string | null | undefined): string {
  const num = Number(amount ?? 0);
  const safe = Number.isFinite(num) ? num : 0;
  return `TZS ${new Intl.NumberFormat('en-TZ', {
    minimumFractionDigits: 0,
    maximumFractionDigits: 0,
  }).format(Math.round(safe))}`;
}

export function formatNumber(val: number | string | null | undefined, decimals = 2): string {
  const num = Number(val ?? 0);
  if (!Number.isFinite(num)) return '0';
  return new Intl.NumberFormat('en-TZ', {
    minimumFractionDigits: 0,
    maximumFractionDigits: decimals,
  }).format(num);
}

/**
 * Formats a UTC timestamp in Africa/Dar_es_Salaam (UTC+3) as DD/MM/YYYY
 */
export function formatDateTZ(input: string | Date | null | undefined): string {
  if (!input) return '—';
  // If already YYYY-MM-DD date string, format directly without TZ shift
  if (typeof input === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(input)) {
    const [y, m, d] = input.split('-');
    return `${d}/${m}/${y}`;
  }
  const date = typeof input === 'string' ? new Date(input) : input;
  if (Number.isNaN(date.getTime())) return '—';
  const parts = new Intl.DateTimeFormat('en-GB', {
    timeZone: PROJECT_INFO.timezone,
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
  }).formatToParts(date);
  const day = parts.find((p) => p.type === 'day')?.value ?? '01';
  const month = parts.find((p) => p.type === 'month')?.value ?? '01';
  const year = parts.find((p) => p.type === 'year')?.value ?? '2026';
  return `${day}/${month}/${year}`;
}

/**
 * Formats a UTC timestamp in Africa/Dar_es_Salaam (UTC+3) as DD/MM/YYYY HH:mm (or 12h AM/PM)
 */
export function formatDateTimeTZ(
  input: string | Date | null | undefined,
  timeFormat: TimeFormat = '24h',
): string {
  if (!input) return '—';
  const date = typeof input === 'string' ? new Date(input) : input;
  if (Number.isNaN(date.getTime())) return '—';
  const dateStr = formatDateTZ(date);
  const timeStr = new Intl.DateTimeFormat('en-GB', {
    timeZone: PROJECT_INFO.timezone,
    hour: '2-digit',
    minute: '2-digit',
    hour12: timeFormat === '12h',
  }).format(date);
  return `${dateStr} ${timeStr.toUpperCase()}`;
}

export function todayISOTZ(): string {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: PROJECT_INFO.timezone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(new Date());
  const y = parts.find((p) => p.type === 'year')?.value ?? '2026';
  const m = parts.find((p) => p.type === 'month')?.value ?? '01';
  const d = parts.find((p) => p.type === 'day')?.value ?? '01';
  return `${y}-${m}-${d}`;
}

export function getUtcBoundsForTZDateRange(startYYYYMMDD: string, endYYYYMMDD: string): {
  startUtc: Date;
  endUtc: Date;
} {
  // Africa/Dar_es_Salaam is permanently UTC+3 (no DST)
  const startUtc = new Date(`${startYYYYMMDD}T00:00:00+03:00`);
  const endUtc = new Date(`${endYYYYMMDD}T23:59:59.999+03:00`);
  return { startUtc, endUtc };
}

export function csvEscape(value: unknown): string {
  const str = String(value ?? '');
  if (/[",\n\r]/.test(str)) {
    return `"${str.replace(/"/g, '""')}"`;
  }
  return str;
}
