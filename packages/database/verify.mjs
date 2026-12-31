import assert from 'node:assert/strict'
import { PrismaClient } from '@prisma/client'

const db = new PrismaClient()
try {
  const roles = await db.role.findMany()
  assert.deepEqual(Object.fromEntries(roles.map((role) => [role.code, role.displayName])), {
    SUPER_ADMIN: '超级管理员',
    DEPARTMENT_DIRECTOR: '科室主任',
    DOCTOR: '医生',
    CASHIER: '收费员',
    NURSE: '护士',
  })
  const [access] = await db.$queryRaw`
    SELECT has_table_privilege(current_user, 'roles', 'INSERT, UPDATE, DELETE, TRUNCATE') AS writable
  `
  assert.equal(access.writable, false, '应用账号不得修改角色表')
  const [hospitals, policies, admins] = await Promise.all([
    db.hospital.count(),
    db.policy.count(),
    db.user.count({ where: { active: true, role: 'SUPER_ADMIN' } }),
  ])
  assert.ok(hospitals > 0, '医院信息尚未初始化')
  assert.equal(policies, 5, '五类角色权限配置不完整')
  assert.ok(admins > 0, '缺少启用的管理员账号')
  await db.audit.findFirst({ select: { requestId: true } })
  await db.reportAttachment.count()
  const [attachments] = await db.$queryRaw`
    SELECT has_table_privilege(current_user, 'report_attachments', 'INSERT') AS upload,
      has_table_privilege(current_user, 'report_attachments', 'UPDATE, DELETE, TRUNCATE') AS overwrite
  `
  assert.ok(attachments.upload && !attachments.overwrite, '报告附件写入权限异常')
  await db.session.count()
  await db.clinicSlot.count()
  await db.bill.count()
  await db.portalSession.count()
  await db.refund.count()
  await db.printLog.count()
  await db.cashWindow.findFirst({ select: { scheduleEnabled: true } })
  await db.cashierShiftTemplate.count()
  await db.cashWindowSchedule.count()
  await db.cashierAttendance.findFirst({ select: { scheduleVersion: true } })
  await db.cashierShiftRequest.count()
  await db.cashierHandover.count()
  await db.cashierShiftClosing.count()
  await db.knowledgeBase.count()
  await db.knowledgePermission.count()
  await db.knowledgeCategory.count()
  await db.knowledgeTag.count()
  await db.knowledgeBaseTag.count()
  await db.knowledgeTask.count()
  await db.knowledgeDocument.count()
  await db.knowledgeDocumentTag.count()
  await db.knowledgeDocumentVersion.count()
  await db.knowledgeRead.count()
  await db.knowledgeReview.count()
  await db.knowledgeReviewerGrant.count()
  await db.knowledgeConversation.count()
  await db.knowledgeMessage.count()
  await db.knowledgeCitation.count()
  await db.knowledgeFavorite.count()
  await db.knowledgeFeedback.count()
  const [knowledge] = await db.$queryRaw`
    SELECT has_table_privilege(current_user,'knowledge_bases','DELETE,TRUNCATE') OR
      has_table_privilege(current_user,'knowledge_documents','DELETE,TRUNCATE') OR
      has_table_privilege(current_user,'knowledge_document_versions','DELETE,TRUNCATE') OR
      has_column_privilege(current_user,'knowledge_document_versions','objectKey','UPDATE') OR
      has_table_privilege(current_user,'knowledge_tasks','DELETE,TRUNCATE') AS destructive`
  assert.equal(knowledge.destructive, false, '知识库和任务不允许物理删除')
  const [qna] = await db.$queryRaw`
    SELECT has_table_privilege(current_user,'knowledge_conversations','SELECT,INSERT,UPDATE') AS conversations,
      has_table_privilege(current_user,'knowledge_messages','SELECT,INSERT,UPDATE') AS messages,
      has_table_privilege(current_user,'knowledge_citations','SELECT,INSERT') AS citations,
      has_table_privilege(current_user,'knowledge_messages','DELETE,TRUNCATE') AS destructive`
  assert.ok(
    qna.conversations && qna.messages && qna.citations && !qna.destructive,
    '知识问答权限异常',
  )
  await db.knowledgeUsageEvent.count()
  const [usage] = await db.$queryRaw`
    SELECT has_table_privilege(current_user,'knowledge_usage_events','INSERT') AS writable,
      has_table_privilege(current_user,'knowledge_usage_events','UPDATE,DELETE,TRUNCATE') AS rewrite`
  assert.ok(usage.writable && !usage.rewrite, '知识统计事件只允许追加和查询')
  if (process.env.KNOWLEDGE_VECTOR_ENABLED === '1') {
    const [vector] =
      await db.$queryRaw`SELECT extversion FROM pg_extension WHERE extname = 'vector'`
    assert.ok(vector?.extversion, '请先安装并验证知识库向量扩展')
  }
  const [shift] = await db.$queryRaw`
    SELECT has_table_privilege(current_user,'cash_window_schedules','INSERT') AS schedule,
      has_table_privilege(current_user,'cashier_attendance','UPDATE,DELETE,TRUNCATE')
        OR has_table_privilege(current_user,'cashier_shift_closings','UPDATE,DELETE,TRUNCATE') AS rewrite,
      (SELECT count(*)::int FROM pg_constraint WHERE conrelid='cash_window_schedules'::regclass
        AND contype='x' AND conname IN ('cashier_no_overlap','window_primary_no_overlap')) AS exclusions`
  assert.ok(
    shift.schedule && !shift.rewrite && shift.exclusions === 2,
    '窗口排班约束或班结权限异常',
  )
  await db.recordVersion.count()
  await db.clinicalEntry.count()
  await db.orderExecution.count()
  await db.prescriptionItem.count()
  await db.clinicalReceipt.count()
  const [clinical] = await db.$queryRaw`
    SELECT has_column_privilege(current_user, 'clinical_entries', 'status', 'UPDATE') AS transition,
      has_column_privilege(current_user, 'clinical_entries', 'content', 'UPDATE') AS overwrite,
      has_table_privilege(current_user, 'record_versions', 'UPDATE, DELETE') AS rewrite
  `
  assert.ok(clinical.transition && !clinical.overwrite && !clinical.rewrite, '医疗记录写入权限异常')
  console.log('数据库连接、业务表、角色、权限与管理员账号验证通过。')
} catch (error) {
  console.error(
    error.name === 'AssertionError'
      ? error.message
      : '无法读取 HOS 数据库，请检查连接、账号权限和迁移状态。',
  )
  process.exitCode = 1
} finally {
  await db.$disconnect()
}
