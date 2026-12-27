import {
  boolean,
  index,
  integer,
  jsonb,
  numeric,
  pgTable,
  serial,
  text,
  timestamp,
  uniqueIndex,
} from 'drizzle-orm/pg-core';
import { sql } from 'drizzle-orm';

// 1. Users
export const users = pgTable(
  'users',
  {
    id: serial('id').primaryKey(),
    uid: text('uid').unique(),
    email: text('email').notNull().unique(),
    passwordHash: text('password_hash'),
    passwordSalt: text('password_salt'),
    role: text('role').notNull().default('manager'), // 'admin' | 'manager'
    isActive: boolean('is_active').notNull().default(true),
    setupCompleted: boolean('setup_completed').notNull().default(false),
    inviteCodeHash: text('invite_code_hash'),
    inviteExpiresAt: timestamp('invite_expires_at', { withTimezone: true }),
    lastLoginAt: timestamp('last_login_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    index('idx_users_role').on(table.role),
    index('idx_users_active').on(table.isActive),
  ],
);

// 2. User Profiles
export const userProfiles = pgTable('user_profiles', {
  id: serial('id').primaryKey(),
  userId: integer('user_id')
    .references(() => users.id, { onDelete: 'cascade' })
    .notNull()
    .unique(),
  fullName: text('full_name').notNull(),
  phone: text('phone').default(''),
  jobTitle: text('job_title').default(''),
  timeFormat: text('time_format').notNull().default('24h'), // '24h' | '12h'
  timezone: text('timezone').notNull().default('Africa/Dar_es_Salaam'),
  updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
});

// 3. Manager Signatures (preserves historical signatures)
export const managerSignatures = pgTable(
  'manager_signatures',
  {
    id: serial('id').primaryKey(),
    userId: integer('user_id')
      .references(() => users.id, { onDelete: 'restrict' })
      .notNull(),
    signatureDataUrl: text('signature_data_url').notNull(),
    method: text('method').notNull(), // 'drawn' | 'uploaded'
    isActive: boolean('is_active').notNull().default(true),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
    supersededAt: timestamp('superseded_at', { withTimezone: true }),
  },
  (table) => [
    index('idx_signatures_user_active').on(table.userId, table.isActive),
  ],
);

// 4. Capital Contributions (Admin only)
export const capitalContributions = pgTable(
  'capital_contributions',
  {
    id: serial('id').primaryKey(),
    amountTzs: numeric('amount_tzs', { precision: 18, scale: 2 }).notNull(),
    contributionDate: text('contribution_date').notNull(), // YYYY-MM-DD
    description: text('description').notNull(),
    source: text('source').default(''),
    referenceNumber: text('reference_number').default(''),
    isBackdated: boolean('is_backdated').notNull().default(false),
    backdateReason: text('backdate_reason'),
    authorizedBy: integer('authorized_by').references(() => users.id, { onDelete: 'restrict' }),
    recordedBy: integer('recorded_by')
      .references(() => users.id, { onDelete: 'restrict' })
      .notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    index('idx_capital_date').on(table.contributionDate),
    index('idx_capital_created').on(table.createdAt),
  ],
);

// 5. Tasks
export const tasks = pgTable(
  'tasks',
  {
    id: serial('id').primaryKey(),
    title: text('title').notNull(),
    category: text('category').notNull(),
    isCustomCategory: boolean('is_custom_category').notNull().default(false),
    description: text('description').default(''),
    targetQuantity: numeric('target_quantity', { precision: 14, scale: 3 }),
    measurementUnit: text('measurement_unit').default(''),
    actualCompletedQuantity: numeric('actual_completed_quantity', { precision: 14, scale: 3 })
      .notNull()
      .default('0'),
    useMilestoneMode: boolean('use_milestone_mode').notNull().default(false),
    progressPercent: numeric('progress_percent', { precision: 5, scale: 2 })
      .notNull()
      .default('0'),
    plannedBudgetTzs: numeric('planned_budget_tzs', { precision: 18, scale: 2 })
      .notNull()
      .default('0'),
    deadline: timestamp('deadline', { withTimezone: true }).notNull(),
    status: text('status').notNull().default('pending'), // 'pending' | 'in_progress' | 'almost_completed' | 'completed' | 'overdue'
    operationalNotes: text('operational_notes').default(''),
    assignedAt: timestamp('assigned_at', { withTimezone: true }).defaultNow().notNull(),
    completedAt: timestamp('completed_at', { withTimezone: true }),
    reopenedCount: integer('reopened_count').notNull().default(0),
    lastUpdatedAt: timestamp('last_updated_at', { withTimezone: true }).defaultNow().notNull(),
    createdBy: integer('created_by')
      .references(() => users.id, { onDelete: 'restrict' })
      .notNull(),
    isBackdated: boolean('is_backdated').notNull().default(false),
    eventDate: text('event_date'),
    backdateReason: text('backdate_reason'),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    index('idx_tasks_status').on(table.status),
    index('idx_tasks_deadline').on(table.deadline),
    index('idx_tasks_category').on(table.category),
    index('idx_tasks_created').on(table.createdAt),
  ],
);

// 6. Task Assignments
export const taskAssignments = pgTable(
  'task_assignments',
  {
    id: serial('id').primaryKey(),
    taskId: integer('task_id')
      .references(() => tasks.id, { onDelete: 'cascade' })
      .notNull(),
    assigneeUserId: integer('assignee_user_id').references(() => users.id, {
      onDelete: 'set null',
    }),
    teamOrWorkerName: text('team_or_worker_name').notNull(),
    assignedBy: integer('assigned_by')
      .references(() => users.id, { onDelete: 'restrict' })
      .notNull(),
    assignedAt: timestamp('assigned_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [index('idx_task_assignments_task').on(table.taskId)],
);

// 7. Task Progress Updates (immutable history)
export const taskProgressUpdates = pgTable(
  'task_progress_updates',
  {
    id: serial('id').primaryKey(),
    taskId: integer('task_id')
      .references(() => tasks.id, { onDelete: 'cascade' })
      .notNull(),
    previousQuantity: numeric('previous_quantity', { precision: 14, scale: 3 }),
    newQuantity: numeric('new_quantity', { precision: 14, scale: 3 }),
    previousPercent: numeric('previous_percent', { precision: 5, scale: 2 }).notNull(),
    newPercent: numeric('new_percent', { precision: 5, scale: 2 }).notNull(),
    previousStatus: text('previous_status').notNull(),
    newStatus: text('new_status').notNull(),
    milestoneNote: text('milestone_note').default(''),
    action: text('action').notNull().default('progress_update'), // 'created' | 'progress_update' | 'completed' | 'reopened'
    updatedBy: integer('updated_by')
      .references(() => users.id, { onDelete: 'restrict' })
      .notNull(),
    isBackdated: boolean('is_backdated').notNull().default(false),
    eventDate: text('event_date'),
    backdateReason: text('backdate_reason'),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    index('idx_task_progress_task').on(table.taskId),
    index('idx_task_progress_created').on(table.createdAt),
  ],
);

// 8. Expense Categories
export const expenseCategories = pgTable('expense_categories', {
  id: serial('id').primaryKey(),
  name: text('name').notNull().unique(),
  isDefault: boolean('is_default').notNull().default(false),
  createdBy: integer('created_by').references(() => users.id, { onDelete: 'set null' }),
  createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
});

// 9. Expense Records (append-only auditable ledger)
export const expenseRecords = pgTable(
  'expense_records',
  {
    id: serial('id').primaryKey(),
    categoryId: integer('category_id')
      .references(() => expenseCategories.id, { onDelete: 'restrict' })
      .notNull(),
    categoryName: text('category_name').notNull(),
    amountTzs: numeric('amount_tzs', { precision: 18, scale: 2 }).notNull(),
    description: text('description').notNull(),
    payee: text('payee').notNull(),
    taskId: integer('task_id').references(() => tasks.id, { onDelete: 'set null' }),
    reviewStatus: text('review_status').notNull().default('pending_review'), // 'pending_review' | 'approved' | 'flagged' | 'disputed' | 'corrected'
    reviewNote: text('review_note'),
    reviewedBy: integer('reviewed_by').references(() => users.id, { onDelete: 'set null' }),
    reviewedAt: timestamp('reviewed_at', { withTimezone: true }),
    parentExpenseId: integer('parent_expense_id'),
    entryType: text('entry_type').notNull().default('expense'), // 'expense' | 'adjustment' | 'reversal' | 'budget_allocation'
    recordedBy: integer('recorded_by')
      .references(() => users.id, { onDelete: 'restrict' })
      .notNull(),
    isBackdated: boolean('is_backdated').notNull().default(false),
    eventDate: text('event_date'),
    backdateReason: text('backdate_reason'),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    index('idx_expenses_category').on(table.categoryId),
    index('idx_expenses_task').on(table.taskId),
    index('idx_expenses_created').on(table.createdAt),
    index('idx_expenses_status').on(table.reviewStatus),
    uniqueIndex('uq_expense_task_cost_task')
      .on(table.taskId)
      .where(
        sql`${table.categoryName} = 'Task Cost' AND ${table.entryType} = 'expense' AND ${table.taskId} IS NOT NULL`,
      ),
  ],
);

// 10. Expense Receipts (stored in PostgreSQL for Cloud Run durability)
export const expenseReceipts = pgTable(
  'expense_receipts',
  {
    id: serial('id').primaryKey(),
    expenseId: integer('expense_id')
      .references(() => expenseRecords.id, { onDelete: 'cascade' })
      .notNull(),
    fileName: text('file_name').notNull(),
    mimeType: text('mime_type').notNull(),
    fileSize: integer('file_size').notNull(),
    contentBase64: text('content_base64').notNull(),
    uploadedBy: integer('uploaded_by')
      .references(() => users.id, { onDelete: 'restrict' })
      .notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [index('idx_receipts_expense').on(table.expenseId)],
);

// 11. Gold Production
export const goldProduction = pgTable(
  'gold_production',
  {
    id: serial('id').primaryKey(),
    oreMinedValue: numeric('ore_mined_value', { precision: 14, scale: 3 }).notNull().default('0'),
    oreMinedUnit: text('ore_mined_unit').notNull().default('tonnes'), // 'kg' | 'tonnes'
    oreProcessedValue: numeric('ore_processed_value', { precision: 14, scale: 3 })
      .notNull()
      .default('0'),
    oreProcessedUnit: text('ore_processed_unit').notNull().default('tonnes'), // 'kg' | 'tonnes'
    estimatedGradeGt: numeric('estimated_grade_gt', { precision: 10, scale: 3 }),
    labAssayGradeGt: numeric('lab_assay_grade_gt', { precision: 10, scale: 3 }),
    recoveredGoldGrams: numeric('recovered_gold_grams', { precision: 14, scale: 3 })
      .notNull()
      .default('0'),
    grossDoreWeightGrams: numeric('gross_dore_weight_grams', { precision: 14, scale: 3 })
      .notNull()
      .default('0'),
    finenessPpt: numeric('fineness_ppt', { precision: 6, scale: 2 }).notNull().default('0'),
    fineGoldGrams: numeric('fine_gold_grams', { precision: 14, scale: 3 }).notNull().default('0'),
    targetGoldGrams: numeric('target_gold_grams', { precision: 14, scale: 3 }).notNull().default('0'),
    targetAchievementPercent: numeric('target_achievement_percent', { precision: 7, scale: 2 })
      .notNull()
      .default('0'),
    taskId: integer('task_id').references(() => tasks.id, { onDelete: 'set null' }),
    supportingDocName: text('supporting_doc_name'),
    supportingDocMime: text('supporting_doc_mime'),
    supportingDocBase64: text('supporting_doc_base64'),
    operationalNotes: text('operational_notes').default(''),
    productionTimestamp: timestamp('production_timestamp', { withTimezone: true })
      .defaultNow()
      .notNull(),
    recordedBy: integer('recorded_by')
      .references(() => users.id, { onDelete: 'restrict' })
      .notNull(),
    isBackdated: boolean('is_backdated').notNull().default(false),
    eventDate: text('event_date'),
    backdateReason: text('backdate_reason'),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    index('idx_gold_prod_ts').on(table.productionTimestamp),
    index('idx_gold_prod_task').on(table.taskId),
  ],
);

// 11b. Task-Specific Mining Activity Records (keeps VIROBA, VINDOO, and GRAMS strictly separate)
export const miningActivityRecords = pgTable(
  'mining_activity_records',
  {
    id: serial('id').primaryKey(),
    taskType: text('task_type').notNull(), // 'KUSHUSHA MAWE' | 'KUSAGA MAWE' | 'KUOSHA MCHANGA' | 'KUKAMATISHA'
    quantity: numeric('quantity', { precision: 14, scale: 3 }).notNull(),
    measurementUnit: text('measurement_unit').notNull(), // 'VIROBA' | 'VINDOO' | 'GRAMS'
    description: text('description').default(''),
    taskId: integer('task_id').references(() => tasks.id, { onDelete: 'set null' }),
    recordedBy: integer('recorded_by')
      .references(() => users.id, { onDelete: 'restrict' })
      .notNull(),
    recordedAt: timestamp('recorded_at', { withTimezone: true }).defaultNow().notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    index('idx_mining_activity_type').on(table.taskType),
    index('idx_mining_activity_task').on(table.taskId),
    index('idx_mining_activity_recorded_at').on(table.recordedAt),
  ],
);

// 12. Weekly Reports
export const weeklyReports = pgTable(
  'weekly_reports',
  {
    id: serial('id').primaryKey(),
    referenceNumber: text('reference_number').notNull().unique(),
    reportType: text('report_type').notNull().default('weekly'), // 'weekly' | 'monthly' | 'custom'
    periodStart: text('period_start').notNull(), // YYYY-MM-DD
    periodEnd: text('period_end').notNull(), // YYYY-MM-DD
    currentVersion: integer('current_version').notNull().default(1),
    status: text('status').notNull().default('draft'), // 'draft' | 'submitted' | 'under_review' | 'correction_required' | 'resubmitted' | 'approved'
    isLocked: boolean('is_locked').notNull().default(false),
    createdBy: integer('created_by')
      .references(() => users.id, { onDelete: 'restrict' })
      .notNull(),
    lastSubmittedAt: timestamp('last_submitted_at', { withTimezone: true }),
    approvedAt: timestamp('approved_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    index('idx_reports_period').on(table.periodStart, table.periodEnd),
    index('idx_reports_status').on(table.status),
  ],
);

// 13. Report Versions (immutable frozen snapshots)
export const reportVersions = pgTable(
  'report_versions',
  {
    id: serial('id').primaryKey(),
    reportId: integer('report_id')
      .references(() => weeklyReports.id, { onDelete: 'cascade' })
      .notNull(),
    versionNumber: integer('version_number').notNull(),
    status: text('status').notNull(),
    managerComments: text('manager_comments').notNull(),
    snapshotJson: jsonb('snapshot_json').notNull(),
    signatureId: integer('signature_id').references(() => managerSignatures.id, {
      onDelete: 'restrict',
    }),
    signerFullName: text('signer_full_name'),
    signedAt: timestamp('signed_at', { withTimezone: true }),
    generatedBy: integer('generated_by')
      .references(() => users.id, { onDelete: 'restrict' })
      .notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    uniqueIndex('uq_report_version').on(table.reportId, table.versionNumber),
    index('idx_report_versions_report').on(table.reportId),
  ],
);

// 14. Admin Comments (feedback, correction requests, manager responses)
export const adminComments = pgTable(
  'admin_comments',
  {
    id: serial('id').primaryKey(),
    reportId: integer('report_id')
      .references(() => weeklyReports.id, { onDelete: 'cascade' })
      .notNull(),
    reportVersionId: integer('report_version_id').references(() => reportVersions.id, {
      onDelete: 'set null',
    }),
    comment: text('comment').notNull(),
    commentType: text('comment_type').notNull(), // 'feedback' | 'correction_request' | 'approval_note' | 'manager_response'
    createdBy: integer('created_by')
      .references(() => users.id, { onDelete: 'restrict' })
      .notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [index('idx_admin_comments_report').on(table.reportId)],
);

// 15. Report Approvals (full status workflow trail)
export const reportApprovals = pgTable(
  'report_approvals',
  {
    id: serial('id').primaryKey(),
    reportId: integer('report_id')
      .references(() => weeklyReports.id, { onDelete: 'cascade' })
      .notNull(),
    reportVersionId: integer('report_version_id')
      .references(() => reportVersions.id, { onDelete: 'cascade' })
      .notNull(),
    action: text('action').notNull(), // 'submitted' | 'under_review' | 'correction_required' | 'resubmitted' | 'approved' | 'revision_created'
    actorUserId: integer('actor_user_id')
      .references(() => users.id, { onDelete: 'restrict' })
      .notNull(),
    note: text('note').default(''),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [index('idx_report_approvals_report').on(table.reportId)],
);

// 16. Notifications
export const notifications = pgTable(
  'notifications',
  {
    id: serial('id').primaryKey(),
    recipientUserId: integer('recipient_user_id')
      .references(() => users.id, { onDelete: 'cascade' })
      .notNull(),
    title: text('title').notNull(),
    message: text('message').notNull(),
    type: text('type').notNull(),
    entityType: text('entity_type'),
    entityId: integer('entity_id'),
    isRead: boolean('is_read').notNull().default(false),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    index('idx_notifications_recipient').on(table.recipientUserId, table.isRead),
    index('idx_notifications_created').on(table.createdAt),
  ],
);

// 17. Audit Logs (append-only)
export const auditLogs = pgTable(
  'audit_logs',
  {
    id: serial('id').primaryKey(),
    actorUserId: integer('actor_user_id').references(() => users.id, { onDelete: 'set null' }),
    actorEmail: text('actor_email'),
    actorRole: text('actor_role'),
    action: text('action').notNull(),
    entityType: text('entity_type').notNull(),
    entityId: text('entity_id'),
    summary: text('summary').notNull(),
    metadata: jsonb('metadata'),
    isBackdated: boolean('is_backdated').notNull().default(false),
    backdateReason: text('backdate_reason'),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    index('idx_audit_created').on(table.createdAt),
    index('idx_audit_entity').on(table.entityType, table.entityId),
    index('idx_audit_actor').on(table.actorUserId),
  ],
);

// 18. Report Requests (Admin requests a report from Business Manager; active requests trigger operational lock)
export const reportRequests = pgTable(
  'report_requests',
  {
    id: serial('id').primaryKey(),
    requestedBy: integer('requested_by')
      .references(() => users.id, { onDelete: 'restrict' })
      .notNull(),
    reportType: text('report_type').notNull().default('weekly'), // 'weekly' | 'monthly' | 'custom'
    periodStart: text('period_start').notNull(), // YYYY-MM-DD
    periodEnd: text('period_end').notNull(), // YYYY-MM-DD
    instructions: text('instructions').default(''),
    status: text('status').notNull().default('pending_submission'), // 'pending_submission' | 'submitted_pending_review' | 'revision_requested' | 'approved'
    reportId: integer('report_id').references(() => weeklyReports.id, { onDelete: 'set null' }),
    parentRequestId: integer('parent_request_id'),
    requestedAt: timestamp('requested_at', { withTimezone: true }).defaultNow().notNull(),
    submittedAt: timestamp('submitted_at', { withTimezone: true }),
    resolvedAt: timestamp('resolved_at', { withTimezone: true }),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    index('idx_report_requests_status').on(table.status),
    index('idx_report_requests_report').on(table.reportId),
    index('idx_report_requests_period').on(table.periodStart, table.periodEnd),
    index('idx_report_requests_requested_at').on(table.requestedAt),
  ],
);

// 19. Operational Lock Events (immutable history of locks, relocks, and automatic unlocks)
export const operationalLockEvents = pgTable(
  'operational_lock_events',
  {
    id: serial('id').primaryKey(),
    eventType: text('event_type').notNull(), // 'locked' | 'relocked' | 'unlocked'
    reason: text('reason').notNull(),
    reportRequestId: integer('report_request_id').references(() => reportRequests.id, {
      onDelete: 'set null',
    }),
    reportId: integer('report_id').references(() => weeklyReports.id, { onDelete: 'set null' }),
    triggeredByUserId: integer('triggered_by_user_id')
      .references(() => users.id, { onDelete: 'restrict' })
      .notNull(),
    activePendingCount: integer('active_pending_count').notNull().default(0),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    index('idx_lock_events_created').on(table.createdAt),
    index('idx_lock_events_request').on(table.reportRequestId),
  ],
);

