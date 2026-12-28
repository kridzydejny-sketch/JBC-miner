import jsPDF from 'jspdf';
import autoTable from 'jspdf-autotable';
import { saveAndShareBlob } from './api.ts';
import {
  formatDateTimeTZ,
  formatDateTZ,
  formatMiningUnitLabel,
  formatNumber,
  formatTZS,
  generateTaskPerformanceReport,
  PROJECT_INFO,
  REPORT_STATUS_LABEL,
  REPORT_TYPE_LABEL,
  TASK_STATUS_META,
  type ReportStatus,
  type ReportType,
  type TaskStatus,
  type TimeFormat,
} from './shared.ts';

export interface ReportPdfInput {
  referenceNumber: string;
  reportType?: string;
  periodStart: string;
  periodEnd: string;
  versionNumber: number;
  status: string;
  generatedAt: string;
  managerComments: string;
  signerFullName: string | null;
  signedAt: string | null;
  signatureDataUrl: string | null;
  timeFormat: TimeFormat;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  snapshot: any;
  approvals?: Array<{
    action: string;
    actorName: string | null;
    note: string | null;
    createdAt: string;
  }>;
  adminComments?: Array<{
    comment: string;
    commentType: string;
    authorName: string | null;
    authorRole: string | null;
    createdAt: string;
  }>;
}

const FOREST: [number, number, number] = [14, 59, 46]; // #0E3B2E
const FOREST_LIGHT: [number, number, number] = [242, 247, 244]; // #F2F7F4
const GOLD: [number, number, number] = [200, 155, 46]; // #C89B2E
const GOLD_DARK: [number, number, number] = [125, 93, 15]; // #7D5D0F
const INK: [number, number, number] = [19, 34, 28];
const MUTED: [number, number, number] = [84, 102, 94];

export function downloadWeeklyReportPdf(input: ReportPdfInput) {
  const doc = new jsPDF({ orientation: 'portrait', unit: 'mm', format: 'a4' });
  const pageWidth = doc.internal.pageSize.getWidth();
  const margin = 14;
  const contentWidth = pageWidth - margin * 2;
  const snap = input.snapshot || {};
  const fin = snap.financial || {};
  const taskBlock = snap.tasks || { counts: {}, allInScope: [] };
  const gold = snap.goldProduction || { currentPeriod: {}, records: [] };
  const mining = snap.miningActivities || { totals: {}, records: [] };

  let y = 0;

  const ensureSpace = (neededMm: number) => {
    if (y + neededMm > 275) {
      doc.addPage();
      y = 18;
    }
  };

  const sectionHeading = (title: string) => {
    ensureSpace(14);
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(11);
    doc.setTextColor(...FOREST);
    doc.text(title, margin, y);
    y += 1.8;
    doc.setDrawColor(...GOLD);
    doc.setLineWidth(0.6);
    doc.line(margin, y, margin + contentWidth, y);
    y += 5;
  };

  // --- CORPORATE HEADER BANNER (Items 1-5) ---
  doc.setFillColor(...FOREST);
  doc.rect(0, 0, pageWidth, 40, 'F');
  doc.setFillColor(...GOLD);
  doc.rect(0, 40, pageWidth, 2, 'F');

  doc.setTextColor(255, 255, 255);
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(22);
  doc.text('JBC MINER', margin, 16);

  doc.setFont('helvetica', 'normal');
  doc.setFontSize(9.5);
  doc.setTextColor(235, 240, 237);
  const reportTypeTitle =
    REPORT_TYPE_LABEL[input.reportType as ReportType] ?? 'Weekly Operational & Financial Report';
  doc.text(`${PROJECT_INFO.activity}  |  ${reportTypeTitle}`, margin, 23);
  doc.text(PROJECT_INFO.location, margin, 29);

  // Right-side reference block
  doc.setTextColor(...GOLD);
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(9);
  doc.text(input.referenceNumber, pageWidth - margin, 14, { align: 'right' });

  doc.setTextColor(255, 255, 255);
  doc.setFont('helvetica', 'normal');
  doc.setFontSize(8.5);
  const statusLabel = REPORT_STATUS_LABEL[input.status as ReportStatus] ?? input.status;
  doc.text(`Status: ${statusLabel} (v${input.versionNumber})`, pageWidth - margin, 20, {
    align: 'right',
  });
  doc.text(
    `Period: ${formatDateTZ(input.periodStart)} – ${formatDateTZ(input.periodEnd)}`,
    pageWidth - margin,
    26,
    { align: 'right' },
  );
  doc.text(
    `Generated: ${formatDateTimeTZ(input.generatedAt, input.timeFormat)} EAT`,
    pageWidth - margin,
    32,
    { align: 'right' },
  );

  y = 50;

  // --- EXECUTIVE SUMMARY (Item 6) ---
  sectionHeading('1. Executive Summary');
  doc.setFont('helvetica', 'normal');
  doc.setFontSize(9);
  doc.setTextColor(...INK);
  const summaryLines = [
    `This report presents the verified financial position, operational task execution, and gold extraction performance for JBC Miner (${PROJECT_INFO.location}) covering ${formatDateTZ(input.periodStart)} to ${formatDateTZ(input.periodEnd)}. All figures are computed directly from saved database records in Tanzania Shillings (TZS) under Africa/Dar_es_Salaam (UTC+3).`,
  ];
  const wrappedExec = doc.splitTextToSize(summaryLines.join(' '), contentWidth);
  doc.text(wrappedExec, margin, y);
  y += wrappedExec.length * 4.2 + 3;

  // KPI strip (Items 7, 9, 11, 12, 13, 15)
  const kpis = [
    { label: 'Total Capital (Cumulative)', value: formatTZS(fin.totalCapital) },
    { label: 'Total Expenses (Period)', value: formatTZS(fin.periodActualExpenses) },
    { label: 'Cash Balance', value: formatTZS(fin.cashBalance) },
    { label: 'Unallocated Funds', value: formatTZS(fin.unallocatedFunds) },
    { label: 'Budget Utilization', value: `${formatNumber(fin.budgetUtilizationPercent, 1)}%` },
    { label: 'Task Achievement', value: `${formatNumber(taskBlock.overallAchievementPercent, 1)}%` },
  ];

  const boxW = (contentWidth - 8) / 3;
  const boxH = 15;
  kpis.forEach((k, idx) => {
    const col = idx % 3;
    const row = Math.floor(idx / 3);
    const bx = margin + col * (boxW + 4);
    const by = y + row * (boxH + 3.5);
    doc.setFillColor(...FOREST_LIGHT);
    doc.setDrawColor(214, 224, 218);
    doc.setLineWidth(0.25);
    doc.roundedRect(bx, by, boxW, boxH, 1.5, 1.5, 'FD');
    doc.setFont('helvetica', 'normal');
    doc.setFontSize(7.5);
    doc.setTextColor(...MUTED);
    doc.text(k.label, bx + 3, by + 5.2);
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(9.5);
    doc.setTextColor(...FOREST);
    doc.text(k.value, bx + 3, by + 11.4, { maxWidth: boxW - 6 });
  });
  y += 38;

  // --- FINANCIAL & CAPITAL SUMMARY (Items 7–13) ---
  sectionHeading('2. Capital & Financial Summary (TZS)');
  autoTable(doc, {
    startY: y,
    margin: { left: margin, right: margin },
    theme: 'grid',
    headStyles: { fillColor: FOREST, textColor: 255, fontSize: 8.5, fontStyle: 'bold' },
    bodyStyles: { fontSize: 8.5, textColor: INK },
    head: [['Financial Metric', 'Scope', 'Amount (TZS / %)']],
    body: [
      ['Opening Capital (Before Period Start)', 'Prior Cumulative Balance', formatTZS(fin.openingCapital)],
      ['Additional Capital Added', 'Selected Period Only', formatTZS(fin.additionalCapital ?? fin.periodCapital)],
      ['Opening Cash Balance', 'Before Period Start', formatTZS(fin.openingCashBalance)],
      ['Total Capital Introduced', 'Cumulative up to Period End', formatTZS(fin.totalCapital)],
      ['Period Actual Expenses', 'Selected Period Only', formatTZS(fin.periodActualExpenses)],
      ['Total Actual Expenses', 'Cumulative Lifetime', formatTZS(fin.totalActualExpenses)],
      ['Remaining Cash Balance (Capital − Expenses)', 'Cumulative Position', formatTZS(fin.cashBalance)],
      ['Total Allocated Task Budgets', 'All Tasks', formatTZS(fin.totalAllocatedBudget)],
      ['Remaining Active Budget Commitments', 'Uncompleted Tasks', formatTZS(fin.remainingActiveBudgetCommitments)],
      ['Unallocated Funds Available', 'Capital − Expenses − Commitments', formatTZS(fin.unallocatedFunds)],
      ['Budget Utilization Rate', 'Actual Expenses ÷ Allocated Budget', `${formatNumber(fin.budgetUtilizationPercent, 2)}%`],
    ],
    columnStyles: { 2: { halign: 'right', fontStyle: 'bold' } },
  });
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  y = (doc as any).lastAutoTable.finalY + 7;

  if (fin.negativeCashFlag || fin.budgetOverrunFlag) {
    ensureSpace(10);
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(8.5);
    doc.setTextColor(180, 35, 24);
    const flags: string[] = [];
    if (fin.negativeCashFlag) flags.push('Negative Cash or Unallocated Funds balance flagged for Admin review.');
    if (fin.budgetOverrunFlag) flags.push('One or more tasks exceeded planned budget allocation.');
    doc.text(`ALERT: ${flags.join(' ')}`, margin, y);
    y += 6;
  }

  // Capital contributions during period
  const periodCaps = Array.isArray(fin.periodCapitalEntries) ? fin.periodCapitalEntries : [];
  ensureSpace(16);
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(9.5);
  doc.setTextColor(...GOLD_DARK);
  doc.text('Capital Contributions During Reporting Period', margin, y);
  y += 3;
  if (periodCaps.length > 0) {
    autoTable(doc, {
      startY: y,
      margin: { left: margin, right: margin },
      theme: 'striped',
      headStyles: { fillColor: FOREST, textColor: 255, fontSize: 8 },
      bodyStyles: { fontSize: 8, textColor: INK },
      head: [['Date', 'Description', 'Source / Ref', 'Admin Account', 'Amount (TZS)']],
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      body: periodCaps.map((c: any) => [
        formatDateTZ(c.contributionDate),
        c.description + (c.isBackdated ? ' [Backdated]' : ''),
        [c.source, c.referenceNumber].filter(Boolean).join(' · ') || '—',
        c.recordedByName || 'Admin',
        formatTZS(c.amountTzs),
      ]),
      columnStyles: { 4: { halign: 'right' } },
    });
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    y = (doc as any).lastAutoTable.finalY + 6;
  } else {
    doc.setFont('helvetica', 'italic');
    doc.setFontSize(8.2);
    doc.setTextColor(...MUTED);
    doc.text('No new capital contributions were recorded during this reporting period.', margin, y + 3);
    y += 9;
  }

  // Expense breakdown by category (Item 10)
  sectionHeading('3. Expense Breakdown');
  const byCat = Array.isArray(fin.expensesByCategory) ? fin.expensesByCategory : [];
  if (byCat.length > 0) {
    autoTable(doc, {
      startY: y,
      margin: { left: margin, right: margin },
      theme: 'striped',
      headStyles: { fillColor: FOREST, textColor: 255, fontSize: 8 },
      bodyStyles: { fontSize: 8, textColor: INK },
      head: [['Expense Category', 'Transactions', 'Amount (TZS)']],
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      body: byCat.map((c: any) => [c.categoryName, String(c.count), formatTZS(c.amount)]),
      columnStyles: { 1: { halign: 'center' }, 2: { halign: 'right', fontStyle: 'bold' } },
    });
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    y = (doc as any).lastAutoTable.finalY + 6;
  } else {
    doc.setFont('helvetica', 'italic');
    doc.setFontSize(8.2);
    doc.setTextColor(...MUTED);
    doc.text('No expense records found within the selected reporting period.', margin, y + 2);
    y += 8;
  }

  // Expense by task
  const byTask = (Array.isArray(fin.expensesByTask) ? fin.expensesByTask : []).filter(
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    (t: any) => t.plannedBudget > 0 || t.actualSpent !== 0,
  );
  if (byTask.length > 0) {
    ensureSpace(18);
    autoTable(doc, {
      startY: y,
      margin: { left: margin, right: margin },
      theme: 'grid',
      headStyles: { fillColor: FOREST, textColor: 255, fontSize: 7.8 },
      bodyStyles: { fontSize: 7.8, textColor: INK },
      head: [['Task Budget vs Actual', 'Allocated (TZS)', 'Actual Spent (TZS)', 'Remaining (TZS)']],
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      body: byTask.map((t: any) => [
        t.taskTitle + (t.overrun ? ' [OVERRUN]' : ''),
        formatTZS(t.plannedBudget),
        formatTZS(t.actualSpent),
        formatTZS(t.remainingBudget),
      ]),
      columnStyles: { 1: { halign: 'right' }, 2: { halign: 'right' }, 3: { halign: 'right' } },
    });
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    y = (doc as any).lastAutoTable.finalY + 7;
  }

  // --- TASK PERFORMANCE (Items 14–17) ---
  sectionHeading('4. Task Performance & Overdue Summary');
  const tc = taskBlock.counts || {};
  doc.setFont('helvetica', 'normal');
  doc.setFontSize(8.5);
  doc.setTextColor(...INK);
  doc.text(
    `Total in Scope: ${tc.total ?? 0}  |  Completed: ${tc.completed ?? 0}  |  Almost Completed: ${tc.almostCompleted ?? 0}  |  In Progress: ${tc.inProgress ?? 0}  |  Pending: ${tc.pending ?? 0}  |  Overdue: ${tc.overdue ?? 0}`,
    margin,
    y,
  );
  y += 4.5;
  doc.setFont('helvetica', 'bold');
  doc.setTextColor(...FOREST);
  doc.text(
    `Overall Achievement: ${formatNumber(taskBlock.overallAchievementPercent ?? 0, 2)}%`,
    margin,
    y,
  );
  y += 4;
  doc.setFont('helvetica', 'normal');
  doc.setFontSize(7.6);
  doc.setTextColor(...MUTED);
  const methodWrapped = doc.splitTextToSize(
    `Methodology: ${taskBlock.achievementMethod || 'Average of recorded task progress percentages.'}`,
    contentWidth,
  );
  doc.text(methodWrapped, margin, y);
  y += methodWrapped.length * 3.5 + 3;

  const allTasks = Array.isArray(taskBlock.allInScope) ? taskBlock.allInScope : [];
  if (allTasks.length > 0) {
    autoTable(doc, {
      startY: y,
      margin: { left: margin, right: margin },
      theme: 'striped',
      headStyles: { fillColor: FOREST, textColor: 255, fontSize: 6.8 },
      bodyStyles: { fontSize: 6.8, textColor: INK },
      head: [
        [
          'Task Name',
          'Qty Completed',
          'Unit',
          'Progress %',
          'Allocated (TZS)',
          'Actual Exp. (TZS)',
          'Remaining (TZS)',
          'Status',
        ],
      ],
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      body: allTasks.map((t: any) => {
        const meta = TASK_STATUS_META[t.status as TaskStatus] ?? TASK_STATUS_META.pending;
        const pr = t.performanceReport ?? generateTaskPerformanceReport(t);
        const qtyStr =
          pr.targetQuantity !== null
            ? `${formatNumber(pr.actualAchievedQuantity, 2)} / ${formatNumber(pr.targetQuantity, 2)}`
            : 'No target';
        const unitStr = pr.targetQuantity !== null ? pr.unitDisplay : '—';
        const pctStr =
          pr.achievementPercent !== null ? `${formatNumber(pr.achievementPercent, 1)}%` : '—';
        return [
          `TASK-${t.id}: ${t.title}${t.isCarryOver ? ' (Carry-over)' : ''}`,
          qtyStr,
          unitStr,
          pctStr,
          formatTZS(t.plannedBudgetTzs),
          formatTZS(t.actualSpentTzs),
          formatTZS(t.remainingBudgetTzs),
          pr.targetStatus === 'no_target' ? meta.label : pr.targetStatusLabel,
        ];
      }),
      columnStyles: {
        1: { halign: 'right' },
        3: { halign: 'right', fontStyle: 'bold' },
        4: { halign: 'right' },
        5: { halign: 'right' },
        6: { halign: 'right' },
      },
    });
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    y = (doc as any).lastAutoTable.finalY + 6;

    // Individual Task Target Achievement Reports (written explanations + numbers)
    ensureSpace(14);
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(9.5);
    doc.setTextColor(...GOLD_DARK);
    doc.text('Individual Task Target Achievement Reports', margin, y);
    y += 4;

    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    for (const t of allTasks as any[]) {
      const pr = t.performanceReport ?? generateTaskPerformanceReport(t);
      const headerText = `TASK-${t.id}: ${t.title}  |  ${pr.targetStatusLabel}${pr.achievementPercent !== null ? ` (${formatNumber(pr.achievementPercent, 1)}%)` : ''}`;
      const metricsText =
        pr.targetQuantity !== null
          ? `Target: ${formatNumber(pr.targetQuantity, 3)} ${pr.unitDisplay}   |   Achieved: ${formatNumber(pr.actualAchievedQuantity, 3)} ${pr.unitDisplay}   |   ${pr.exceededQuantity > 0 ? `Exceeded by: ${formatNumber(pr.exceededQuantity, 3)} ${pr.unitDisplay}` : `Remaining: ${formatNumber(pr.remainingQuantity ?? 0, 3)} ${pr.unitDisplay}`}`
          : `Measurement Unit: ${pr.unitDisplay}   |   No quantity target set`;
      const wrappedReport = doc.splitTextToSize(pr.writtenReport, contentWidth - 8);
      const cardH = 14 + wrappedReport.length * 3.8;
      ensureSpace(cardH + 3);

      doc.setFillColor(...FOREST_LIGHT);
      doc.setDrawColor(210, 222, 215);
      doc.setLineWidth(0.25);
      doc.roundedRect(margin, y, contentWidth, cardH, 1.2, 1.2, 'FD');

      doc.setFont('helvetica', 'bold');
      doc.setFontSize(8.2);
      doc.setTextColor(...FOREST);
      doc.text(headerText, margin + 4, y + 5);

      doc.setFont('helvetica', 'normal');
      doc.setFontSize(7.4);
      doc.setTextColor(...MUTED);
      doc.text(metricsText, margin + 4, y + 9.2);

      doc.setFont('helvetica', 'normal');
      doc.setFontSize(8);
      doc.setTextColor(...INK);
      doc.text(wrappedReport, margin + 4, y + 13.8);
      y += cardH + 3;
    }
    y += 4;
  } else {
    doc.setFont('helvetica', 'italic');
    doc.setFontSize(8.2);
    doc.setTextColor(...MUTED);
    doc.text('No tasks recorded within or carried into this reporting period.', margin, y + 2);
    y += 8;
  }

  // --- GOLD PRODUCTION SUMMARY (Item 18) ---
  sectionHeading('5. Gold Production Summary');
  const gp = gold.currentPeriod || {};
  const prevGp = gold.previousPeriod;
  autoTable(doc, {
    startY: y,
    margin: { left: margin, right: margin },
    theme: 'grid',
    headStyles: { fillColor: FOREST, textColor: 255, fontSize: 8.2 },
    bodyStyles: { fontSize: 8.2, textColor: INK },
    head: [['Gold Production Metric', 'Reporting Period', 'Prior Period Comparison']],
    body: [
      ['Ore Mined (kg)', `${formatNumber(gp.oreMinedKg, 2)} kg`, prevGp ? `${formatNumber(prevGp.oreMinedKg, 2)} kg` : 'No prior data'],
      ['Ore Processed (kg)', `${formatNumber(gp.oreProcessedKg, 2)} kg`, prevGp ? `${formatNumber(prevGp.oreProcessedKg, 2)} kg` : 'No prior data'],
      ['Avg. Estimated Grade (g/t)', gp.avgEstimatedGradeGt != null ? `${formatNumber(gp.avgEstimatedGradeGt, 3)} g/t` : '—', prevGp?.avgEstimatedGradeGt != null ? `${formatNumber(prevGp.avgEstimatedGradeGt, 3)} g/t` : '—'],
      ['Avg. Laboratory Assay Grade (g/t)', gp.avgLabAssayGradeGt != null ? `${formatNumber(gp.avgLabAssayGradeGt, 3)} g/t` : '—', prevGp?.avgLabAssayGradeGt != null ? `${formatNumber(prevGp.avgLabAssayGradeGt, 3)} g/t` : '—'],
      ['Recovered Gold (g)', `${formatNumber(gp.recoveredGoldGrams, 3)} g`, prevGp ? `${formatNumber(prevGp.recoveredGoldGrams, 3)} g` : 'No prior data'],
      ['Gross Doré Weight (g)', `${formatNumber(gp.grossDoreWeightGrams, 3)} g`, prevGp ? `${formatNumber(prevGp.grossDoreWeightGrams, 3)} g` : 'No prior data'],
      ['Fine Gold (Gross × Fineness ÷ 1000)', `${formatNumber(gp.fineGoldGrams, 3)} g`, prevGp ? `${formatNumber(prevGp.fineGoldGrams, 3)} g` : 'No prior data'],
      ['Production Target (g)', `${formatNumber(gp.targetGoldGrams ?? 0, 3)} g`, prevGp ? `${formatNumber(prevGp.targetGoldGrams ?? 0, 3)} g` : 'No prior data'],
      ['Target Achievement (%)', gp.targetGoldGrams > 0 ? `${formatNumber(gp.targetAchievementPercent ?? 0, 2)}%` : 'No target set', prevGp?.targetGoldGrams > 0 ? `${formatNumber(prevGp.targetAchievementPercent ?? 0, 2)}%` : '—'],
    ],
    columnStyles: { 1: { halign: 'right', fontStyle: 'bold' }, 2: { halign: 'right' } },
  });
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  y = (doc as any).lastAutoTable.finalY + 7;

  // --- SYNCHRONIZED TASK PRODUCTION TARGETS VS ACTUAL (SEPARATE UNITS) ---
  const taskSync = snap.taskProductionSync || null;
  if (taskSync && Array.isArray(taskSync.categorySummaries)) {
    ensureSpace(24);
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(9.5);
    doc.setTextColor(...GOLD_DARK);
    doc.text('Synchronized Task Targets & Production Achievement (Separate Units)', margin, y);
    y += 3;
    autoTable(doc, {
      startY: y,
      margin: { left: margin, right: margin },
      theme: 'grid',
      headStyles: { fillColor: FOREST, textColor: 255, fontSize: 7.8 },
      bodyStyles: { fontSize: 7.8, textColor: INK },
      head: [
        [
          'Task Category',
          'Unit',
          'Tasks',
          'Assigned Target',
          'Actual Completed',
          'Achievement %',
          'Remaining / Over',
        ],
      ],
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      body: taskSync.categorySummaries.map((s: any) => {
        const dec = s.measurementUnit === 'GRAMS' ? 3 : 2;
        const remText =
          s.totalExceededQuantity > 0
            ? `+${formatNumber(s.totalExceededQuantity, dec)} over`
            : formatNumber(s.totalRemainingQuantity ?? 0, dec);
        return [
          s.taskType,
          s.unitDisplay,
          String(s.taskCount ?? 0),
          formatNumber(s.totalAssignedTarget ?? 0, dec),
          formatNumber(s.totalActualCompleted ?? 0, dec),
          s.achievementPercent !== null ? `${formatNumber(s.achievementPercent, 1)}%` : '—',
          remText,
        ];
      }),
      columnStyles: {
        2: { halign: 'center' },
        3: { halign: 'right' },
        4: { halign: 'right', fontStyle: 'bold' },
        5: { halign: 'right', fontStyle: 'bold' },
        6: { halign: 'right' },
      },
    });
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    y = (doc as any).lastAutoTable.finalY + 5;

    const syncedRows = Array.isArray(taskSync.tasks)
      ? // eslint-disable-next-line @typescript-eslint/no-explicit-any
        taskSync.tasks.filter((t: any) => t.isMiningTask)
      : [];
    if (syncedRows.length > 0) {
      ensureSpace(16);
      autoTable(doc, {
        startY: y,
        margin: { left: margin, right: margin },
        theme: 'striped',
        headStyles: { fillColor: FOREST, textColor: 255, fontSize: 7.2 },
        bodyStyles: { fontSize: 7.2, textColor: INK },
        head: [
          [
            'Task ID',
            'Task Category',
            'Assigned Target',
            'Actual Completed',
            'Unit',
            'Achievement %',
            'Remaining',
            'Status',
          ],
        ],
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        body: syncedRows.map((t: any) => {
          const dec = String(t.measurementUnit || '').toUpperCase() === 'GRAMS' ? 3 : 2;
          const remStr =
            t.assignedTarget === null
              ? '—'
              : t.exceededQuantity > 0
                ? `+${formatNumber(t.exceededQuantity, dec)} over`
                : formatNumber(t.remainingQuantity ?? 0, dec);
          return [
            `TASK-${t.taskId}`,
            `${t.category}${t.isCarryOver ? ' (Carry-over)' : ''}`,
            t.assignedTarget !== null ? formatNumber(t.assignedTarget, dec) : 'No target',
            t.useMilestoneMode ? 'Milestone' : formatNumber(t.actualCompletedQuantity ?? 0, dec),
            t.unitDisplay,
            t.achievementPercent !== null ? `${formatNumber(t.achievementPercent, 1)}%` : '—',
            remStr,
            t.targetStatusLabel || t.taskStatus,
          ];
        }),
        columnStyles: {
          2: { halign: 'right' },
          3: { halign: 'right', fontStyle: 'bold' },
          5: { halign: 'right', fontStyle: 'bold' },
          6: { halign: 'right' },
        },
      });
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      y = (doc as any).lastAutoTable.finalY + 6;
    }
  }

  // --- TASK-SPECIFIC MINING ACTIVITIES (SEPARATE MEASUREMENT UNITS) ---
  const mTotals = mining.totals || {};
  const mRecords = Array.isArray(mining.records) ? mining.records : [];
  ensureSpace(24);
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(9.5);
  doc.setTextColor(...GOLD_DARK);
  doc.text('Task-Specific Mining Production Summary (Separate Units — Never Combined)', margin, y);
  y += 3;
  autoTable(doc, {
    startY: y,
    margin: { left: margin, right: margin },
    theme: 'grid',
    headStyles: { fillColor: FOREST, textColor: 255, fontSize: 8 },
    bodyStyles: { fontSize: 8, textColor: INK },
    head: [['Mining Activity', 'Measurement Unit', 'Total Completed (Period)']],
    body: [
      ['KUSHUSHA MAWE (Stone Unloading — Viroba)', 'VIROBA', formatNumber(mTotals.unloadedViroba ?? 0, 2)],
      ['KUSHUSHA MAWE (Stone Unloading — Vindoo)', 'VINDOO', formatNumber(mTotals.unloadedVindoo ?? 0, 2)],
      ['KUSAGA MAWE (Stone Crushing)', 'VIROBA', formatNumber(mTotals.crushedViroba ?? 0, 2)],
      ['KUOSHA MCHANGA (Sand Washing)', 'VIROBA', formatNumber(mTotals.washedViroba ?? 0, 2)],
      ['KUKAMATISHA (Gold Recovery)', 'GRAMS (g)', `${formatNumber(mTotals.goldRecoveredGrams ?? 0, 3)} g`],
    ],
    columnStyles: { 2: { halign: 'right', fontStyle: 'bold' } },
  });
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  y = (doc as any).lastAutoTable.finalY + 6;

  if (mRecords.length > 0) {
    ensureSpace(16);
    autoTable(doc, {
      startY: y,
      margin: { left: margin, right: margin },
      theme: 'striped',
      headStyles: { fillColor: FOREST, textColor: 255, fontSize: 7.4 },
      bodyStyles: { fontSize: 7.4, textColor: INK },
      head: [['Date & Time (EAT)', 'Task Type', 'Quantity', 'Unit', 'Related Task', 'Manager']],
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      body: mRecords.map((r: any) => [
        formatDateTimeTZ(r.recordedAt, input.timeFormat),
        r.taskType,
        formatNumber(r.quantity, r.measurementUnit === 'GRAMS' ? 3 : 2),
        formatMiningUnitLabel(r.measurementUnit),
        r.taskId ? `TASK-${r.taskId}${r.taskTitle ? `: ${r.taskTitle}` : ''}` : '—',
        r.recordedByName || 'Manager',
      ]),
      columnStyles: { 2: { halign: 'right', fontStyle: 'bold' } },
    });
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    y = (doc as any).lastAutoTable.finalY + 7;
  }

  // --- MANAGER COMMENTS & OPERATIONAL CHALLENGES (Items 19–20) ---
  sectionHeading('6. Manager Comments & Operational Challenges');
  ensureSpace(16);
  const commentText =
    input.managerComments && input.managerComments.trim().length > 0
      ? input.managerComments.trim()
      : 'Manager Comment: Null';
  doc.setFillColor(250, 249, 244);
  doc.setDrawColor(...GOLD);
  doc.setLineWidth(0.3);
  const wrappedComments = doc.splitTextToSize(commentText, contentWidth - 8);
  const boxHeight = Math.max(14, wrappedComments.length * 4.5 + 8);
  doc.roundedRect(margin, y, contentWidth, boxHeight, 1.5, 1.5, 'FD');
  doc.setFont('helvetica', commentText === 'Manager Comment: Null' ? 'italic' : 'normal');
  doc.setFontSize(8.8);
  doc.setTextColor(...INK);
  doc.text(wrappedComments, margin + 4, y + 6.5);
  y += boxHeight + 8;

  // --- DIGITAL SIGNATURE BLOCK (Items 21–23) ---
  sectionHeading('7. Authentication & Manager Digital Signature');
  ensureSpace(38);
  doc.setDrawColor(210, 218, 213);
  doc.setFillColor(255, 255, 255);
  doc.roundedRect(margin, y, contentWidth, 32, 1.5, 1.5, 'FD');

  if (input.signatureDataUrl) {
    try {
      const lowerSig = input.signatureDataUrl.toLowerCase();
      const fmt =
        lowerSig.startsWith('data:image/jpeg') || lowerSig.startsWith('data:image/jpg')
          ? 'JPEG'
          : 'PNG';
      doc.addImage(input.signatureDataUrl, fmt, margin + 6, y + 4, 58, 18, undefined, 'FAST');
    } catch {
      doc.setFont('helvetica', 'italic');
      doc.setFontSize(8);
      doc.text('[Signature image preserved in database]', margin + 6, y + 14);
    }
  } else {
    doc.setFont('helvetica', 'italic');
    doc.setFontSize(8.2);
    doc.setTextColor(...MUTED);
    doc.text('Pending Manager signature upon formal submission', margin + 6, y + 14);
  }

  doc.setDrawColor(...FOREST);
  doc.setLineWidth(0.3);
  doc.line(margin + 6, y + 24, margin + 70, y + 24);
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(8);
  doc.setTextColor(...INK);
  doc.text('Authorized Business Manager Signature', margin + 6, y + 28.5);

  // Signer metadata on right
  const rightCol = margin + 84;
  const maxRightValW = pageWidth - margin - (rightCol + 32);
  doc.setFont('helvetica', 'normal');
  doc.setFontSize(8.2);
  doc.setTextColor(...MUTED);
  doc.text('Registered Name:', rightCol, y + 9);
  doc.text('Signed Timestamp:', rightCol, y + 15.5);
  doc.text('Reporting Period:', rightCol, y + 22);
  doc.text('Report Status:', rightCol, y + 28.5);

  doc.setFont('helvetica', 'bold');
  doc.setTextColor(...INK);
  doc.text(input.signerFullName || 'Not yet signed', rightCol + 32, y + 9, { maxWidth: maxRightValW });
  doc.text(
    input.signedAt ? `${formatDateTimeTZ(input.signedAt, input.timeFormat)} EAT` : '—',
    rightCol + 32,
    y + 15.5,
    { maxWidth: maxRightValW },
  );
  doc.text(
    `${formatDateTZ(input.periodStart)} – ${formatDateTZ(input.periodEnd)}`,
    rightCol + 32,
    y + 22,
    { maxWidth: maxRightValW },
  );
  doc.text(statusLabel, rightCol + 32, y + 28.5, { maxWidth: maxRightValW });
  y += 38;

  // --- ADMIN & MANAGER REVIEW COMMENTS (Thread) ---
  if (input.adminComments && input.adminComments.length > 0) {
    sectionHeading('8. Review Comments & Feedback Thread');
    autoTable(doc, {
      startY: y,
      margin: { left: margin, right: margin },
      theme: 'striped',
      headStyles: { fillColor: FOREST, textColor: 255, fontSize: 7.8 },
      bodyStyles: { fontSize: 7.8, textColor: INK },
      head: [['Timestamp (EAT)', 'Author', 'Type', 'Comment']],
      body: input.adminComments.map((c) => [
        formatDateTimeTZ(c.createdAt, input.timeFormat),
        `${c.authorName || 'User'}${c.authorRole ? ` (${c.authorRole})` : ''}`,
        c.commentType.replace(/_/g, ' ').toUpperCase(),
        c.comment,
      ]),
    });
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    y = (doc as any).lastAutoTable.finalY + 7;
  }

  // --- REPORT STATUS & APPROVAL HISTORY (Item 24) ---
  if (input.approvals && input.approvals.length > 0) {
    const historyNum = input.adminComments && input.adminComments.length > 0 ? '9' : '8';
    sectionHeading(`${historyNum}. Approval & Revision History`);
    autoTable(doc, {
      startY: y,
      margin: { left: margin, right: margin },
      theme: 'striped',
      headStyles: { fillColor: FOREST, textColor: 255, fontSize: 7.8 },
      bodyStyles: { fontSize: 7.8, textColor: INK },
      head: [['Timestamp (EAT)', 'Action', 'Actor', 'Note']],
      body: input.approvals.map((a) => [
        formatDateTimeTZ(a.createdAt, input.timeFormat),
        a.action.replace(/_/g, ' ').toUpperCase(),
        a.actorName || 'User',
        a.note || '—',
      ]),
    });
  }

  // Page footers
  const pageCount = doc.getNumberOfPages();
  for (let i = 1; i <= pageCount; i++) {
    doc.setPage(i);
    doc.setDrawColor(220, 226, 222);
    doc.setLineWidth(0.2);
    doc.line(margin, 286, pageWidth - margin, 286);
    doc.setFont('helvetica', 'normal');
    doc.setFontSize(7.5);
    doc.setTextColor(...MUTED);
    doc.text(
      `JBC Miner — ${PROJECT_INFO.location}  ·  ${input.referenceNumber}  ·  Confidential Management Report`,
      margin,
      291,
    );
    doc.text(`Page ${i} of ${pageCount}`, pageWidth - margin, 291, { align: 'right' });
  }

  const fileName = `${input.referenceNumber}-v${input.versionNumber}.pdf`;
  try {
    const blob = doc.output('blob');
    void saveAndShareBlob(blob, fileName, `Save or share ${fileName}`);
  } catch {
    doc.save(fileName);
  }
}
