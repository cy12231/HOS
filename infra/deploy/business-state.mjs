// 第六阶段上线时已经存在的表，跨版本升级时必须全部参与核对。
export const originalTables = [
  'patients',
  'patient_accounts',
  'outpatient_slots',
  'registrations',
  'encounters',
  'record_versions',
  'clinical_entries',
  'clinical_releases',
  'billing_orders',
  'payment_events',
  'refund_requests',
  'daily_closings',
  'cashier_windows',
  '_CashWindowToUser',
  'receipt_prints',
  'report_attachments',
]
const tables = [
  ...originalTables,
  'cashier_shift_templates',
  'cash_window_schedules',
  'cashier_attendance',
  'cashier_shift_requests',
  'cashier_handovers',
  'cashier_shift_closings',
  'knowledge_bases',
  'knowledge_permissions',
  'knowledge_categories',
  'knowledge_tags',
  'knowledge_base_tags',
  'knowledge_documents',
  'knowledge_document_tags',
  'knowledge_document_versions',
  'knowledge_reviews',
  'knowledge_reviewer_grants',
  'knowledge_reads',
  'knowledge_tasks',
  'knowledge_model_configs',
  'knowledge_conversations',
  'knowledge_messages',
  'knowledge_usage_events',
  'knowledge_citations',
  'knowledge_favorites',
  'knowledge_feedback',
  'knowledge_chunks',
  'knowledge_embeddings',
]

// 冷备时服务已停止写入。只保留行数和内容校验值，不输出患者资料或病历。
export async function businessState(db, baseline = false) {
  const result = {}
  // 升级前只对已存在的扩展表取摘要。原有表和迁移后的全部表均不得缺少。
  let present
  if (baseline) {
    const rows = await db.$queryRawUnsafe(
      "SELECT tablename::text AS name FROM pg_catalog.pg_tables WHERE schemaname = 'public'",
    )
    present = new Set(rows.map((row) => row.name))
  }
  for (const table of tables) {
    if (present && !present.has(table) && !originalTables.includes(table)) continue
    const [row] = await db.$queryRawUnsafe(
      `SELECT count(*)::text AS total, bit_xor(hashtextextended(to_jsonb(t)::text, 0))::text AS checksum FROM public."${table}" t`,
    )
    result[table] = row
  }
  return result
}
