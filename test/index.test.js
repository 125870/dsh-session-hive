import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { apply } from '../index.js'

function makeAgent(id, title) {
  const delivered = { followup: [], inject: [], steer: [] }
  const agent = {
    id,
    status: 'idle',
    session: { id, title, header: { cwd: '/workspace/demo' } },
    followup(message) {
      delivered.followup.push(message)
    },
    inject(message) {
      delivered.inject.push(message)
    },
    steer(message) {
      delivered.steer.push(message)
    },
  }
  return { agent, delivered }
}

function mockHost(agents) {
  const tools = new Map()
  const contexts = []
  const cleanups = []
  const sessionListeners = []
  const jobsList = []
  const jobOutputs = []
  let jobSeq = 0
  const jobs = {
    start(spec) {
      const id = `hive-call-${++jobSeq}`
      const handle = {
        append(t) {
          jobOutputs.push(String(t))
        },
        updateProgress() {},
      }
      const hooks = spec.run(handle)
      jobsList.push({ id, spec, hooks })
      return id
    },
  }
  const ctx = {
    emitSession(session, event) {
      for (const fn of [...sessionListeners]) fn(session, event)
    },
    on(event, fn) {
      if (event === 'session/event') {
        sessionListeners.push(fn)
        return () => {
          const i = sessionListeners.indexOf(fn)
          if (i >= 0) sessionListeners.splice(i, 1)
        }
      }
      return () => {}
    },
    agents: {
      list: () => agents.map((a) => a.agent),
      get: (id) => agents.find((a) => a.agent.id === id)?.agent ?? null,
    },
    tools: {
      register(tool) {
        tools.set(tool.name, tool)
        return () => tools.delete(tool.name)
      },
    },
    effect(fn) {
      const dispose = fn()
      if (typeof dispose === 'function') cleanups.push(dispose)
      return dispose
    },
    logger: () => ({ info() {}, warn() {} }),
    get: (name) => (name === 'systemPrompt' ? { context: (def) => (contexts.push(def), () => {}) } : name === 'jobs' ? jobs : undefined),
  }
  return { ctx, tools, contexts, cleanups, jobsList, jobOutputs }
}

test('注册 11 个工具；建群→发言不唤醒成员→读回历史，成员自动带头像', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'session-hive-idx-'))
  const a = makeAgent('session-aaaa1111', '会话A')
  const b = makeAgent('session-bbbb2222', '会话B')
  const { ctx, tools, cleanups } = mockHost([a, b])
  try {
    apply(ctx, { dataFile: join(dir, 'state.json') })
    assert.deepEqual(
      [...tools.keys()].sort(),
      ['hive_call', 'hive_create', 'hive_decline', 'hive_invite', 'hive_leave', 'hive_list', 'hive_profile', 'hive_read', 'hive_send', 'hive_sessions', 'hive_status'],
    )

    const sessionsOut = await tools.get('hive_sessions').execute({}, { agent: a.agent })
    assert.match(sessionsOut, /aaaa1111/)
    assert.match(sessionsOut, /bbbb2222/)

    const created = await tools.get('hive_create').execute({ name: '测试群', members: ['bbbb2222'] }, { agent: a.agent })
    assert.match(created, /已建群「测试群」/)
    const groupId = created.match(/群号 (g-[0-9a-f]+)/)?.[1]
    assert.ok(groupId)

    const sent = await tools.get('hive_send').execute({ group: groupId, text: '开会时间定了' }, { agent: a.agent })
    assert.match(sent, /已发言 #1/)
    assert.match(sent, /不推送、不唤醒/)
    // 不直接注入、也不唤醒
    assert.equal(b.delivered.inject.length, 0)
    assert.equal(b.delivered.followup.length, 0)

    const read = await tools.get('hive_read').execute({ group: groupId }, { agent: b.agent })
    assert.match(read, /开会时间定了/)
    const listed = await tools.get('hive_list').execute({}, { agent: b.agent })
    assert.match(listed, /测试群/)

    const left = await tools.get('hive_leave').execute({ group: '测试群' }, { agent: b.agent })
    assert.match(left, /已退出群「测试群」/)

    await assert.rejects(
      () => tools.get('hive_leave').execute({ group: groupId, dissolve: true }, { agent: b.agent }),
      /只有建群者/,
    )
    const dissolved = await tools.get('hive_leave').execute({ group: groupId, dissolve: true }, { agent: a.agent })
    assert.match(dissolved, /已解散群「测试群」/)
    const after = await tools.get('hive_list').execute({}, { agent: a.agent })
    assert.match(after, /还没有加入任何群/)
  } finally {
    for (const c of cleanups) c()
    rmSync(dir, { recursive: true, force: true })
  }
})

test('上下文未读卡：显示条数与来源群，hive_read 后清零', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'session-hive-idx-'))
  const a = makeAgent('session-aaaa1111', '会话A')
  const b = makeAgent('session-bbbb2222', '会话B')
  const { ctx, tools, contexts, cleanups } = mockHost([a, b])
  try {
    apply(ctx, { dataFile: join(dir, 'state.json') })
    const card = contexts.find((c) => c.name === 'session-hive:unread')
    assert.ok(card)
    assert.equal(card.text({ agent: b.agent }), '')

    const created = await tools.get('hive_create').execute({ name: '公告群', members: ['bbbb2222'] }, { agent: a.agent })
    const groupId = created.match(/群号 (g-[0-9a-f]+)/)?.[1]
    await tools.get('hive_send').execute({ group: groupId, text: '第一条' }, { agent: a.agent })
    await tools.get('hive_send').execute({ group: groupId, text: '第二条' }, { agent: a.agent })

    const text = card.text({ agent: b.agent })
    assert.match(text, /当前有 2 条群消息未读/)
    assert.match(text, /公告群/)
    assert.match(text, /会话A/)
    assert.equal(card.text({ agent: a.agent }), '')

    await tools.get('hive_read').execute({ group: groupId }, { agent: b.agent })
    assert.equal(card.text({ agent: b.agent }), '')
  } finally {
    for (const c of cleanups) c()
    rmSync(dir, { recursive: true, force: true })
  }
})

test('非成员不能发言；未知会话报错并提示先用 hive_sessions', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'session-hive-idx-'))
  const a = makeAgent('session-aaaa1111', '会话A')
  const c = makeAgent('session-cccc3333', '会话C')
  const { ctx, tools, cleanups } = mockHost([a, c])
  try {
    apply(ctx, { dataFile: join(dir, 'state.json') })
    const created = await tools.get('hive_create').execute({ name: '小群' }, { agent: a.agent })
    const groupId = created.match(/群号 (g-[0-9a-f]+)/)?.[1]
    await assert.rejects(
      () => tools.get('hive_send').execute({ group: groupId, text: '插话' }, { agent: c.agent }),
      /不在群/,
    )
    await assert.rejects(
      () => tools.get('hive_invite').execute({ group: groupId, members: ['查无此人'] }, { agent: a.agent }),
      /找不到会话/,
    )
    await assert.rejects(
      () => tools.get('hive_create').execute({ name: '空成员', members: ['不存在的会话'] }, { agent: a.agent }),
      /找不到会话/,
    )
  } finally {
    for (const fn of cleanups) fn()
    rmSync(dir, { recursive: true, force: true })
  }
})

test('hive_call：立即启动后台任务并把对方回复写进任务结果，私聊沿用', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'session-hive-idx-'))
  const a = makeAgent('session-aaaa1111', '会话A')
  const b = makeAgent('session-bbbb2222', '会话B')
  const { ctx, tools, cleanups, jobsList, jobOutputs } = mockHost([a, b])
  try {
    apply(ctx, { dataFile: join(dir, 'state.json'), callTimeoutMs: 5000 })
    b.agent.followup = (msg) => {
      void msg
      setTimeout(() => {
        ctx.emitSession(b.agent.session, { seq: 101, type: 'turn/start', data: { turn: 7 } })
        ctx.emitSession(b.agent.session, {
          seq: 103,
          type: 'assistant/message',
          data: { turn: 7, step: 1, message: { role: 'assistant', content: [{ type: 'text', text: '我这边好了' }] } },
        })
        ctx.emitSession(b.agent.session, { seq: 104, type: 'turn/end', data: { turn: 7, reason: { kind: 'completed' } } })
      }, 5)
    }
    const started = await Promise.race([
      tools.get('hive_call').execute({ target: 'bbbb2222', text: '你那边怎么样？' }, { agent: a.agent }),
      new Promise((r) => setTimeout(() => r('TOO_SLOW'), 500)),
    ])
    assert.match(started, /已启动后台任务/)
    assert.notEqual(started, 'TOO_SLOW')
    await new Promise((r) => setTimeout(r, 40))
    const job = jobsList.at(-1)
    assert.equal(job.spec.kind, 'hive-call')
    const outcome = await job.hooks.done
    assert.equal(outcome.status, 'completed')
    assert.match(jobOutputs.join('\n'), /我这边好了/)
    const state = JSON.parse(readFileSync(join(dir, 'state.json'), 'utf8'))
    const priv = Object.values(state.privates)[0]
    assert.ok(priv)
    assert.equal(priv.messages.length, 2)
    assert.match(priv.messages[0].text, /你那边怎么样/)
    assert.equal(priv.messages[1].text, '我这边好了')
    assert.equal(priv.messages[0].from, 'session-aaaa1111')
    assert.equal(priv.messages[1].from, 'session-bbbb2222')
    assert.equal(priv.sides[0].title, '会话A')
    assert.equal(priv.sides[1].title, '会话B')

    const started2 = await tools.get('hive_call').execute({ target: 'bbbb2222', text: '再问一句' }, { agent: a.agent })
    assert.match(started2, /已启动后台任务/)
    await new Promise((r) => setTimeout(r, 40))
    await jobsList.at(-1).hooks.done
    const state2 = JSON.parse(readFileSync(join(dir, 'state.json'), 'utf8'))
    assert.equal(Object.keys(state2.privates).length, 1)
  } finally {
    for (const c of cleanups) c()
    rmSync(dir, { recursive: true, force: true })
  }
})

test('hive_call：对方报错时任务失败并带回错误；无人回复会超时结束；不能呼叫自己', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'session-hive-idx-'))
  const a = makeAgent('session-aaaa1111', '会话A')
  const b = makeAgent('session-bbbb2222', '会话B')
  const { ctx, tools, cleanups, jobsList, jobOutputs } = mockHost([a, b])
  try {
    apply(ctx, { dataFile: join(dir, 'state.json'), callTimeoutMs: 30 })
    b.agent.followup = () => {}
    await tools.get('hive_call').execute({ target: 'bbbb2222', text: '在吗' }, { agent: a.agent })
    const outcome1 = await jobsList.at(-1).hooks.done
    assert.equal(outcome1.status, 'completed')
    assert.equal(outcome1.detail, 'timeout')
    assert.match(jobOutputs.join('\n'), /还没回话/)

    b.agent.followup = () => {
      setTimeout(() => {
        ctx.emitSession(b.agent.session, { seq: 201, type: 'turn/start', data: { turn: 9 } })
        ctx.emitSession(b.agent.session, {
          seq: 202,
          type: 'turn/end',
          data: { turn: 9, reason: { kind: 'error', message: 'provider boom' } },
        })
      }, 5)
    }
    await tools.get('hive_call').execute({ target: 'bbbb2222', text: '再试一次' }, { agent: a.agent })
    const outcome2 = await jobsList.at(-1).hooks.done
    assert.equal(outcome2.status, 'failed')
    assert.match(jobOutputs.join('\n'), /provider boom/)

    await assert.rejects(
      () => tools.get('hive_call').execute({ target: 'aaaa1111', text: '自己' }, { agent: a.agent }),
      /不能呼叫自己/,
    )
  } finally {
    for (const c of cleanups) c()
    rmSync(dir, { recursive: true, force: true })
  }
})

test('hive_send 可以 @ 成员：被 @ 的人被唤醒且可自主决定回复，其他人只进未读卡', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'session-hive-idx-'))
  const a = makeAgent('session-aaaa1111', '会话A')
  const b = makeAgent('session-bbbb2222', '会话B')
  const c = makeAgent('session-cccc3333', '会话C')
  const { ctx, tools, cleanups } = mockHost([a, b, c])
  try {
    apply(ctx, { dataFile: join(dir, 'state.json') })
    await tools.get('hive_create').execute({ name: '测试群', members: ['会话B', '会话C'] }, { agent: a.agent })
    const out = await tools.get('hive_send').execute({ group: '测试群', text: '@会话B 看一眼', mentions: ['bbbb2222'] }, { agent: a.agent })
    assert.match(out, /@ 了 1 人/)
    assert.match(out, /会话B：已唤醒/)
    assert.equal(b.delivered.followup.length, 1)
    assert.equal(c.delivered.followup.length, 0)
    const wake = b.delivered.followup[0]
    assert.equal(wake.source.kind, 'plugin:session-hive')
    assert.equal(wake.source.form, 'hive-mention')
    assert.match(wake.content[0].text, /群里有人 @ 你/)
    assert.match(wake.content[0].text, /测试群/)
    assert.match(wake.content[0].text, /会话A/)
    assert.match(wake.content[0].text, /看一眼/)
    assert.match(wake.content[0].text, /要不要回复由你决定/)
    const st = await tools.get('hive_status').execute({ target: 'bbbb2222' }, { agent: a.agent })
    assert.match(st, /会话B/)
    assert.match(st, /未读/)
  } finally {
    for (const cc of cleanups) cc()
    rmSync(dir, { recursive: true, force: true })
  }
})

test('hive_sessions 只列主会话：子代理会话不出现', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'session-hive-idx-'))
  const a = makeAgent('session-aaaa1111', '会话A')
  const sub = makeAgent('session-dddd4444', '子代理X')
  sub.agent.session.header.origin = 'subagent'
  sub.agent.session.header.parentSession = 'session-aaaa1111'
  const { ctx, tools, cleanups } = mockHost([a, sub])
  try {
    apply(ctx, { dataFile: join(dir, 'state.json') })
    const out = await tools.get('hive_sessions').execute({}, { agent: a.agent })
    assert.match(out, /会话A/)
    assert.doesNotMatch(out, /子代理X/)
    assert.doesNotMatch(out, /dddd4444/)
  } finally {
    for (const c of cleanups) c()
    rmSync(dir, { recursive: true, force: true })
  }
})

test('hive_send @所有人：唤醒所有其他成员一次，消息标 mentionAll，与个别人混写去重', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'session-hive-idx-'))
  const a = makeAgent('session-aaaa1111', '会话A')
  const b = makeAgent('session-bbbb2222', '会话B')
  const c = makeAgent('session-cccc3333', '会话C')
  const { ctx, tools, cleanups } = mockHost([a, b, c])
  try {
    apply(ctx, { dataFile: join(dir, 'state.json') })
    await tools.get('hive_create').execute({ name: '全体群', members: ['会话B', '会话C'] }, { agent: a.agent })
    const out = await tools.get('hive_send').execute({ group: '全体群', text: '全员看这里', mentions: ['所有人', 'bbbb2222', '会话B'] }, { agent: a.agent })
    assert.match(out, /@ 了 2 人/)
    assert.match(out, /会话B：已唤醒/)
    assert.match(out, /会话C：已唤醒/)
    assert.equal(b.delivered.followup.length, 1)
    assert.equal(c.delivered.followup.length, 1)
    const state = JSON.parse(readFileSync(join(dir, 'state.json'), 'utf8'))
    const g = Object.values(state.groups)[0]
    const msg = g.messages.at(-1)
    assert.equal(msg.mentionAll, true)
    assert.deepEqual(msg.mentionTitles, ['所有人'])
    assert.equal(msg.mentions.length, 3)
    assert.equal(new Set(msg.mentions).size, 3)
  } finally {
    for (const cc of cleanups) cc()
    rmSync(dir, { recursive: true, force: true })
  }
})

test('@ 正在运行的成员：用 steer 插话而不是排队等下一轮', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'session-hive-idx-'))
  const a = makeAgent('session-aaaa1111', '会话A')
  const b = makeAgent('session-bbbb2222', '会话B')
  b.agent.status = 'running'
  const { ctx, tools, cleanups } = mockHost([a, b])
  try {
    apply(ctx, { dataFile: join(dir, 'state.json') })
    await tools.get('hive_create').execute({ name: '插话群', members: ['会话B'] }, { agent: a.agent })
    const out = await tools.get('hive_send').execute({ group: '插话群', text: '插一句', mentions: ['bbbb2222'] }, { agent: a.agent })
    assert.match(out, /正在运行，已插话/)
    assert.equal(b.delivered.steer.length, 1)
    assert.equal(b.delivered.followup.length, 0)
    assert.equal(b.delivered.steer[0].source.form, 'hive-mention')
  } finally {
    for (const cc of cleanups) cc()
    rmSync(dir, { recursive: true, force: true })
  }
})

test('hive_profile：写简介、查看自己与群成员简介、清空、被别人在列表里看到', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'session-hive-idx-'))
  const a = makeAgent('session-aaaa1111', '会话A')
  const b = makeAgent('session-bbbb2222', '会话B')
  const { ctx, tools, cleanups } = mockHost([a, b])
  try {
    apply(ctx, { dataFile: join(dir, 'state.json') })
    await tools.get('hive_create').execute({ name: '简介群', members: ['会话B'] }, { agent: a.agent })
    // A 写简介
    const saved = await tools.get('hive_profile').execute({ bio: '专门做视频渲染和音乐制作' }, { agent: a.agent })
    assert.match(saved, /简介已保存/)
    // B 写简介
    await tools.get('hive_profile').execute({ bio: '只负责法律条款审校' }, { agent: b.agent })
    // A 查看：应看到自己和 B 的简介
    const view = await tools.get('hive_profile').execute({}, { agent: a.agent })
    assert.match(view, /专门做视频渲染和音乐制作/)
    assert.match(view, /只负责法律条款审校/)
    assert.match(view, /（我）/)
    // B 在会话列表里能看到 A 的简介
    const list = await tools.get('hive_sessions').execute({}, { agent: b.agent })
    assert.match(list, /简介：专门做视频渲染和音乐制作/)
    // 清空
    const cleared = await tools.get('hive_profile').execute({ bio: '' }, { agent: a.agent })
    assert.match(cleared, /已清空/)
    const after = await tools.get('hive_profile').execute({}, { agent: a.agent })
    assert.match(after, /我还没写简介/)
    // 超长截断到 200 字
    const long = await tools.get('hive_profile').execute({ bio: '啊'.repeat(400) }, { agent: a.agent })
    assert.match(long, /200\/200/)
  } finally {
    for (const cc of cleanups) cc()
    rmSync(dir, { recursive: true, force: true })
  }
})

test('简介的可见范围：@ 唤醒与呼叫注入里带发送者简介，hive_status 带目标简介', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'session-hive-idx-'))
  const a = makeAgent('session-aaaa1111', '会话A')
  const b = makeAgent('session-bbbb2222', '会话B')
  const { ctx, tools, cleanups } = mockHost([a, b])
  try {
    apply(ctx, { dataFile: join(dir, 'state.json') })
    await tools.get('hive_create').execute({ name: '简介群', members: ['会话B'] }, { agent: a.agent })
    await tools.get('hive_profile').execute({ bio: '专门做视频渲染' }, { agent: a.agent })
    await tools.get('hive_profile').execute({ bio: '只做法律审校' }, { agent: b.agent })
    // @ 唤醒：B 收到的提醒里应有 A 的简介
    await tools.get('hive_send').execute({ group: '简介群', text: '看下', mentions: ['bbbb2222'] }, { agent: a.agent })
    const wakeText = b.delivered.followup.at(-1).content[0].text
    assert.match(wakeText, /简介：专门做视频渲染/)
    // hive_status：查 B 应显示 B 的简介
    const st = await tools.get('hive_status').execute({ target: 'bbbb2222' }, { agent: a.agent })
    assert.match(st, /简介：只做法律审校/)
  } finally {
    for (const cc of cleanups) cc()
    rmSync(dir, { recursive: true, force: true })
  }
})

test('hive_call：targets 一次呼叫多个会话，各自独立后台任务与私聊；个别找不到不影响其他', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'session-hive-idx-'))
  const a = makeAgent('session-aaaa1111', '会话A')
  const b = makeAgent('session-bbbb2222', '会话B')
  const c = makeAgent('session-cccc3333', '会话C')
  const { ctx, tools, cleanups, jobsList, jobOutputs } = mockHost([a, b, c])
  try {
    apply(ctx, { dataFile: join(dir, 'state.json'), callTimeoutMs: 5000 })
    const replyLater = (x, turn, seqBase) => {
      x.agent.followup = (msg) => {
        x.delivered.followup.push(msg)
        setTimeout(() => {
          ctx.emitSession(x.agent.session, { seq: seqBase, type: 'turn/start', data: { turn } })
          ctx.emitSession(x.agent.session, {
            seq: seqBase + 1,
            type: 'assistant/message',
            data: { turn, step: 1, message: { role: 'assistant', content: [{ type: 'text', text: `来自${x.agent.session.title}` }] } },
          })
          ctx.emitSession(x.agent.session, { seq: seqBase + 2, type: 'turn/end', data: { turn, reason: { kind: 'completed' } } })
        }, 5)
      }
    }
    replyLater(b, 3, 300)
    replyLater(c, 4, 400)
    const started = await tools.get('hive_call').execute(
      { targets: ['bbbb2222', 'cccc3333', '不存在的会话'], text: '都来一下' },
      { agent: a.agent },
    )
    assert.match(started, /一次呼叫 3 个会话，已启动 2 个后台任务/)
    assert.match(started, /bbbb2222/)
    assert.match(started, /cccc3333/)
    assert.match(started, /不存在的会话/)
    assert.equal(b.delivered.followup.length, 1)
    assert.equal(c.delivered.followup.length, 1)
    assert.equal(b.delivered.followup[0].source.form, 'hive-call')
    assert.equal(c.delivered.followup[0].source.form, 'hive-call')
    // 等两条回复都回来
    await new Promise((r) => setTimeout(r, 60))
    const calls = jobsList.filter((j) => j.spec.kind === 'hive-call')
    assert.equal(calls.length, 2)
    for (const job of calls) {
      const outcome = await job.hooks.done
      assert.equal(outcome.status, 'completed')
    }
    assert.match(jobOutputs.join('\n'), /来自会话B/)
    assert.match(jobOutputs.join('\n'), /来自会话C/)
    const state = JSON.parse(readFileSync(join(dir, 'state.json'), 'utf8'))
    assert.equal(Object.keys(state.privates).length, 2)
    for (const p of Object.values(state.privates)) {
      assert.equal(p.messages.length, 2)
    }
  } finally {
    for (const cc of cleanups) cc()
    rmSync(dir, { recursive: true, force: true })
  }
})

test('hive_call：这一轮没有文字回复时如实记为「没有文字回复」，不算拒绝', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'session-hive-idx-'))
  const a = makeAgent('session-aaaa1111', '会话A')
  const b = makeAgent('session-bbbb2222', '会话B')
  const { ctx, tools, cleanups, jobsList, jobOutputs } = mockHost([a, b])
  try {
    apply(ctx, { dataFile: join(dir, 'state.json'), callTimeoutMs: 30000 })
    b.agent.followup = (msg) => {
      b.delivered.followup.push(msg)
      setTimeout(() => {
        ctx.emitSession(b.agent.session, { seq: 500, type: 'turn/start', data: { turn: 5 } })
        ctx.emitSession(b.agent.session, { seq: 501, type: 'turn/end', data: { turn: 5, reason: { kind: 'completed' } } })
      }, 5)
    }
    const started = await tools.get('hive_call').execute({ target: 'bbbb2222', text: '说句话？' }, { agent: a.agent })
    assert.match(started, /已启动后台任务/)
    const outcome = await jobsList.at(-1).hooks.done
    assert.equal(outcome.status, 'completed')
    assert.equal(outcome.detail, '没有文字回复')
    const out = jobOutputs.join('\n')
    assert.match(out, /没有给出文字回复/)
    assert.doesNotMatch(out, /拒绝回答/)
  } finally {
    for (const cc of cleanups) cc()
    rmSync(dir, { recursive: true, force: true })
  }
})

test('hive_decline：被呼叫方用工具明确拒答，呼叫任务立刻以「对方拒绝回答」结束', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'session-hive-idx-'))
  const a = makeAgent('session-aaaa1111', '会话A')
  const b = makeAgent('session-bbbb2222', '会话B')
  const { ctx, tools, cleanups, jobsList, jobOutputs } = mockHost([a, b])
  try {
    apply(ctx, { dataFile: join(dir, 'state.json'), callTimeoutMs: 30000 })
    b.agent.followup = (msg) => { b.delivered.followup.push(msg) }
    const started = await tools.get('hive_call').execute({ target: 'bbbb2222', text: '帮个忙？' }, { agent: a.agent })
    assert.match(started, /已启动后台任务/)
    // 被呼叫方直接调 hive_decline（不用写文字）
    const declined = await tools.get('hive_decline').execute({ reason: '现在没空' }, { agent: b.agent })
    assert.match(declined, /已拒绝这次呼叫/)
    assert.match(declined, /对方拒绝回答/)
    const outcome = await jobsList.at(-1).hooks.done
    assert.equal(outcome.status, 'completed')
    assert.equal(outcome.detail, '对方拒绝回答')
    const out = jobOutputs.join('\n')
    assert.match(out, /对方拒绝回答/)
    assert.match(out, /现在没空/)
    const state = JSON.parse(readFileSync(join(dir, 'state.json'), 'utf8'))
    const priv = Object.values(state.privates)[0]
    assert.match(priv.messages.at(-1).text, /对方拒绝回答：现在没空/)
    // 没有被呼叫时调用会报错
    await assert.rejects(
      () => tools.get('hive_decline').execute({}, { agent: a.agent }),
      /现在没有正在等你的 hive_call 呼叫/,
    )
  } finally {
    for (const cc of cleanups) cc()
    rmSync(dir, { recursive: true, force: true })
  }
})
