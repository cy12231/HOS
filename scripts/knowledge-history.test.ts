import test from 'node:test'
import assert from 'node:assert/strict'
import { testHospital } from './test-hospital'

test('8.7 · 问答历史、停止生成、收藏与反馈', async (t) => {
  process.env.KNOWLEDGE_ENABLED = '1'
  const { session } = await testHospital(t)
  const admin = await session('10001')
  const doctor = await session('10021')
  const base = await admin('/knowledge/bases', 'POST', { name: '问答历史测试库', type: 'MEDICAL' })
  const route = '/knowledge/bases/' + base.id
  await admin(route + '/permissions', 'PUT', {
    expectedVersion: 1,
    rules: [
      { subjectType: 'STAFF', roleCode: 'DOCTOR', action: 'READ', effect: 'ALLOW' },
      { subjectType: 'STAFF', roleCode: 'DOCTOR', action: 'ASK', effect: 'ALLOW' },
    ],
  })
  await admin(route + '/status', 'POST', { expectedVersion: 2, active: true })

  const conversation = await doctor('/knowledge/conversations', 'POST', {
    baseIds: [base.id],
    title: '交接班问答',
  })
  const answer = await doctor('/knowledge/conversations/' + conversation.id + '/messages', 'POST', {
    requestId: 'history-test-1',
    question: '收费窗口交接班需要注意什么？',
  })
  assert.equal(answer.state, 'COMPLETED')

  const history = await doctor('/knowledge/conversations', 'GET')
  assert.equal(history.total, 1)
  assert.equal(history.items[0].messageCount, 1)
  const messages = await doctor('/knowledge/conversations/' + conversation.id + '/messages', 'GET')
  assert.equal(messages.total, 1)
  assert.equal(messages.items[0].id, answer.id)

  const feedback = await doctor(
    '/knowledge/conversations/' + conversation.id + '/messages/' + answer.id + '/feedback',
    'PUT',
    { rating: 'HELPFUL', comment: '引用清晰' },
  )
  assert.equal(feedback.rating, 'HELPFUL')
  const favorite = await doctor('/knowledge/favorites', 'POST', {
    targetType: 'MESSAGE',
    messageId: answer.id,
  })
  assert.equal(favorite.targetType, 'MESSAGE')
  const favorites = await doctor('/knowledge/favorites', 'GET')
  assert.equal(favorites.total, 1)
  await doctor('/knowledge/favorites/' + favorite.id, 'DELETE')
  assert.equal((await doctor('/knowledge/favorites', 'GET')).total, 0)

  const stopped = await doctor(
    '/knowledge/conversations/' + conversation.id + '/messages/' + answer.id + '/stop',
    'POST',
    {},
  )
  assert.equal(stopped.stopped, false)
  await doctor('/knowledge/conversations/' + conversation.id, 'DELETE')
  assert.equal((await doctor('/knowledge/conversations', 'GET')).total, 0)
})
