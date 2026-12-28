import { useEffect, useState, useCallback, type ChangeEvent, type FormEvent } from 'react';
import { Download, Lock, Plus } from 'lucide-react';
import { apiFetch, openProtectedFile, type ClientUser, type OperationalLockInfo } from '../../lib/api.ts';
import {
  calculateFineGoldGrams,
  calculateTargetAchievementPercent,
  formatDateTimeTZ,
  formatDateTZ,
  formatMiningUnitLabel,
  formatNumber,
  getMiningTaskSpec,
  MINING_TASK_CONFIG,
  MINING_TASK_TYPES,
  todayISOTZ,
  toKg,
  type MiningTaskType,
  type TaskStatus,
} from '../../lib/shared.ts';
import goldAssayImg from '../../assets/images/jbc_gold_assay_1798364666597.jpg';
import {
  BTN_PRIMARY,
  EmptyState,
  ErrorBanner,
  INPUT_CLS,
  LoadingPanel,
  MetricCell,
  PageHeader,
  SuccessBanner,
  TaskStatusInline,
} from '../ui.tsx';

interface ProductionRecord {
  id: number;
  oreMinedValue: number;
  oreMinedUnit: 'kg' | 'tonnes';
  oreProcessedValue: number;
  oreProcessedUnit: 'kg' | 'tonnes';
  estimatedGradeGt: number | null;
  labAssayGradeGt: number | null;
  recoveredGoldGrams: number;
  grossDoreWeightGrams: number;
  finenessPpt: number;
  fineGoldGrams: number;
  targetGoldGrams: number;
  targetAchievementPercent: number;
  taskTitle: string | null;
  supportingDocName: string | null;
  hasDocument: boolean;
  operationalNotes: string;
  productionTimestamp: string;
  isBackdated: boolean;
  eventDate: string | null;
  recordedByName: string | null;
}

interface MiningActivityTotals {
  unloadedViroba: number;
  unloadedVindoo: number;
  crushedViroba: number;
  washedViroba: number;
  goldRecoveredGrams: number;
}

interface MiningActivityRecord {
  id: number;
  taskType: string;
  quantity: number;
  measurementUnit: string;
  description: string;
  taskId: number | null;
  taskTitle: string | null;
  recordedByName: string;
  recordedAt: string;
}

interface SyncedCategoryUnitSummary {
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

interface SyncedTaskProductionItem {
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
  targetStatus: string;
  targetStatusLabel: string;
  taskStatus: TaskStatus;
  assignedTeam: string;
  assignedAt: string;
  lastUpdatedAt: string;
  completedAt: string | null;
  linkedActivityCount: number;
  linkedDoreBatchCount: number;
}

interface TaskProductionSyncPayload {
  categorySummaries: SyncedCategoryUnitSummary[];
  tasks: SyncedTaskProductionItem[];
  miningTasksCount: number;
  otherTasksCount: number;
}

export function GoldProductionView({
  user,
  operationalLock,
}: {
  user: ClientUser;
  operationalLock?: OperationalLockInfo;
}) {
  const isManagerLocked = user.role === 'manager' && Boolean(operationalLock?.isLocked);
  const [records, setRecords] = useState<ProductionRecord[]>([]);
  const [tasks, setTasks] = useState<
    Array<{ id: number; title: string; category?: string; measurementUnit?: string }>
  >([]);
  const [miningTotals, setMiningTotals] = useState<MiningActivityTotals>({
    unloadedViroba: 0,
    unloadedVindoo: 0,
    crushedViroba: 0,
    washedViroba: 0,
    goldRecoveredGrams: 0,
  });
  const [miningRecords, setMiningRecords] = useState<MiningActivityRecord[]>([]);
  const [taskSync, setTaskSync] = useState<TaskProductionSyncPayload>({
    categorySummaries: [],
    tasks: [],
    miningTasksCount: 0,
    otherTasksCount: 0,
  });
  const [syncFilter, setSyncFilter] = useState<'all_mining' | MiningTaskType | 'other'>('all_mining');
  const [activeActivityTab, setActiveActivityTab] = useState<MiningTaskType>('KUSHUSHA MAWE');
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [savingActivity, setSavingActivity] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  // Task-specific mining activity form (Manager only)
  const [actTaskType, setActTaskType] = useState<MiningTaskType>('KUSHUSHA MAWE');
  const [actUnit, setActUnit] = useState('');
  const [actQty, setActQty] = useState('');
  const [actTaskId, setActTaskId] = useState('');
  const [actDesc, setActDesc] = useState('');

  // Existing doré / assay batch form
  const [oreMined, setOreMined] = useState('');
  const [oreMinedUnit, setOreMinedUnit] = useState<'kg' | 'tonnes'>('tonnes');
  const [oreProc, setOreProc] = useState('');
  const [oreProcUnit, setOreProcUnit] = useState<'kg' | 'tonnes'>('tonnes');
  const [estGrade, setEstGrade] = useState('');
  const [labGrade, setLabGrade] = useState('');
  const [recovered, setRecovered] = useState('');
  const [grossDore, setGrossDore] = useState('');
  const [fineness, setFineness] = useState('');
  const [targetGold, setTargetGold] = useState('');
  const [taskId, setTaskId] = useState('');
  const [notes, setNotes] = useState('');
  const [eventDate, setEventDate] = useState('');
  const [backdateReason, setBackdateReason] = useState('');
  const [doc, setDoc] = useState<{ fileName: string; dataUrl: string } | null>(null);

  const actSpec = MINING_TASK_CONFIG[actTaskType];

  const handleActTaskTypeChange = (nextType: MiningTaskType) => {
    setActTaskType(nextType);
    const spec = MINING_TASK_CONFIG[nextType];
    if (spec.requiresUnitChoice) {
      setActUnit('');
    } else {
      setActUnit(spec.defaultUnit);
    }
    setActQty('');
  };

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const [prodRes, taskRes, miningRes, syncRes] = await Promise.all([
        apiFetch<{ records: ProductionRecord[] }>('/api/gold-production'),
        apiFetch<{ tasks: Array<{ id: number; title: string; category?: string; measurementUnit?: string }> }>('/api/tasks'),
        apiFetch<{ totals: MiningActivityTotals; records: MiningActivityRecord[] }>(
          '/api/mining-activities',
        ),
        apiFetch<TaskProductionSyncPayload>('/api/gold-production/task-sync'),
      ]);
      setRecords(prodRes.records);
      setTasks(taskRes.tasks);
      setMiningTotals(miningRes.totals);
      setMiningRecords(miningRes.records);
      setTaskSync(syncRes);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to load gold production.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const fineGoldPreview = calculateFineGoldGrams(Number(grossDore || 0), Number(fineness || 0));
  const actualForTargetPreview = fineGoldPreview > 0 ? fineGoldPreview : Number(recovered || 0);
  const targetAchievedPreview = calculateTargetAchievementPercent(
    actualForTargetPreview,
    Number(targetGold || 0),
  );

  const totalOreMinedKg = records.reduce((s, r) => s + toKg(r.oreMinedValue, r.oreMinedUnit), 0);
  const totalOreProcKg = records.reduce((s, r) => s + toKg(r.oreProcessedValue, r.oreProcessedUnit), 0);
  const totalGrossDore = records.reduce((s, r) => s + r.grossDoreWeightGrams, 0);
  const totalFineGold = records.reduce((s, r) => s + r.fineGoldGrams, 0);
  const totalRecoveredGold = records.reduce((s, r) => s + r.recoveredGoldGrams, 0);
  const totalTargetGold = records.reduce((s, r) => s + (r.targetGoldGrams || 0), 0);
  const overallTargetAchievement = calculateTargetAchievementPercent(
    totalFineGold > 0 ? totalFineGold : totalRecoveredGold,
    totalTargetGold,
  );

  const handleDoc = (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    if (!['image/png', 'image/jpeg', 'image/jpg', 'application/pdf'].includes(file.type)) {
      setError('Supporting documents must be PNG, JPG, or PDF.');
      return;
    }
    if (file.size > 4.8 * 1024 * 1024) {
      setError('Supporting document must be smaller than 4.8 MB.');
      return;
    }
    const reader = new FileReader();
    reader.onload = () => setDoc({ fileName: file.name, dataUrl: String(reader.result || '') });
    reader.onerror = () => setError('Unable to read supporting document.');
    reader.readAsDataURL(file);
  };

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setError(null);
    setNotice(null);
    const oreMinedVal = Number(oreMined || 0);
    const oreProcVal = Number(oreProc || 0);
    const recoveredVal = Number(recovered || 0);
    const grossDoreVal = Number(grossDore || 0);
    const finenessVal = Number(fineness || 0);
    const targetVal = Number(targetGold || 0);

    if (
      oreMinedVal <= 0 &&
      oreProcVal <= 0 &&
      recoveredVal <= 0 &&
      grossDoreVal <= 0
    ) {
      setError('Enter at least one production value (ore mined, ore processed, recovered gold, or gross doré weight).');
      return;
    }
    if (finenessVal < 0 || finenessVal > 1000) {
      setError('Fineness must be between 0 and 1000 parts per thousand (‰).');
      return;
    }
    if (eventDate && eventDate < todayISOTZ() && !backdateReason.trim()) {
      setError('Provide a reason for backdated production records.');
      return;
    }

    setSaving(true);
    try {
      const res = await apiFetch<{
        updatedTask?: { id: number; progressPercent: number; status: string } | null;
      }>('/api/gold-production', {
        method: 'POST',
        body: JSON.stringify({
          oreMinedValue: oreMinedVal,
          oreMinedUnit,
          oreProcessedValue: oreProcVal,
          oreProcessedUnit: oreProcUnit,
          estimatedGradeGt: estGrade ? Number(estGrade) : null,
          labAssayGradeGt: labGrade ? Number(labGrade) : null,
          recoveredGoldGrams: recoveredVal,
          grossDoreWeightGrams: grossDoreVal,
          finenessPpt: finenessVal,
          targetGoldGrams: targetVal,
          taskId: taskId ? Number(taskId) : null,
          operationalNotes: notes.trim(),
          eventDate: eventDate || undefined,
          backdateReason: backdateReason.trim() || undefined,
          document: doc ?? undefined,
        }),
      });
      setOreMined('');
      setOreProc('');
      setEstGrade('');
      setLabGrade('');
      setRecovered('');
      setGrossDore('');
      setFineness('');
      setTargetGold('');
      setTaskId('');
      setNotes('');
      setEventDate('');
      setBackdateReason('');
      setDoc(null);
      setNotice(
        res.updatedTask
          ? `Gold production saved and linked Task #${res.updatedTask.id} automatically updated to ${formatNumber(res.updatedTask.progressPercent, 1)}%.`
          : 'Gold production record saved with automatic fine gold calculation.',
      );
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to save record.');
    } finally {
      setSaving(false);
    }
  };

  const handleRecordActivity = async (e: FormEvent) => {
    e.preventDefault();
    setError(null);
    setNotice(null);
    const chosenUnit = actSpec.requiresUnitChoice ? actUnit : actSpec.defaultUnit;
    if (actSpec.requiresUnitChoice && !chosenUnit) {
      setError('Select VIROBA or VINDOO before entering quantity for KUSHUSHA MAWE.');
      return;
    }
    const parsedQty = Number(actQty);
    if (!Number.isFinite(parsedQty) || parsedQty <= 0) {
      setError('Enter a completed quantity greater than 0.');
      return;
    }
    setSavingActivity(true);
    try {
      const res = await apiFetch<{
        updatedTask?: { id: number; progressPercent: number; status: string } | null;
      }>('/api/mining-activities', {
        method: 'POST',
        body: JSON.stringify({
          taskType: actTaskType,
          quantity: parsedQty,
          measurementUnit: chosenUnit,
          description: actDesc.trim(),
          taskId: actTaskId ? Number(actTaskId) : null,
        }),
      });
      setActQty('');
      setActDesc('');
      setActTaskId('');
      if (actSpec.requiresUnitChoice) setActUnit('');
      setActiveActivityTab(actTaskType);
      setNotice(
        res.updatedTask
          ? `Recorded ${parsedQty} ${formatMiningUnitLabel(chosenUnit)} for ${actTaskType}. Linked Task #${res.updatedTask.id} automatically updated to ${formatNumber(res.updatedTask.progressPercent, 1)}%.`
          : `Recorded ${parsedQty} ${formatMiningUnitLabel(chosenUnit)} for ${actTaskType} with automatic timestamp.`,
      );
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to record mining activity.');
    } finally {
      setSavingActivity(false);
    }
  };

  const tabRecords = miningRecords.filter(
    (r) => r.taskType.trim().toUpperCase() === activeActivityTab,
  );

  return (
    <div className="space-y-6">
      <PageHeader
        title="Gold Production"
        description="Track ore mined and processed separately from recovered gold, estimated vs laboratory assay grades, and fine gold purity."
      />

      {error && <ErrorBanner message={error} onDismiss={() => setError(null)} />}
      {notice && <SuccessBanner message={notice} onDismiss={() => setNotice(null)} />}

      <div className="grid grid-cols-1 lg:grid-cols-12 gap-5 items-stretch">
        <div className="lg:col-span-8 grid grid-cols-1 sm:grid-cols-2 gap-4">
          <MetricCell
            accent
            label="Total Fine Gold (Assayed)"
            value={`${formatNumber(totalFineGold, 3)} g`}
            hint={
              totalTargetGold > 0
                ? `Target: ${formatNumber(totalTargetGold, 2)} g · ${formatNumber(overallTargetAchievement, 1)}% achieved`
                : 'Gross Doré × Fineness ÷ 1000'
            }
          />
          <MetricCell
            label="Target Achievement"
            value={totalTargetGold > 0 ? `${formatNumber(overallTargetAchievement, 1)}%` : 'No target'}
            hint={
              totalTargetGold > 0
                ? `${formatNumber(totalTargetGold, 2)} g cumulative target`
                : 'Enter a target on batches to track achievement'
            }
          />
          <MetricCell label="Total Gross Doré Weight" value={`${formatNumber(totalGrossDore, 3)} g`} hint={`${records.length} logged batches`} />
          <MetricCell label="Ore Mined / Processed" value={`${formatNumber(totalOreMinedKg, 0)} / ${formatNumber(totalOreProcKg, 0)} kg`} hint="Tracked strictly separate from gold weight" />
        </div>
        <div className="lg:col-span-4 rounded-xl overflow-hidden border border-[#E2E7E3] relative min-h-[160px] bg-[#08231B]">
          <img
            src={goldAssayImg}
            alt="Natural alluvial gold nuggets and quartz ore beside brass assay weight"
            referrerPolicy="no-referrer"
            className="w-full h-full object-cover"
          />
          <div className="absolute inset-0 bg-gradient-to-t from-[#08231B]/85 via-[#08231B]/20 to-transparent flex items-end p-4">
            <p className="text-xs text-[#F6ECCE] font-medium">
              Fine Gold Formula: Gross Doré Weight (g) × Fineness (‰) ÷ 1000
            </p>
          </div>
        </div>
      </div>

      {/* Task-Specific Separate Production Summaries (NEVER combined across different units) */}
      <div className="space-y-2">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 className="font-display text-sm font-bold text-[#13221C]">
            Task-Specific Mining Production Totals (Separate Units)
          </h2>
          <span className="text-xs text-[#54665E]">
            VIROBA, VINDOO, and GRAMS are tracked independently and never combined
          </span>
        </div>
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-3">
          <MetricCell
            label="Stones Unloaded (Viroba)"
            value={`${formatNumber(miningTotals.unloadedViroba, 2)} VIROBA`}
            hint="KUSHUSHA MAWE"
          />
          <MetricCell
            label="Stones Unloaded (Vindoo)"
            value={`${formatNumber(miningTotals.unloadedVindoo, 2)} VINDOO`}
            hint="KUSHUSHA MAWE"
          />
          <MetricCell
            label="Stones Crushed"
            value={`${formatNumber(miningTotals.crushedViroba, 2)} VIROBA`}
            hint="KUSAGA MAWE"
          />
          <MetricCell
            label="Sand Washed"
            value={`${formatNumber(miningTotals.washedViroba, 2)} VIROBA`}
            hint="KUOSHA MCHANGA"
          />
          <MetricCell
            accent
            label="Gold Recovered"
            value={`${formatNumber(miningTotals.goldRecoveredGrams, 3)} g`}
            hint="KUKAMATISHA (GRAMS)"
          />
        </div>
      </div>

      {/* Automatically Synchronized Assigned Tasks & Targets (Single Source of Truth by Task ID) */}
      <div className="rounded-xl border border-[#E2E7E3] bg-white p-5 space-y-4">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
          <div>
            <h2 className="font-display text-base font-bold text-[#13221C]">
              Synchronized Task Targets & Production Achievement
            </h2>
            <p className="text-xs text-[#54665E] mt-0.5">
              Automatically linked from Tasks by Task ID — assigned targets and actual completed quantities are kept strictly separate.
            </p>
          </div>
          <span className="text-xs text-[#0E5A3D] font-medium whitespace-nowrap">
            {taskSync.miningTasksCount} mining task{taskSync.miningTasksCount === 1 ? '' : 's'} synced
          </span>
        </div>

        {/* 5 separate category/unit summary cards (never combined across different units) */}
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-3">
          {taskSync.categorySummaries.map((sum) => {
            const isGrams = sum.measurementUnit === 'GRAMS';
            const dec = isGrams ? 3 : 2;
            const pct = sum.achievementPercent;
            return (
              <div
                key={`${sum.taskType}-${sum.measurementUnit}`}
                className="rounded-lg border border-[#DCE6DF] bg-[#F7FAF8] p-3 text-xs space-y-1.5"
              >
                <div className="flex items-start justify-between gap-1">
                  <div>
                    <p className="font-bold text-[#0E3B2E] leading-tight">{sum.taskType}</p>
                    <p className="text-[11px] font-medium text-[#7D5D0F]">{sum.unitDisplay}</p>
                  </div>
                  <span className="font-mono text-[11px] text-[#54665E]">
                    {sum.taskCount} {sum.taskCount === 1 ? 'task' : 'tasks'}
                  </span>
                </div>
                <div className="space-y-0.5 pt-1 border-t border-[#E2E7E3] font-mono tabular-nums">
                  <div className="flex justify-between">
                    <span className="text-[#54665E]">Target:</span>
                    <span className="font-semibold text-[#13221C]">
                      {formatNumber(sum.totalAssignedTarget, dec)}
                    </span>
                  </div>
                  <div className="flex justify-between">
                    <span className="text-[#54665E]">Actual:</span>
                    <span className="font-bold text-[#0E3B2E]">
                      {formatNumber(sum.totalActualCompleted, dec)}
                    </span>
                  </div>
                  <div className="flex justify-between">
                    <span className="text-[#54665E]">
                      {sum.totalExceededQuantity > 0 ? 'Exceeded:' : 'Remaining:'}
                    </span>
                    <span className={sum.totalExceededQuantity > 0 ? 'text-[#0E5A3D] font-semibold' : 'text-[#8B6510]'}>
                      {formatNumber(
                        sum.totalExceededQuantity > 0 ? sum.totalExceededQuantity : sum.totalRemainingQuantity,
                        dec,
                      )}
                    </span>
                  </div>
                </div>
                <div className="pt-1">
                  <div className="h-1.5 rounded-full bg-[#E2E7E3] overflow-hidden">
                    <div
                      className="h-full rounded-full bg-[#16794F] transition-all"
                      style={{ width: `${Math.min(100, pct ?? 0)}%` }}
                    />
                  </div>
                  <p className="text-[11px] font-mono font-semibold text-[#0E3B2E] mt-1">
                    {pct !== null ? `${formatNumber(pct, 1)}% achieved` : 'No target'}
                  </p>
                </div>
              </div>
            );
          })}
        </div>

        {/* Filter tabs */}
        <div className="inline-flex items-center gap-1 p-1 bg-[#E8ECE9] rounded-lg overflow-x-auto max-w-full">
          <button
            type="button"
            onClick={() => setSyncFilter('all_mining')}
            className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 ${
              syncFilter === 'all_mining' ? 'bg-white text-[#0E3B2E] shadow-xs' : 'text-[#54665E]'
            }`}
          >
            All Mining Tasks ({taskSync.miningTasksCount})
          </button>
          {MINING_TASK_TYPES.map((t) => {
            const count = taskSync.tasks.filter((x) => x.isMiningTask && x.category === t).length;
            return (
              <button
                key={t}
                type="button"
                onClick={() => setSyncFilter(t)}
                className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 ${
                  syncFilter === t ? 'bg-white text-[#0E3B2E] shadow-xs' : 'text-[#54665E]'
                }`}
              >
                {t} ({count})
              </button>
            );
          })}
          {taskSync.otherTasksCount > 0 && (
            <button
              type="button"
              onClick={() => setSyncFilter('other')}
              className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 ${
                syncFilter === 'other' ? 'bg-white text-[#0E3B2E] shadow-xs' : 'text-[#54665E]'
              }`}
            >
              Other Tasks ({taskSync.otherTasksCount})
            </button>
          )}
        </div>

        <div className="overflow-x-auto">
          <table className="w-full text-sm">
            <thead className="bg-[#F6F8F6] text-xs text-[#54665E] border-b border-[#E2E7E3]">
              <tr>
                <th className="text-left px-3 py-2.5 font-medium whitespace-nowrap">Task ID</th>
                <th className="text-left px-3 py-2.5 font-medium">Task Category</th>
                <th className="text-right px-3 py-2.5 font-medium whitespace-nowrap">Assigned Target</th>
                <th className="text-right px-3 py-2.5 font-medium whitespace-nowrap">Actual Completed</th>
                <th className="text-left px-3 py-2.5 font-medium whitespace-nowrap">Unit</th>
                <th className="text-right px-3 py-2.5 font-medium whitespace-nowrap">Achievement %</th>
                <th className="text-right px-3 py-2.5 font-medium whitespace-nowrap">Remaining</th>
                <th className="text-left px-3 py-2.5 font-medium whitespace-nowrap">Status & Updated</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[#ECEFED]">
              {(() => {
                const rows = taskSync.tasks.filter((t) => {
                  if (syncFilter === 'all_mining') return t.isMiningTask;
                  if (syncFilter === 'other') return !t.isMiningTask;
                  return t.isMiningTask && t.category === syncFilter;
                });
                if (rows.length === 0) {
                  return (
                    <tr>
                      <td colSpan={8} className="px-4 py-8 text-center text-xs text-[#54665E]">
                        No assigned tasks found for this category yet. Tasks created in Assign Tasks appear here automatically.
                      </td>
                    </tr>
                  );
                }
                return rows.map((t) => {
                  const isGrams = t.measurementUnit.toUpperCase() === 'GRAMS';
                  const dec = isGrams ? 3 : 2;
                  return (
                    <tr key={t.taskId} className="hover:bg-[#FAFBF9]">
                      <td className="px-3 py-2.5 font-mono text-xs font-semibold text-[#0E3B2E] whitespace-nowrap">
                        TASK-{t.taskId}
                      </td>
                      <td className="px-3 py-2.5 text-xs">
                        <span className="font-bold text-[#13221C] block">{t.category}</span>
                        {t.taskTitle && t.taskTitle.toUpperCase() !== t.category.toUpperCase() && (
                          <span className="text-[#54665E] block">{t.taskTitle}</span>
                        )}
                        <span className="text-[11px] text-[#7B8B83] block">
                          Team: {t.assignedTeam}
                          {t.linkedActivityCount > 0 ? ` · ${t.linkedActivityCount} linked log(s)` : ''}
                        </span>
                      </td>
                      <td className="px-3 py-2.5 text-right font-mono text-xs text-[#13221C] tabular-nums whitespace-nowrap">
                        {t.assignedTarget !== null ? formatNumber(t.assignedTarget, dec) : 'No target'}
                      </td>
                      <td className="px-3 py-2.5 text-right font-mono text-xs font-bold text-[#0E3B2E] tabular-nums whitespace-nowrap">
                        {t.useMilestoneMode ? 'Milestone' : formatNumber(t.actualCompletedQuantity, dec)}
                      </td>
                      <td className="px-3 py-2.5 text-xs font-medium text-[#7D5D0F] whitespace-nowrap">
                        {t.unitDisplay}
                      </td>
                      <td className="px-3 py-2.5 text-right font-mono text-xs font-semibold text-[#0E3B2E] tabular-nums whitespace-nowrap">
                        {t.achievementPercent !== null ? `${formatNumber(t.achievementPercent, 1)}%` : '—'}
                      </td>
                      <td className="px-3 py-2.5 text-right font-mono text-xs tabular-nums whitespace-nowrap">
                        {t.assignedTarget === null ? (
                          '—'
                        ) : t.exceededQuantity > 0 ? (
                          <span className="text-[#0E5A3D] font-semibold">
                            +{formatNumber(t.exceededQuantity, dec)} over
                          </span>
                        ) : (
                          <span className="text-[#8B6510]">
                            {formatNumber(t.remainingQuantity ?? 0, dec)}
                          </span>
                        )}
                      </td>
                      <td className="px-3 py-2.5 text-xs whitespace-nowrap">
                        <TaskStatusInline status={t.taskStatus} />
                        <span className="block font-mono text-[11px] text-[#54665E] mt-0.5">
                          {formatDateTimeTZ(t.lastUpdatedAt, user.timeFormat)}
                        </span>
                      </td>
                    </tr>
                  );
                });
              })()}
            </tbody>
          </table>
        </div>
      </div>

      {user.role === 'admin' && (
        <div className="rounded-xl border border-[#DCE6DF] bg-[#F2F7F4] p-4 text-sm text-[#13221C]">
          <p className="font-semibold text-[#0E3B2E]">View-Only Mode for Administrator</p>
          <p className="text-xs text-[#54665E] mt-0.5">
            Only the Business Manager can record mining activities and gold production batches. All summaries and historical entries are visible below.
          </p>
        </div>
      )}

      {isManagerLocked && (
        <div className="rounded-xl border border-[#E6B86A] bg-[#FFF8E8] p-4 flex items-start gap-2.5 text-sm text-[#7A4F01]">
          <Lock className="w-4 h-4 mt-0.5 shrink-0" />
          <div>
            <p className="font-semibold">Read-Only Mode While Report Submission Is Pending</p>
            <p className="text-xs mt-0.5">
              Logging mining activities and gold production batches is locked until all requested reports are submitted.
            </p>
          </div>
        </div>
      )}

      {/* Manager-Only: Task-Specific Mining Activity Form */}
      {user.role === 'manager' && !isManagerLocked && (
        <form
          onSubmit={handleRecordActivity}
          className="rounded-xl border border-[#E2E7E3] bg-white p-5 sm:p-6 space-y-4"
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h2 className="font-display text-base font-bold text-[#13221C]">
              Record Mining Activity
            </h2>
            <span className="text-xs text-[#54665E]">
              Date & time recorded automatically (Africa/Dar_es_Salaam)
            </span>
          </div>
          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-4 gap-4">
            <div>
              <label className="block text-xs font-medium text-[#34453E] mb-1">
                Mining Activity Task
              </label>
              <select
                value={actTaskType}
                onChange={(e) => handleActTaskTypeChange(e.target.value as MiningTaskType)}
                className={INPUT_CLS}
              >
                {MINING_TASK_TYPES.map((t) => (
                  <option key={t} value={t}>
                    {MINING_TASK_CONFIG[t].label}
                  </option>
                ))}
              </select>
            </div>

            <div>
              <label className="block text-xs font-medium text-[#34453E] mb-1">
                Measurement Unit
              </label>
              {actSpec.requiresUnitChoice ? (
                <select
                  required
                  value={actUnit}
                  onChange={(e) => setActUnit(e.target.value)}
                  className={INPUT_CLS}
                >
                  <option value="">Choose VIROBA or VINDOO…</option>
                  <option value="VIROBA">VIROBA</option>
                  <option value="VINDOO">VINDOO</option>
                </select>
              ) : (
                <input
                  readOnly
                  value={formatMiningUnitLabel(actSpec.defaultUnit)}
                  className={`${INPUT_CLS} bg-[#F6F8F6] text-[#0E3B2E] font-semibold`}
                />
              )}
            </div>

            <div>
              <label className="block text-xs font-medium text-[#34453E] mb-1">
                {actSpec.quantityLabel}
              </label>
              <input
                type="number"
                min="0.001"
                step="any"
                required
                disabled={actSpec.requiresUnitChoice && !actUnit}
                value={actQty}
                onChange={(e) => setActQty(e.target.value)}
                placeholder={
                  actSpec.requiresUnitChoice && !actUnit
                    ? 'Select unit first'
                    : actSpec.defaultUnit === 'GRAMS'
                      ? 'e.g. 12.5'
                      : 'e.g. 40'
                }
                className={`${INPUT_CLS} font-mono`}
              />
            </div>

            <div>
              <label className="block text-xs font-medium text-[#34453E] mb-1">
                Related Task (Optional)
              </label>
              <select
                value={actTaskId}
                onChange={(e) => {
                  const nextId = e.target.value;
                  setActTaskId(nextId);
                  if (nextId) {
                    const matched = tasks.find((t) => String(t.id) === nextId);
                    const spec = getMiningTaskSpec(matched?.category);
                    if (spec) {
                      setActTaskType(spec.taskType);
                      const taskUnit = (matched?.measurementUnit ?? '').trim().toUpperCase();
                      if (spec.requiresUnitChoice) {
                        setActUnit(
                          taskUnit === 'VIROBA' || taskUnit === 'VINDOO' ? taskUnit : '',
                        );
                      } else {
                        setActUnit(spec.defaultUnit);
                      }
                    }
                  }
                }}
                className={INPUT_CLS}
              >
                <option value="">None</option>
                {tasks.map((t) => (
                  <option key={t.id} value={String(t.id)}>
                    TASK-{t.id}: {t.category || t.title}
                    {t.title && t.category && t.title.toUpperCase() !== t.category.toUpperCase()
                      ? ` (${t.title})`
                      : ''}
                  </option>
                ))}
              </select>
            </div>
          </div>

          <div>
            <label className="block text-xs font-medium text-[#34453E] mb-1">
              Description / Notes (Optional)
            </label>
            <input
              value={actDesc}
              onChange={(e) => setActDesc(e.target.value)}
              placeholder="Optional site notes, shift, or pit reference"
              className={INPUT_CLS}
            />
          </div>

          <div className="flex justify-end">
            <button type="submit" disabled={savingActivity} className={BTN_PRIMARY}>
              <Plus className="w-4 h-4" />
              {savingActivity ? 'Recording…' : `Record ${actTaskType}`}
            </button>
          </div>
        </form>
      )}

      {/* Separate Historical Records by Mining Activity */}
      <div className="rounded-xl border border-[#E2E7E3] bg-white p-5 space-y-4">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <h2 className="font-display text-base font-bold text-[#13221C]">
            Mining Activity History (By Task Type)
          </h2>
          <div className="inline-flex items-center gap-1 p-1 bg-[#E8ECE9] rounded-lg overflow-x-auto">
            {MINING_TASK_TYPES.map((t) => (
              <button
                key={t}
                type="button"
                onClick={() => setActiveActivityTab(t)}
                className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 ${
                  activeActivityTab === t ? 'bg-white text-[#0E3B2E] shadow-xs' : 'text-[#54665E]'
                }`}
              >
                {t}
              </button>
            ))}
          </div>
        </div>

        <div className="overflow-x-auto">
          <table className="w-full text-sm">
            <thead className="bg-[#F6F8F6] text-xs text-[#54665E] border-b border-[#E2E7E3]">
              <tr>
                <th className="text-left px-4 py-2.5 font-medium">Date & Time (EAT)</th>
                <th className="text-left px-4 py-2.5 font-medium">Task Type</th>
                <th className="text-right px-4 py-2.5 font-medium">Quantity</th>
                <th className="text-left px-4 py-2.5 font-medium">Unit</th>
                <th className="text-left px-4 py-2.5 font-medium">Related Task</th>
                <th className="text-left px-4 py-2.5 font-medium">Description</th>
                <th className="text-left px-4 py-2.5 font-medium">Manager Account</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[#ECEFED]">
              {tabRecords.length === 0 ? (
                <tr>
                  <td colSpan={7} className="px-4 py-8 text-center text-xs text-[#54665E]">
                    No {activeActivityTab} records logged yet.
                  </td>
                </tr>
              ) : (
                tabRecords.map((r) => (
                  <tr key={r.id} className="hover:bg-[#FAFBF9]">
                    <td className="px-4 py-2.5 font-mono text-xs text-[#54665E] whitespace-nowrap">
                      {formatDateTimeTZ(r.recordedAt, user.timeFormat)}
                    </td>
                    <td className="px-4 py-2.5 text-xs font-semibold text-[#13221C] whitespace-nowrap">
                      {r.taskType}
                    </td>
                    <td className="px-4 py-2.5 text-right font-mono font-bold text-[#0E3B2E] tabular-nums whitespace-nowrap">
                      {formatNumber(r.quantity, r.measurementUnit === 'GRAMS' ? 3 : 2)}
                    </td>
                    <td className="px-4 py-2.5 text-xs font-medium text-[#7D5D0F] whitespace-nowrap">
                      {formatMiningUnitLabel(r.measurementUnit)}
                    </td>
                    <td className="px-4 py-2.5 text-xs text-[#54665E] whitespace-nowrap">
                      {r.taskId ? `TASK-${r.taskId}${r.taskTitle ? `: ${r.taskTitle}` : ''}` : '—'}
                    </td>
                    <td className="px-4 py-2.5 text-xs text-[#34453E]">
                      {r.description || '—'}
                    </td>
                    <td className="px-4 py-2.5 text-xs text-[#13221C] whitespace-nowrap">
                      {r.recordedByName}
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </div>

      {/* Record Production Form (Manager only) */}
      {user.role === 'manager' && !isManagerLocked && (
      <form onSubmit={handleSubmit} className="rounded-xl border border-[#E2E7E3] bg-white p-5 sm:p-6 space-y-4">
        <h2 className="font-display text-base font-bold text-[#13221C]">Record Gold Production Batch</h2>
        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-4 gap-4">
          <div>
            <label className="block text-xs font-medium text-[#34453E] mb-1">Ore Mined</label>
            <div className="flex gap-2">
              <input type="number" min="0" step="any" value={oreMined} onChange={(e) => setOreMined(e.target.value)} className={`${INPUT_CLS} font-mono`} />
              <select value={oreMinedUnit} onChange={(e) => setOreMinedUnit(e.target.value as 'kg' | 'tonnes')} className="rounded-lg border border-[#CFD7D2] bg-white px-2 text-xs">
                <option value="tonnes">t</option>
                <option value="kg">kg</option>
              </select>
            </div>
          </div>
          <div>
            <label className="block text-xs font-medium text-[#34453E] mb-1">Ore Processed</label>
            <div className="flex gap-2">
              <input type="number" min="0" step="any" value={oreProc} onChange={(e) => setOreProc(e.target.value)} className={`${INPUT_CLS} font-mono`} />
              <select value={oreProcUnit} onChange={(e) => setOreProcUnit(e.target.value as 'kg' | 'tonnes')} className="rounded-lg border border-[#CFD7D2] bg-white px-2 text-xs">
                <option value="tonnes">t</option>
                <option value="kg">kg</option>
              </select>
            </div>
          </div>
          <div>
            <label className="block text-xs font-medium text-[#34453E] mb-1">Estimated Grade (g/t)</label>
            <input type="number" min="0" step="any" value={estGrade} onChange={(e) => setEstGrade(e.target.value)} placeholder="Field estimate" className={`${INPUT_CLS} font-mono`} />
          </div>
          <div>
            <label className="block text-xs font-medium text-[#34453E] mb-1">Lab Assay Grade (g/t)</label>
            <input type="number" min="0" step="any" value={labGrade} onChange={(e) => setLabGrade(e.target.value)} placeholder="Confirmed lab assay" className={`${INPUT_CLS} font-mono`} />
          </div>
          <div>
            <label className="block text-xs font-medium text-[#34453E] mb-1">Recovered Gold (grams)</label>
            <input type="number" min="0" step="any" value={recovered} onChange={(e) => setRecovered(e.target.value)} className={`${INPUT_CLS} font-mono`} />
          </div>
          <div>
            <label className="block text-xs font-medium text-[#34453E] mb-1">Gross Doré Weight (grams)</label>
            <input type="number" min="0" step="any" value={grossDore} onChange={(e) => setGrossDore(e.target.value)} className={`${INPUT_CLS} font-mono`} />
          </div>
          <div>
            <label className="block text-xs font-medium text-[#34453E] mb-1">Fineness (‰ parts per 1000)</label>
            <input type="number" min="0" max="1000" step="any" value={fineness} onChange={(e) => setFineness(e.target.value)} placeholder="e.g. 915" className={`${INPUT_CLS} font-mono`} />
          </div>
          <div>
            <label className="block text-xs font-medium text-[#34453E] mb-1">Production Target (grams)</label>
            <input type="number" min="0" step="any" value={targetGold} onChange={(e) => setTargetGold(e.target.value)} placeholder="e.g. 50" className={`${INPUT_CLS} font-mono`} />
          </div>
          <div className="rounded-lg bg-[#FBF7EB] border border-[#E6D6A6] px-3 py-2 flex flex-col justify-center">
            <span className="text-[11px] font-medium text-[#7D5D0F]">Calculated Fine Gold</span>
            <span className="font-mono text-lg font-bold text-[#0E3B2E] tabular-nums">{formatNumber(fineGoldPreview, 3)} g</span>
          </div>
          <div className="rounded-lg bg-[#F2F7F4] border border-[#CFE0D7] px-3 py-2 flex flex-col justify-center">
            <span className="text-[11px] font-medium text-[#0E5A3D]">Target Achievement</span>
            <span className="font-mono text-lg font-bold text-[#0E3B2E] tabular-nums">
              {Number(targetGold || 0) > 0 ? `${formatNumber(targetAchievedPreview, 1)}%` : '—'}
            </span>
          </div>
          <div>
            <label className="block text-xs font-medium text-[#34453E] mb-1">Related Task (Optional)</label>
            <select value={taskId} onChange={(e) => setTaskId(e.target.value)} className={INPUT_CLS}>
              <option value="">None</option>
              {tasks.map((t) => (
                <option key={t.id} value={String(t.id)}>{t.title}</option>
              ))}
            </select>
          </div>
          <div>
            <label className="block text-xs font-medium text-[#34453E] mb-1">Supporting Assay / Doc</label>
            <input type="file" accept="image/png,image/jpeg,application/pdf" onChange={handleDoc} className="block w-full text-xs text-[#54665E] file:mr-2 file:py-2 file:px-3 file:rounded-lg file:border-0 file:bg-[#EEF1EE] file:text-[#0E3B2E] file:font-medium" />
          </div>
          <div>
            <label className="block text-xs font-medium text-[#54665E] mb-1">Event Date (if backdated)</label>
            <input type="date" max={todayISOTZ()} value={eventDate} onChange={(e) => setEventDate(e.target.value)} className={INPUT_CLS} />
          </div>
          {eventDate && eventDate < todayISOTZ() && (
            <div>
              <label className="block text-xs font-medium text-[#B42318] mb-1">Backdate Reason</label>
              <input required value={backdateReason} onChange={(e) => setBackdateReason(e.target.value)} className={INPUT_CLS} />
            </div>
          )}
        </div>
        <div>
          <label className="block text-xs font-medium text-[#34453E] mb-1">Operational Notes</label>
          <textarea rows={2} value={notes} onChange={(e) => setNotes(e.target.value)} placeholder="Smelting, assay lab reference, or recovery observations" className={INPUT_CLS} />
        </div>
        <div className="flex justify-end">
          <button type="submit" disabled={saving} className={BTN_PRIMARY}>
            <Plus className="w-4 h-4" />
            {saving ? 'Saving…' : 'Save Production Record'}
          </button>
        </div>
      </form>
      )}

      {/* Production History Table */}
      {loading ? (
        <LoadingPanel />
      ) : records.length === 0 ? (
        <EmptyState title="No production batches recorded" description="Logged ore processing and doré gold recovery batches appear here." />
      ) : (
        <div className="rounded-xl border border-[#E2E7E3] bg-white overflow-x-auto">
          <table className="w-full text-sm">
            <thead className="bg-[#F6F8F6] text-xs text-[#54665E] border-b border-[#E2E7E3]">
              <tr>
                <th className="text-left px-4 py-3 font-medium">Timestamp (EAT)</th>
                <th className="text-right px-4 py-3 font-medium">Ore Mined / Proc.</th>
                <th className="text-right px-4 py-3 font-medium">Est. / Lab Grade</th>
                <th className="text-right px-4 py-3 font-medium">Gross Doré (‰)</th>
                <th className="text-right px-4 py-3 font-medium">Fine Gold (g)</th>
                <th className="text-right px-4 py-3 font-medium">Target / Achieved</th>
                <th className="text-left px-4 py-3 font-medium">Docs / Notes</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[#ECEFED]">
              {records.map((r) => (
                <tr key={r.id} className="hover:bg-[#FAFBF9]">
                  <td className="px-4 py-3 font-mono text-xs text-[#54665E] whitespace-nowrap">
                    {formatDateTimeTZ(r.productionTimestamp, user.timeFormat)}
                    {r.isBackdated && <span className="block text-[11px] text-[#B42318]">Event: {formatDateTZ(r.eventDate)}</span>}
                  </td>
                  <td className="px-4 py-3 text-right font-mono text-xs tabular-nums whitespace-nowrap">
                    {formatNumber(r.oreMinedValue, 2)} {r.oreMinedUnit} / {formatNumber(r.oreProcessedValue, 2)} {r.oreProcessedUnit}
                  </td>
                  <td className="px-4 py-3 text-right font-mono text-xs tabular-nums whitespace-nowrap">
                    <span className="text-[#54665E]">{r.estimatedGradeGt != null ? `${r.estimatedGradeGt} g/t` : '—'}</span>
                    {' / '}
                    <span className="text-[#0E3B2E] font-semibold">{r.labAssayGradeGt != null ? `${r.labAssayGradeGt} g/t` : '—'}</span>
                  </td>
                  <td className="px-4 py-3 text-right font-mono text-xs tabular-nums whitespace-nowrap">
                    {formatNumber(r.grossDoreWeightGrams, 2)} g ({formatNumber(r.finenessPpt, 1)}‰)
                  </td>
                  <td className="px-4 py-3 text-right font-mono font-bold text-[#7D5D0F] tabular-nums whitespace-nowrap">
                    {formatNumber(r.fineGoldGrams, 3)} g
                  </td>
                  <td className="px-4 py-3 text-right font-mono text-xs tabular-nums whitespace-nowrap">
                    {r.targetGoldGrams > 0 ? (
                      <>
                        <span className="text-[#54665E]">{formatNumber(r.targetGoldGrams, 2)} g</span>
                        <span className="block font-semibold text-[#0E3B2E]">{formatNumber(r.targetAchievementPercent, 1)}%</span>
                      </>
                    ) : (
                      <span className="text-[#8FA098]">—</span>
                    )}
                  </td>
                  <td className="px-4 py-3 text-xs text-[#54665E]">
                    {r.hasDocument && r.supportingDocName && (
                      <button
                        type="button"
                        onClick={() => void openProtectedFile(`/api/gold-production/${r.id}/document`, r.supportingDocName!)}
                        className="inline-flex items-center gap-1 text-[#0E3B2E] font-medium hover:underline mr-2"
                      >
                        <Download className="w-3 h-3" /> {r.supportingDocName}
                      </button>
                    )}
                    {r.operationalNotes && <span className="block">{r.operationalNotes}</span>}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
