import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { HiveStore } from '../store.js'
import { buildTree, createHivePanel } from '../panel.js'
// 可选的 dsh-go 校验器（不在本仓库里）：用环境变量指向本机的 dsh-go-plugin kit 与 bridge 即可启用
const viewCheckMod = process.env.DSH_HIVE_VIEW_CHECK ? await import(process.env.DSH_HIVE_VIEW_CHECK) : null
const effectsMod = process.env.DSH_HIVE_EFFECTS ? await import(process.env.DSH_HIVE_EFFECTS) : null
const checkView = viewCheckMod?.checkView
const labeled = viewCheckMod?.labeled
const normalizeEffects = effectsMod?.normalize
const SKIP_VIEW = checkView ? false : '未设置 DSH_HIVE_VIEW_CHECK（本机 dsh-go-plugin kit 的 view-check.js），跳过视图校验'
const SKIP_EFFECTS = normalizeEffects ? false : '未设置 DSH_HIVE_EFFECTS（本机 dsh-go-bridge 的 effects.js），跳过 effect 校验'

const SESSIONS = [
  { id: 'session-aaaa1111', title: '会话A', live: true, running: false },
  { id: 'session-bbbb2222', title: '会话B', live: false, running: false },
]

function freshStore() {
  const dir = mkdtempSync(join(tmpdir(), 'session-hive-panel-'))
  return { dir, store: new HiveStore(join(dir, 'state.json')) }
}

function check(page) {
  const view = { v: 2, type: 'stack', accent: 'app', children: { $: 'data.children' } }
  return checkView(view, { budget: 'panel', data: { children: page }, lang: 'zh-CN' })
}

test('面板所有页面都通过 dsh-go 视图检查', { skip: SKIP_VIEW }, () => {
  const { dir, store } = freshStore()
  try {
    const g = store.createGroup({
      name: '测试群',
      creatorId: 'session-aaaa1111',
      creatorTitle: '会话A',
      members: [{ sessionId: 'session-bbbb2222', title: '会话B' }],
    })
    store.sendMessage(g.id, { fromId: 'session-aaaa1111', text: '你好呀，这是一条测试消息' })
    store.sendMessage(g.id, { fromId: 'session-bbbb2222', text: '收到' })
    store.ownerSay(g.id, { text: '主人来啦' })
    const pchat = store.ensurePrivate(
      { sessionId: 'session-aaaa1111', title: '会话A' },
      { sessionId: 'session-bbbb2222', title: '会话B' },
    )
    store.privateSay(pchat.id, { fromId: 'session-aaaa1111', text: '呼叫B' })
    store.privateSay(pchat.id, { fromId: 'session-bbbb2222', text: 'B的回复' })
    const deps = { sessions: SESSIONS }
    const pages = {
      chats: { tab: 'chats', screen: 'home' },
      contacts: { tab: 'contacts', screen: 'home' },
      discover: { tab: 'discover', screen: 'home' },
      me: { tab: 'me', screen: 'home' },
      chat: { screen: 'chat', groupId: g.id },
      groupSettings: { screen: 'groupSettings', groupId: g.id },
      invite: { screen: 'invite', groupId: g.id },
      pickGroup: { screen: 'pickGroup', sessionId: 'session-bbbb2222' },
      search: { screen: 'search', query: '测试' },
      sessionSearch: { screen: 'sessionSearch', query: '会话' },
      settings: { screen: 'settings' },
      general: { screen: 'settingsPage', key: 'general' },
      about: { screen: 'settingsPage', key: 'about' },
      contactInvite: { screen: 'contactInvite' },
      contactGroups: { screen: 'contactGroups' },
      private: { screen: 'private', privateId: pchat.id },
      mentionPick: { screen: 'mentionPick', groupId: g.id, mentions: ['session-aaaa1111'], mentionAll: false },
      mentionPickAll: { screen: 'mentionPick', groupId: g.id, mentions: [], mentionAll: true },
    }
    for (const [name, ui] of Object.entries(pages)) {
      const page = buildTree(store, ui, deps)
      const result = check(page)
      assert.equal(result.ok, true, `${name}: ${(result.issues || []).map((i) => labeled(i, 'zh-CN')).join('；')}`)
    }
    // 空群列表时的首页也要能画
    const empty = freshStore()
    const emptyPage = buildTree(empty.store, { tab: 'chats', screen: 'home' }, deps)
    assert.equal(check(emptyPage).ok, true)
    rmSync(empty.dir, { recursive: true, force: true })
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('面板动作：新建群、主人发言、改群名、置顶、清空、解散', () => {
  const { dir, store } = freshStore()
  try {
    const panel = createHivePanel({}, store, { sessions: SESSIONS })
    const scope = { sessionId: 'session-owner' }

    let r = panel.actions.act(scope, { value: { t: 'createPrompt' } })
    assert.equal(r.type, 'prompt')
    assert.equal(r.action, 'reply')
    panel.actions.reply(scope, { value: { submitted: true, values: { name: '新群' } } })
    const g = store.listGroups()[0]
    assert.ok(g)
    assert.equal(g.members.length, 0) // 主人自己建的群，成员从通讯录里拉

    assert.equal(panel.uiOf(scope).screen, 'chat')
    panel.actions.act(scope, { value: { t: 'sayPrompt' } })
    panel.actions.reply(scope, { value: { submitted: true, values: { text: '主人说话' } } })
    assert.equal(store.getGroup(g.id).messages.at(-1).kind, 'owner')
    assert.equal(store.getGroup(g.id).messages.at(-1).fromTitle, '主人')

    panel.actions.act(scope, { value: { t: 'renamePrompt' } })
    panel.actions.reply(scope, { value: { submitted: true, values: { name: '改名后的群' } } })
    assert.equal(store.getGroup(g.id).name, '改名后的群')

    panel.actions.act(scope, { value: { t: 'pref', field: 'pinned', value: true } })
    assert.equal(store.ownerPref(g.id).pinned, true)

    // 从通讯录把一个会话拉进群
    panel.actions.act(scope, { value: { t: 'reachSession', sessionId: 'session-bbbb2222' } })
    panel.actions.act(scope, { value: { t: 'inviteSession', sessionId: 'session-bbbb2222' } })
    assert.deepEqual(store.getGroup(g.id).members.map((m) => m.sessionId), ['session-bbbb2222'])
    assert.ok(store.getGroup(g.id).members[0].avatar >= 1)

    panel.actions.act(scope, { value: { t: 'clearPrompt' } })
    panel.actions.reply(scope, { value: { submitted: true, values: { confirmed: true } } })
    assert.equal(store.getGroup(g.id).messages.length, 0)

    panel.actions.act(scope, { value: { t: 'dissolvePrompt' } })
    panel.actions.reply(scope, { value: { submitted: true, values: { confirmed: true } } })
    assert.equal(store.listGroups().length, 0)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('面板动作返回值通过 dsh-go effect 校验（prompt 必须是 type:prompt 的直接效果）', { skip: SKIP_EFFECTS }, () => {
  const { dir, store } = freshStore()
  try {
    const panel = createHivePanel({}, store, { sessions: SESSIONS })
    const scope = { sessionId: 'session-owner' }
    panel.actions.act(scope, { value: { t: 'createPrompt' } })
    panel.actions.reply(scope, { value: { submitted: true, values: { name: '校验群' } } })
    const gid = store.listGroups()[0].id
    const opts = {
      panels: new Set(['hive']),
      source: 'hive',
      userGesture: true,
      capabilities: { declared: [], features: ['prompt'], media: [], overlays: [] },
      deferred: false,
    }
    for (const t of ['searchSessionPrompt', 'searchPrompt', 'sayPrompt', 'renamePrompt', 'announcePrompt', 'createPrompt', 'clearPrompt', 'dissolvePrompt']) {
      const r = panel.actions.act(scope, { value: { t } })
      const n = normalizeEffects(r, opts)
      assert.equal(n.violation, false, `${t}: ${JSON.stringify(n.issues)}`)
      assert.equal(n.effects.length, 1, `${t}: ${n.effects.length}`)
      assert.equal(n.effects[0].type, 'prompt', t)
      assert.equal(n.effects[0].action, 'reply', t)
    }
    // 普通动作：patch + toast
    const r2 = panel.actions.act(scope, { value: { t: 'tab', tab: 'contacts' } })
    const n2 = normalizeEffects(r2, opts)
    assert.equal(n2.violation, false, JSON.stringify(n2.issues))
    assert.ok(n2.effects.some((e) => e.type === 'patch'))
    // prompt 回调的返回值
    panel.actions.act(scope, { value: { t: 'searchPrompt' } })
    const r3 = panel.actions.reply(scope, { value: { submitted: true, values: { query: '校验' } } })
    const n3 = normalizeEffects(r3, opts)
    assert.equal(n3.violation, false, JSON.stringify(n3.issues))
    assert.ok(gid)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('@ 选人：切换成员与 @所有人 互斥、发言预填 @ 名字', async () => {
  const { dir, store } = freshStore()
  try {
    const g = store.createGroup({ name: '选人群', creatorId: 'owner', creatorTitle: '主人', includeCreator: false })
    store.addMembers(g.id, [{ sessionId: 'session-aaaa1111', title: '会话A' }, { sessionId: 'session-bbbb2222', title: '会话B' }])
    const panel = createHivePanel({}, store, { sessions: SESSIONS })
    const scope = { sessionId: 'session-owner' }
    const actv = (v) => panel.actions.act(scope, { value: v })
    actv({ t: 'goto', screen: 'mentionPick', groupId: g.id })
    let json = JSON.stringify(actv({ t: 'mentionToggle', sessionId: 'session-bbbb2222' }).patch.children)
    assert.ok(json.includes('当前将 @') && json.includes('会话B'), '应显示当前 @ 名单')
    json = JSON.stringify(actv({ t: 'mentionToggleAll' }).patch.children)
    assert.ok(json.includes('群内每个成员都会被唤醒'), '@所有人 应生效')
    const prompt = actv({ t: 'sayPrompt' })
    const textField = (prompt.fields || []).find((f) => f.name === 'text')
    assert.ok(textField && String(textField.default || '').includes('@所有人'), '发言输入框应预填 @所有人')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('群聊页分页：50 条消息时节点数不超 dsh-go 上限（120 节点 / 32KB）', () => {
  const { dir, store } = freshStore()
  try {
    const g = store.createGroup({ name: '长群', creatorId: 'owner', creatorTitle: '主人', includeCreator: false })
    for (let i = 0; i < 50; i += 1) {
      store.ownerSay(g.id, { text: `第 ${i + 1} 条消息 ${'填充'.repeat(120)}` })
    }
    const panel = createHivePanel({}, store, { sessions: SESSIONS })
    const scope = { sessionId: 'session-owner' }
    const r = panel.actions.act(scope, { value: { t: 'openGroup', groupId: g.id } })
    const tree = r.patch.children
    const nodes = countNodes(tree)
    const bytes = Buffer.byteLength(JSON.stringify(tree), 'utf8')
    assert.ok(nodes <= 120, `节点数 ${nodes} 超过 120`)
    assert.ok(bytes <= 32768, `字节 ${bytes} 超过 32768`)
    const json = JSON.stringify(tree)
    assert.ok(json.includes('第 1/'), '应显示页码')
    assert.ok(json.includes('长消息已折叠'), '长消息应折叠')
    // 翻到更早一页
    const r2 = panel.actions.act(scope, { value: { t: 'msgPage', delta: 1 } })
    assert.ok(JSON.stringify(r2.patch.children).includes('第 2/'), '翻页应生效')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

function countNodes(v) {
  if (v === null || typeof v !== 'object') return 0
  if (Array.isArray(v)) return v.reduce((n, x) => n + countNodes(x), 0)
  let n = typeof v.type === 'string' ? 1 : 0
  for (const [k, val] of Object.entries(v)) {
    if (k === 'style' || k === 'action' || k === 'args') continue
    n += countNodes(val)
  }
  return n
}

test('每次点进群聊都回到最新页；顺序正序（旧在上）且顶部有最新摘要', () => {
  const { dir, store } = freshStore()
  try {
    const g = store.createGroup({ name: '最新群', creatorId: 'owner', includeCreator: false })
    for (let i = 0; i < 60; i += 1) store.ownerSay(g.id, { text: `第 ${i + 1} 条` })
    const panel = createHivePanel({}, store, { sessions: SESSIONS })
    const scope = { sessionId: 'session-owner' }
    panel.actions.act(scope, { value: { t: 'openGroup', groupId: g.id } })
    panel.actions.act(scope, { value: { t: 'msgPage', delta: 1 } })
    const r2 = panel.actions.act(scope, { value: { t: 'msgPage', delta: 1 } })
    assert.ok(JSON.stringify(r2.patch.children).includes('第 3/'), '应翻到第 3 页')
    // 退出再进来 → 回到第 1 页
    const r3 = panel.actions.act(scope, { value: { t: 'openGroup', groupId: g.id } })
    const json = JSON.stringify(r3.patch.children)
    assert.ok(json.includes('第 1/'), '再进来应回到最新页')
    // 顶部有最新摘要（第 60 条）
    const callout = json.indexOf('最新 #')
    assert.ok(callout >= 0, '顶部应有最新消息摘要')
    // 正序：本页里第 45 条在前、第 60 条在后
    const i47 = json.lastIndexOf('第 47 条')
    const i60 = json.lastIndexOf('第 60 条')
    assert.ok(i47 >= 0 && i60 > i47, '正序：旧的在前、新的在后')
    assert.ok(json.includes('最新在下方'), '应提示最新在下方')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})
