import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { HiveStore } from '../store.js'

function fresh() {
  const dir = mkdtempSync(join(tmpdir(), 'session-hive-'))
  const file = join(dir, 'state.json')
  const store = new HiveStore(file)
  return { dir, file, store }
}

test('建群：创建者自动入群，拉人能去重，群号可按群名解析', () => {
  const { dir, store } = fresh()
  try {
    const g = store.createGroup({
      name: '测试群',
      creatorId: 'session-aaaa',
      creatorTitle: 'A',
      members: [{ sessionId: 'session-bbbb', title: 'B' }, { sessionId: 'session-aaaa', title: 'A' }],
    })
    assert.equal(g.members.length, 2)
    assert.deepEqual(g.members.map((m) => m.sessionId), ['session-aaaa', 'session-bbbb'])
    assert.equal(store.resolveGroup('测试群').id, g.id)
    assert.equal(store.resolveGroup(g.id).name, '测试群')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('发消息与已读游标：只推进到读到的最后一条', () => {
  const { dir, store } = fresh()
  try {
    const g = store.createGroup({
      name: '群',
      creatorId: 'session-aaaa',
      members: [{ sessionId: 'session-bbbb' }],
    })
    store.sendMessage(g.id, { fromId: 'session-aaaa', fromTitle: 'A', text: '第一条' })
    store.sendMessage(g.id, { fromId: 'session-aaaa', fromTitle: 'A', text: '第二条' })
    assert.equal(store.unreadCount(store.resolveGroup(g.id), 'session-bbbb'), 2)

    const first = store.readMessages(g.id, 'session-bbbb', { limit: 1 })
    assert.equal(first.messages.length, 1)
    assert.equal(first.messages[0].text, '第一条')
    assert.equal(first.hasMore, true)
    assert.equal(first.remaining, 1)
    assert.equal(store.unreadCount(store.resolveGroup(g.id), 'session-bbbb'), 1)

    const rest = store.readMessages(g.id, 'session-bbbb')
    assert.equal(rest.messages.length, 1)
    assert.equal(rest.messages[0].text, '第二条')
    assert.equal(rest.unread, 0)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('非成员不能发言或读群；退群后群空即删', () => {
  const { file, dir, store } = fresh()
  try {
    const g = store.createGroup({ name: '群', creatorId: 'session-aaaa' })
    assert.throws(() => store.sendMessage(g.id, { fromId: 'session-bbbb', text: 'hello' }), /不在群/)
    assert.throws(() => store.readMessages(g.id, 'session-bbbb'), /不在群/)
    const res = store.removeMember(g.id, 'session-aaaa')
    assert.equal(res.deleted, true)
    assert.equal(store.listGroups().length, 0)
    // 持久化后重新载入还能读回
    const again = new HiveStore(file)
    assert.deepEqual(again.listGroups(), [])
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('成员上限与消息截断', () => {
  const { dir, store } = fresh()
  try {
    const g = store.createGroup({
      name: '群',
      creatorId: 'session-aaaa',
      maxMembers: 2,
      members: [{ sessionId: 'session-bbbb' }],
    })
    assert.throws(() => store.addMembers(g.id, [{ sessionId: 'session-cccc' }], { maxMembers: 2 }), /上限/)
    const small = new HiveStore(join(dir, 'small.json'), { maxMessages: 10 })
    const g2 = small.createGroup({ name: '群2', creatorId: 'session-aaaa' })
    for (let i = 1; i <= 15; i++) small.sendMessage(g2.id, { fromId: 'session-aaaa', text: `m${i}` })
    const after = small.resolveGroup(g2.id)
    assert.equal(after.messages.length, 10)
    assert.equal(after.messages[0].text, 'm6')
    assert.equal(after.messages.at(-1).seq, 15)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})
