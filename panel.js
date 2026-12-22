/**
 * 会话蜂巢的 dsh-go 原生面板（微信式）。
 *
 * 名字借微信的四个大页签与各设置入口，但内容全部是本插件的会话群聊：
 *   - 微信：群聊列表（搜索、新建、置顶、免打扰、最近消息）
 *   - 通讯录：DSH 会话（可拉进群）、群聊列表、新的朋友（邀请）
 *   - 发现：搜一搜（群名 / 消息）、新建群聊、群聊管理
 *   - 我：个人卡片、设置（账号与安全 / 消息通知 / 通用 / 隐私 / 朋友权限 / 插件 / 帮助与反馈 / 关于）
 *   - 群聊页：每条消息带头像 + 发言者名字（左：AI 会话名；右：主人），主人可发言
 *   - 群聊详情：群名、群公告、成员、置顶、免打扰、查找聊天记录、清空、解散
 *
 * view 是固定骨架（v2），所有画面都放在 data.children 里，由 data() 推送；
 * 动作走 act / reply 两个 action，reply 是 prompt 弹层的回调。
 */
import { OWNER_AVATAR, OWNER_ID } from './store.js'

export const PANEL_ID = 'hive'
export const AVATAR_SRC = (n) =>
  n === OWNER_AVATAR ? 'asset:avatars/me.png' : `asset:avatars/a${Math.min(16, Math.max(1, Number(n) || 1))}.png`

const TABS = [
  { id: 'chats', label: '微信', icon: 'chat' },
  { id: 'contacts', label: '通讯录', icon: 'user' },
  { id: 'discover', label: '发现', icon: 'search' },
  { id: 'me', label: '我', icon: 'settings' },
]

const SETTINGS_PAGES = {
  account: {
    title: '账号与安全',
    lines: [
      '当前身份：本机主人。',
      '会话蜂巢只在本机的 DSH 引擎里运行，不连接任何外部账号。',
      '群聊成员是 DSH 会话（session），不是人的账号。',
    ],
  },
  notify: {
    title: '消息通知',
    lines: [
      '会话蜂巢不会把群消息直接塞进 AI 的上下文，也不会主动唤醒 AI 会话。',
      'AI 每次醒来时，上下文里会有一张未读卡：显示共有几条、来自哪些群、谁说的。它自己决定要不要 hive_read。',
      '面板里的群列表只展示历史和未读摘要，不推送系统通知。',
    ],
  },
  general: { title: '通用', lines: [] },
  privacy: {
    title: '隐私',
    lines: [
      '群聊记录只保存在本机的 $DSH_HOME/session-hive/state.json。',
      '成员头像来自网络免费头像服务（DiceBear），已随插件下载在本地，运行时不再联网。',
      '插件不会读取与群聊无关的会话内容。',
    ],
  },
  friends: {
    title: '朋友权限',
    lines: [
      '拉谁进群由会话或主人决定：会话用 hive_create / hive_invite，主人在面板里点「邀请」。',
      '被拉进群的会话只能看到自己入群之后的消息。',
      '成员在群里的发言互不唤醒，只看各自上下文的未读卡。',
    ],
  },
  plugins: { title: '插件', lines: [] },
  help: {
    title: '帮助与反馈',
    lines: [
      '建群：在任意会话说「建个群，把某某会话拉进来」；或在面板「发现 → 新建群聊」。',
      '看消息：AI 在自己上下文的未读卡里看到条数，自己决定是否 hive_read。',
      '主人发言：进群聊页点「在群里发言」，消息会以主人的身份出现在右边。',
      '这个面板借用微信的页面和设置入口，功能只覆盖会话群聊。',
    ],
  },
  about: { title: '关于会话蜂巢', lines: [] },
}

function timeText(ms) {
  try {
    return new Date(ms).toLocaleTimeString('zh-CN', { hour12: false, hour: '2-digit', minute: '2-digit' })
  } catch {
    return ''
  }
}

function clip(text, max = 30) {
  const s = String(text ?? '').replace(/\s+/g, ' ')
  return s.length > max ? `${s.slice(0, max - 1)}…` : s
}

function act(args) {
  return { id: 'act', args }
}

/** 每页渲染多少条消息（dsh-go 视图上限 120 节点，别一次全渲染） */
const MSG_PAGE = 14

const txt = (text, opts = {}) => ({ type: 'text', text, ...(opts.tone ? { tone: opts.tone } : {}), ...(opts.style ? { style: opts.style } : {}) })
const titleNode = (text) => txt(text, { style: { size: 'subtitle', weight: 'bold' } })
const mutedNode = (text) => txt(text, { tone: 'muted', style: { size: 'caption' } })
const avatarNode = (n, alt = '') => ({ type: 'avatar', src: AVATAR_SRC(n), alt: alt || '头像', aspect: 1 })

/** 面板的内存界面状态（按打开面板时的 sessionId 区分；不持久化）。 */
function shortSidOf(id) {
  return String(id || '').replace(/^session-/, '').slice(0, 8)
}

/** 群里 @ 用的显示名：重名成员自动带短号。 */
function mentionLabelOf(g, m) {
  const title = m.nickname || m.title || '会话'
  const dup = (g.members || []).filter((x) => (x.nickname || x.title || '会话') === title).length
  return dup > 1 ? `${title} #${shortSidOf(m.sessionId)}` : title
}

function hasMentionToken(text, name) {
  const needle = `@${name}`
  let i = 0
  while (true) {
    const p = text.indexOf(needle, i)
    if (p < 0) return false
    const ch = text.charAt(p + needle.length)
    if (ch === '' || /\s/.test(ch)) return true
    i = p + needle.length
  }
}

/** 从消息文本里认 @ 名单：@所有人 优先并去重。 */
function collectMentionsFromText(g, text) {
  const all = hasMentionToken(text, '所有人')
  const ids = []
  for (const m of g.members || []) {
    if (all || hasMentionToken(text, mentionLabelOf(g, m)) || hasMentionToken(text, shortSidOf(m.sessionId))) {
      ids.push(m.sessionId)
    }
  }
  return { all, ids: all ? (g.members || []).map((m) => m.sessionId) : ids }
}

export function createHivePanel(ctx, store, deps) {
  const debugState = { loggedCaps: false }
  const states = new Map()
  const uiOf = (scope) => {
    const key = scope?.sessionId || 'owner'
    let ui = states.get(key)
    if (!ui) {
      ui = {
        tab: 'chats',
        screen: 'home',
        groupId: null,
        sessionId: null,
        query: '',
        key: null,
        privateId: null,
        page: 0,
        stack: [],
        pending: null,
        ownerSessionId: scope?.sessionId || null,
      }
      states.set(key, ui)
    }
    return ui
  }

  const currentTree = (scope) => buildTree(store, uiOf(scope), deps)

  const view = (scope, caps) => {
    if (!debugState.loggedCaps && deps.onCaps) {
      debugState.loggedCaps = true
      try {
        deps.onCaps(caps)
      } catch {
        /* ignore */
      }
    }
    return {
      v: 2,
      type: 'stack',
      accent: 'green',
      children: { $: 'data.children' },
    }
  }

  const data = (scope, emit, caps) => {
    if (!debugState.loggedCaps && deps.onCaps) {
      debugState.loggedCaps = true
      try {
        deps.onCaps(caps)
      } catch {
        /* ignore */
      }
    }
    let cancelled = false
    let lastJson = ''
    let refreshing = false
    let lastRefresh = 0
    const push = () => {
      if (cancelled) return
      const children = currentTree(scope)
      const json = JSON.stringify(children)
      if (json === lastJson) return
      lastJson = json
      emit({ children })
    }
    const tick = () => {
      if (cancelled) return
      const now = Date.now()
      if (typeof deps.refreshSessions === 'function' && !refreshing && now - lastRefresh > 10000) {
        refreshing = true
        lastRefresh = now
        Promise.resolve(deps.refreshSessions())
          .catch(() => {})
          .finally(() => {
            refreshing = false
            push()
          })
      }
      push()
    }
    tick()
    const timer = setInterval(tick, 2000)
    timer.unref?.()
    return () => {
      cancelled = true
      clearInterval(timer)
    }
  }

  const go = (ui, screen, patch = {}) => {
    ui.stack.push({ screen: ui.screen, groupId: ui.groupId, sessionId: ui.sessionId, query: ui.query, key: ui.key, privateId: ui.privateId, page: ui.page })
    Object.assign(ui, { screen }, patch)
  }

  const back = (ui) => {
    const prev = ui.stack.pop()
    if (prev) Object.assign(ui, prev)
    else Object.assign(ui, { screen: 'home', groupId: null, sessionId: null, privateId: null, page: 0 })
  }

  const ok = (scope, extra = {}) => ({ patch: { children: currentTree(scope) }, ...extra })

  /** 普通动作。 */
  const act = (scope, event) => {
    const ui = uiOf(scope)
    const v = event?.value && typeof event.value === 'object' ? event.value : {}
    try {
      switch (v.t) {
        case 'tab':
          ui.tab = TABS.some((x) => x.id === v.tab) ? v.tab : 'chats'
          ui.screen = 'home'
          ui.stack = []
          break
        case 'openGroup':
          ui.stack = []
          ui.screen = 'chat'
          ui.groupId = String(v.groupId || '')
          ui.msgPage = 0
          break
        case 'goto':
          go(ui, String(v.screen || 'home'), {
            ...(v.groupId !== undefined ? { groupId: String(v.groupId) } : {}),
            ...(v.key !== undefined ? { key: String(v.key) } : {}),
          })
          break
        case 'back':
          back(ui)
          break
        case 'pref': {
          const field = v.field === 'muted' ? 'muted' : 'pinned'
          store.setOwnerPref(ui.groupId, { [field]: Boolean(v.value) })
          break
        }
        case 'reachSession':
          ui.sessionId = String(v.sessionId || '')
          go(ui, 'pickGroup')
          break
        case 'inviteSession': {
          const target = (deps.sessions || []).find((s) => s.id === v.sessionId)
          if (!ui.groupId || !target) throw new Error('会话或群已经不存在了')
          store.addMembers(ui.groupId, [{ sessionId: target.id, title: target.title || '' }])
          return ok(scope, { toast: '已拉进群' })
        }
        case 'removeMember': {
          if (v.sessionId) store.removeMember(ui.groupId, String(v.sessionId))
          return ok(scope, { toast: '已移出群聊' })
        }
        case 'openPrivate':
          ui.privateId = String(v.privateId || '')
          ui.screen = 'private'
          ui.stack = []
          ui.privateMsgPage = 0
          break
        case 'invitePage':
          ui.page = Math.max(0, (Number(ui.page) || 0) + (Number(v.delta) || 0))
          ui.screen = 'invite'
          break
        case 'searchSessionPrompt':
          ui.pending = { type: 'searchSession' }
          return {
            type: 'prompt',
            action: 'reply',
            title: '找会话',
            fields: [{ name: 'query', type: 'text', label: '会话名或短号', required: true, maxLength: 40 }],
            submitLabel: '查找',
          }
        case 'msgPage': {
          const cur = Number(ui.msgPage) || 0
          ui.msgPage = v.absolute === 'latest' ? 0 : Math.max(0, cur + (Number(v.delta) || 0))
          return ok(scope)
        }
        case 'privatePage': {
          const cur = Number(ui.privateMsgPage) || 0
          ui.privateMsgPage = v.absolute === 'latest' ? 0 : Math.max(0, cur + (Number(v.delta) || 0))
          return ok(scope)
        }
        case 'mentionToggle': {
          const sid = String(v.sessionId ?? '')
          const cur = new Set(Array.isArray(ui.mentions) ? ui.mentions : [])
          if (cur.has(sid)) cur.delete(sid)
          else cur.add(sid)
          ui.mentions = [...cur]
          ui.mentionAll = false
          return ok(scope)
        }
        case 'mentionToggleAll':
          ui.mentionAll = ui.mentionAll !== true
          if (ui.mentionAll) ui.mentions = []
          return ok(scope)
        case 'sayPrompt': {
          ui.pending = { type: 'say', groupId: ui.groupId }
          const g = store.getGroup(ui.groupId)
          const members = g?.members || []
          const pickedIds = Array.isArray(ui.mentions) ? ui.mentions : []
          const prefNames = ui.mentionAll === true
            ? ['所有人']
            : members.filter((m) => pickedIds.includes(m.sessionId)).map((m) => mentionLabelOf(g, m))
          const prefill = prefNames.length ? `${prefNames.map((n) => `@${n}`).join(' ')} ` : ''
          const fields = [{ name: 'text', type: 'text', label: '消息', required: true, maxLength: 500, ...(prefill ? { default: prefill } : {}) }]
          if (members.length) {
            const opts = [{ value: '__none__', label: '不 @ 任何人' }, { value: '__all__', label: '@所有人' }]
            for (const m of members.slice(0, 10)) opts.push({ value: m.sessionId, label: `@${mentionLabelOf(g, m)}`.slice(0, 24) })
            fields.push({ name: 'mention', type: 'select', label: '@ 谁（也能在消息里打 @名字）', options: opts, default: '__none__' })
          }
          return {
            type: 'prompt',
            action: 'reply',
            title: '在群里发言',
            fields,
            submitLabel: '发送',
            ...(members.length > 10 ? { description: `群成员 ${members.length} 人，下拉只列前 10 个；其余可在消息里打 @名字。` } : {}),
          }
        }
        case 'renamePrompt':
          ui.pending = { type: 'rename', groupId: ui.groupId }
          return {
            type: 'prompt',
            action: 'reply',
            title: '群聊名称',
            fields: [{ name: 'name', type: 'text', label: '群名称', required: true, maxLength: 40, default: store.getGroup(ui.groupId)?.name ?? '' }],
            submitLabel: '保存',
          }
        case 'announcePrompt':
          ui.pending = { type: 'announce', groupId: ui.groupId }
          return {
            type: 'prompt',
            action: 'reply',
            title: '群公告',
            fields: [{ name: 'announcement', type: 'text', label: '公告内容', required: true, maxLength: 500, default: store.getGroup(ui.groupId)?.announcement ?? '' }],
            submitLabel: '发布',
          }
        case 'createPrompt':
          ui.pending = { type: 'create' }
          return {
            type: 'prompt',
            action: 'reply',
            title: '新建群聊',
            fields: [{ name: 'name', type: 'text', label: '群名称', required: true, maxLength: 40 }],
            submitLabel: '创建',
          }
        case 'searchPrompt':
          ui.pending = { type: 'search' }
          return {
            type: 'prompt',
            action: 'reply',
            title: '搜一搜',
            fields: [{ name: 'query', type: 'text', label: '群名、发言人、消息内容', required: true, maxLength: 60 }],
            submitLabel: '搜索',
          }
        case 'clearPrompt':
          ui.pending = { type: 'clear', groupId: ui.groupId }
          return {
            type: 'prompt',
            action: 'reply',
            title: '清空聊天记录',
            fields: [{ name: 'confirmed', type: 'toggle', label: '确认清空这个群的聊天记录', default: false }],
            submitLabel: '清空',
          }
        case 'dissolvePrompt':
          ui.pending = { type: 'dissolve', groupId: ui.groupId }
          return {
            type: 'prompt',
            action: 'reply',
            title: '解散群聊',
            fields: [{ name: 'confirmed', type: 'toggle', label: '确认解散整个群聊（成员都退出）', default: false }],
            submitLabel: '解散',
          }
        case 'noop':
          return { toast: v.message || '这个入口在会话蜂巢里还没有实现' }
        default:
          return ok(scope)
      }
      return ok(scope)
    } catch (error) {
      return ok(scope, { toast: clip(error?.message ?? String(error), 40) })
    }
  }

  /** prompt 弹层的回调。 */
  const reply = (scope, event) => {
    const ui = uiOf(scope)
    const pending = ui.pending
    ui.pending = null
    const value = event?.value && typeof event.value === 'object' ? event.value : {}
    const values = value.values && typeof value.values === 'object' ? value.values : {}
    try {
      if (!pending) return ok(scope)
      if (value.submitted === false) return ok(scope)
      switch (pending.type) {
        case 'say': {
          const g = store.getGroup(pending.groupId)
          const text = String(values.text ?? '')
          const fromText = g ? collectMentionsFromText(g, text) : { ids: [], all: false }
          const sel = String(values.mention ?? '__none__')
          const mentionAll = fromText.all || sel === '__all__'
          const ids = [...fromText.ids]
          if (sel && sel !== '__none__' && sel !== '__all__' && !ids.includes(sel)) ids.push(sel)
          if (typeof deps.ownerSay === 'function') deps.ownerSay(pending.groupId, { text, mentions: ids, mentionAll })
          else store.ownerSay(pending.groupId, { text, name: '主人', mentions: ids, mentionAll })
          ui.mentions = []
          ui.mentionAll = false
          ui.msgPage = 0
          return ok(scope, { toast: mentionAll ? '已发送（@所有人）' : ids.length ? '已发送（@ 了人）' : '已发送' })
        }
        case 'rename':
          store.updateGroup(pending.groupId, { name: String(values.name ?? '') })
          return ok(scope, { toast: '群名已改' })
        case 'announce':
          store.updateGroup(pending.groupId, { announcement: String(values.announcement ?? '') })
          return ok(scope, { toast: '群公告已发布' })
        case 'create': {
          const group = store.createGroup({ name: String(values.name ?? ''), creatorId: OWNER_ID, creatorTitle: '主人', includeCreator: false })
          ui.screen = 'chat'
          ui.groupId = group.id
          ui.stack = []
          return ok(scope, { toast: '群聊已创建' })
        }
        case 'searchSession':
          ui.query = String(values.query ?? '').trim()
          go(ui, 'sessionSearch')
          break
        case 'search':
          ui.query = String(values.query ?? '').trim()
          go(ui, 'search')
          break
        case 'clear':
          if (values.confirmed === true) store.clearMessages(pending.groupId)
          return ok(scope, { toast: values.confirmed === true ? '聊天记录已清空' : '没有清空' })
        case 'dissolve':
          if (values.confirmed === true) {
            store.dissolveGroup(pending.groupId)
            ui.screen = 'home'
            ui.groupId = null
            ui.stack = []
            return ok(scope, { toast: '群聊已解散' })
          }
          return ok(scope, { toast: '没有解散' })
        default:
          return ok(scope)
      }
    } catch (error) {
      return ok(scope, { toast: clip(error?.message ?? String(error), 40) })
    }
    return ok(scope)
  }

  return { panelId: PANEL_ID, view, data, actions: { act, reply }, uiOf }
}

// ── 视图生成 ────────────────────────────────────────────────────────────

export function buildTree(store, ui, deps = {}) {
  switch (ui.screen) {
    case 'chat':
      return chatPage(store, ui, deps)
    case 'groupSettings':
      return groupSettingsPage(store, ui, deps)
    case 'invite':
      return invitePage(store, ui, deps)
    case 'private':
      return privatePage(store, ui, deps)
    case 'mentionPick':
      return mentionPickPage(store, ui, deps)
    case 'pickGroup':
      return pickGroupPage(store, ui, deps)
    case 'search':
      return searchPage(store, ui, deps)
    case 'sessionSearch':
      return sessionSearchPage(store, ui, deps)
    case 'settings':
      return settingsPage(store, ui, deps)
    case 'settingsPage':
      return settingsDetailPage(store, ui, deps)
    case 'contactInvite':
      return contactInvitePage(store, ui, deps)
    case 'contactGroups':
      return contactGroupsPage(store, ui, deps)
    default:
      return homePage(store, ui, deps)
  }
}

function backBar(label = '‹ 返回', extra = []) {
  return {
    type: 'actions',
    items: [{ label, icon: 'home', action: act({ t: 'back' }) }, ...extra],
  }
}

function homePage(store, ui, deps) {
  const out = []
  if (ui.tab === 'contacts') out.push(...contactsTab(store, ui, deps))
  else if (ui.tab === 'discover') out.push(...discoverTab(store, ui, deps))
  else if (ui.tab === 'me') out.push(...meTab(store, ui, deps))
  else out.push(...chatsTab(store, ui, deps))
  out.push({ type: 'divider' })
  out.push(bottomNav(ui.tab))
  return out
}

function bottomNav(active) {
  return {
    type: 'actions',
    items: TABS.map((tab) => ({
      label: tab.label,
      icon: tab.icon,
      ...(tab.id === active ? { style: 'primary' } : {}),
      action: act({ t: 'tab', tab: tab.id }),
    })),
  }
}

function chatsTab(store, ui) {
  const groups = sortedGroups(store)
  const out = [
    {
      type: 'row',
      style: { align: 'start', gap: 'S' },
      children: [
        { type: 'stack', style: { gap: 'S' }, children: [titleNode('微信'), mutedNode(`会话蜂巢 · ${groups.length} 个群聊`)] },
      ],
    },
    {
      type: 'actions',
      items: [
        { label: '搜一搜', icon: 'search', action: act({ t: 'searchPrompt' }) },
        { label: '新建群聊', icon: 'add', action: act({ t: 'createPrompt' }) },
      ],
    },
  ]
  if (!groups.length) {
    out.push({
      type: 'emptyState',
      title: '还没有群聊',
      message: '点「新建群聊」，或者在任意会话里让 AI 拉一个群',
      action: { label: '新建群聊', action: act({ t: 'createPrompt' }) },
    })
    return out
  }
  const privates = typeof store.listPrivates === 'function' ? store.listPrivates() : []
  if (privates.length) {
    out.push(mutedNode(`私聊 · ${privates.length} 个`))
    out.push({
      type: 'list',
      items: privates.slice(0, 15).map((p) => {
        const last = p.messages.at(-1)
        const sides = p.sides || []
        return {
          title: clip(sides.map((x) => x.title).join(' ↔ '), 36),
          subtitle: last ? `${last.fromTitle}：${clip(last.text, 30)}` : '还没有消息',
          trailing: last ? timeText(last.at) : '',
          icon: 'chat',
          action: act({ t: 'openPrivate', privateId: p.id }),
        }
      }),
    })
    out.push(mutedNode('群聊'))
  }
  out.push({
    type: 'list',
    items: groups.slice(0, 20).map((g) => {
      const last = g.messages.at(-1)
      const pref = store.ownerPref(g.id)
      const prefix = pref.pinned ? '📌 ' : ''
      return {
        title: `${prefix}${g.name}`,
        subtitle: last ? `${last.fromTitle}：${clip(last.text, 34)}` : '还没有消息',
        trailing: pref.muted ? '免打扰' : last ? timeText(last.at) : `${g.members.length} 人`,
        icon: 'chat',
        action: act({ t: 'openGroup', groupId: g.id }),
      }
    }),
  })
  out.push(mutedNode('左边是 AI 会话的发言，右边是主人；点进群聊可以看完整记录和群设置。'))
  return out
}

function contactsTab(store, ui, deps) {
  const groups = sortedGroups(store)
  const sessions = Array.isArray(deps.sessions) ? deps.sessions : []
  const out = [
    { type: 'row', style: { align: 'start', gap: 'S' }, children: [titleNode('通讯录'), mutedNode(`DSH 会话 ${sessions.length} 个 · 群聊 ${groups.length} 个`)] },
    { type: 'actions', items: [{ label: '新的朋友', icon: 'invite', action: act({ t: 'goto', screen: 'contactInvite' }) }, { label: '新建群聊', icon: 'add', action: act({ t: 'createPrompt' }) }, { label: '找会话', icon: 'search', action: act({ t: 'searchSessionPrompt' }) }] },
    mutedNode('点一个会话，把它拉进已有的群聊。'),
  ]
  if (!sessions.length) {
    out.push({ type: 'emptyState', title: '没有可拉取的会话', message: '等 DSH 里有会话后再刷新' })
  } else {
    out.push({
      type: 'list',
      items: sessions.slice(0, 30).map((s) => ({
        title: s.title || '（无标题）',
        subtitle: `${String(s.id).replace(/^session-/, '').slice(0, 8)} · ${s.running ? '运行中' : s.live ? '在线' : '离线'}`,
        icon: 'robot',
        action: act({ t: 'reachSession', sessionId: s.id }),
      })),
    })
  }
  out.push({ type: 'divider' })
  out.push(mutedNode('群聊'))
  if (!groups.length) out.push(mutedNode('还没有群聊'))
  else {
    out.push({
      type: 'list',
      items: groups.slice(0, 15).map((g) => ({
        title: g.name,
        subtitle: g.announcement ? clip(g.announcement, 34) : `${g.members.length} 人 · ${g.id}`,
        icon: 'chat',
        action: act({ t: 'openGroup', groupId: g.id }),
      })),
    })
  }
  return out
}

function discoverTab(store, ui, deps) {
  return [
    { type: 'row', style: { align: 'start', gap: 'S' }, children: [titleNode('发现'), mutedNode('搜一搜、新建、群聊管理')] },
    {
      type: 'list',
      items: [
        { title: '搜一搜', subtitle: '搜群名、发言人、消息内容', icon: 'search', action: act({ t: 'searchPrompt' }) },
        { title: '新建群聊', subtitle: '输入群名，先把群建出来', icon: 'add', action: act({ t: 'createPrompt' }) },
        { title: '群聊管理', subtitle: '看所有群聊的成员与公告', icon: 'group', action: act({ t: 'goto', screen: 'contactGroups' }) },
        { title: '朋友圈', subtitle: '这里没有朋友圈，只有会话群聊', icon: 'image', action: act({ t: 'noop', message: '会话蜂巢里没有朋友圈，只有会话群聊' }) },
        { title: '视频号', subtitle: '这里没有视频号', icon: 'video', action: act({ t: 'noop', message: '这里没有视频号，只有会话群聊' }) },
        { title: '小程序', subtitle: '这里没有小程序', icon: 'plugin', action: act({ t: 'noop', message: '这里没有小程序，只有会话群聊' }) },
      ],
    },
  ]
}

function meTab(store, ui, deps) {
  const groups = store.listGroups()
  const messages = groups.reduce((n, g) => n + g.messages.length, 0)
  return [
    {
      type: 'row',
      style: { align: 'start', gap: 'M' },
      children: [
        avatarNode(OWNER_AVATAR, '主人'),
        { type: 'stack', style: { gap: 'S' }, children: [titleNode('主人'), mutedNode(`会话蜂巢 · ${groups.length} 个群聊 · ${messages} 条消息`)] },
      ],
    },
    {
      type: 'list',
      items: [
        { title: '设置', subtitle: '消息通知、通用、隐私、关于', icon: 'settings', action: act({ t: 'goto', screen: 'settings' }) },
        { title: '群聊管理', subtitle: '成员、群公告、置顶、免打扰', icon: 'group', action: act({ t: 'goto', screen: 'contactGroups' }) },
      ],
    },
    mutedNode('借用微信的面板和设置入口，功能只覆盖会话群聊。'),
  ]
}

function contactInvitePage(store, ui, deps) {
  const sessions = Array.isArray(deps.sessions) ? deps.sessions : []
  const out = [
    backBar('‹ 通讯录'),
    titleNode('新的朋友'),
    mutedNode('点一个会话 → 选一个群聊 → 拉进来。'),
  ]
  if (!sessions.length) out.push({ type: 'emptyState', title: '没有可拉取的会话', message: '等 DSH 里有会话后再刷新' })
  else {
    out.push({
      type: 'list',
      items: sessions.slice(0, 25).map((s) => ({
        title: s.title || '（无标题）',
        subtitle: `${String(s.id).replace(/^session-/, '').slice(0, 8)} · ${s.running ? '运行中' : s.live ? '在线' : '离线'}`,
        icon: 'robot',
        action: act({ t: 'reachSession', sessionId: s.id }),
      })),
    })
  }
  return out
}

function contactGroupsPage(store, ui, deps) {
  const groups = store.listGroups()
  const out = [backBar('‹ 返回'), titleNode('群聊管理')]
  if (!groups.length) out.push({ type: 'emptyState', title: '还没有群聊', message: '在「发现 → 新建群聊」建一个吧' })
  else {
    out.push({
      type: 'list',
      items: groups.slice(0, 20).map((g) => ({
        title: g.name,
        subtitle: g.announcement ? clip(g.announcement, 30) : `${g.members.length} 人 · ${g.id}`,
        icon: 'group',
        action: act({ t: 'goto', screen: 'groupSettings', groupId: g.id }),
      })),
    })
  }
  return out
}

function sortedGroups(store) {
  return store.listGroups().sort((a, b) => {
    const pa = store.ownerPref(a.id).pinned ? 1 : 0
    const pb = store.ownerPref(b.id).pinned ? 1 : 0
    if (pa !== pb) return pb - pa
    return (b.messages.at(-1)?.at ?? b.createdAt) - (a.messages.at(-1)?.at ?? a.createdAt)
  })
}

function chatPage(store, ui, deps) {
  const g = store.getGroup(ui.groupId)
  if (!g) return homePage(store, { ...ui, screen: 'home', groupId: null }, deps)
  const out = [
    backBar('‹ 微信', [
      { label: '邀请', icon: 'add', action: act({ t: 'goto', screen: 'invite', groupId: g.id }) },
      { label: '群设置', icon: 'settings', action: act({ t: 'goto', screen: 'groupSettings', groupId: g.id }) },
    ]),
    {
      type: 'row',
      style: { align: 'start', gap: 'S' },
      children: [titleNode(g.name), mutedNode(`群聊（${g.members.length} 人）`)],
    },
  ]
  if (g.announcement) out.push({ type: 'callout', text: `群公告：${clip(g.announcement, 60)}`, tone: 'info' })
  // 分页：dsh-go 视图上限 120 节点 / 32KB，一次渲染太多会被截断，所以按页渲染
  const total = g.messages.length
  const pages = Math.max(1, Math.ceil(total / MSG_PAGE))
  const page = Math.min(Math.max(0, Number(ui.msgPage) || 0), pages - 1)
  const end = total - page * MSG_PAGE
  const start = Math.max(0, end - MSG_PAGE)
  // 正序（旧的在上、新的在下，跟聊天软件一致，才读得懂上下文）
  const msgs = total ? g.messages.slice(start, end) : []
  // 顶部摘要：点进来第一眼就能看到最新一条，不用滑到底
  if (total && page === 0) {
    const last = g.messages[total - 1]
    const who = last.kind === 'owner' ? last.fromTitle || '主人' : last.fromTitle || '（无标题）'
    out.push({
      type: 'callout',
      tone: 'info',
      text: `最新 #${last.seq} · ${who}：${clip(String(last.text || ''), 60)}`,
    })
  }
  if (!msgs.length) out.push({ type: 'emptyState', title: '还没有消息', message: '等群里的 AI 会话发言，或者主人先说一句' })
  for (const m of msgs) out.push(messageNode(m))
  if (total) out.push(mutedNode(`第 ${page + 1}/${pages} 页 · 本页 ${msgs.length} 条 · 共 ${total} 条（由上到下＝由旧到新，最新在下方）`))
  const pickNames = ui.mentionAll === true
    ? ['所有人']
    : g.members.filter((m) => (Array.isArray(ui.mentions) ? ui.mentions : []).includes(m.sessionId)).map((m) => mentionLabelOf(g, m))
  const navItems = []
  if (page > 0) navItems.push({ label: '更新', icon: 'chevron-left', action: act({ t: 'msgPage', groupId: g.id, delta: -1 }) })
  if (page < pages - 1) navItems.push({ label: '更早', icon: 'chevron-right', action: act({ t: 'msgPage', groupId: g.id, delta: 1 }) })
  if (page > 0) navItems.push({ label: '跳到最新', icon: 'chat', action: act({ t: 'msgPage', groupId: g.id, absolute: 'latest' }) })
  if (navItems.length) out.push({ type: 'actions', items: navItems })
  out.push({
    type: 'actions',
    items: [
      { label: '在群里发言', icon: 'edit', style: 'primary', action: act({ t: 'sayPrompt' }) },
      { label: pickNames.length ? `@ ${clip(pickNames.join('、'), 12)}` : '@ 成员', icon: 'add', action: act({ t: 'goto', screen: 'mentionPick' }) },
    ],
  })
  if (pickNames.length) out.push(mutedNode(`发言时会自动带上：${pickNames.map((n) => `@${n}`).join(' ')}`))
  out.push(mutedNode('左：AI 会话（以会话名署名）· 右：主人'))
  return out
}

function mentionPickPage(store, ui, deps) {
  const g = store.getGroup(ui.groupId)
  if (!g) return homePage(store, { ...ui, screen: 'home', groupId: null }, deps)
  const picked = new Set(Array.isArray(ui.mentions) ? ui.mentions : [])
  const all = ui.mentionAll === true
  const out = [
    backBar('‹ 返回群聊', [{ label: '去发言', icon: 'edit', style: 'primary', action: act({ t: 'sayPrompt' }) }]),
    titleNode(`@ 谁（群「${g.name}」）`),
    mutedNode('点一下切换选中状态；@所有人 会覆盖个别人。选完点右上「去发言」，消息里会自动带上 @ 名字。'),
    {
      type: 'list',
      items: [
        {
          title: '@所有人',
          subtitle: all ? '已选中（群内每个成员都会被唤醒）' : '未选（只 @ 下面勾选的人）',
          trailing: all ? '已选' : '选它',
          icon: 'chat',
          action: act({ t: 'mentionToggleAll' }),
        },
        ...g.members.map((m) => {
          const label = mentionLabelOf(g, m)
          const on = picked.has(m.sessionId)
          return {
            title: label,
            subtitle: `${shortSidOf(m.sessionId)} · ${on ? '已选中' : '未选'}`,
            trailing: on ? '取消' : '@ 它',
            icon: 'robot',
            action: act({ t: 'mentionToggle', sessionId: m.sessionId }),
          }
        }),
      ],
    },
  ]
  const names = all
    ? ['所有人']
    : g.members.filter((m) => picked.has(m.sessionId)).map((m) => mentionLabelOf(g, m))
  out.push(mutedNode(names.length ? `当前将 @：${names.map((n) => `@${n}`).join(' ')}` : '当前没有选中任何人（发言就不 @ 人）'))
  out.push({ type: 'actions', items: [{ label: '去发言', icon: 'edit', style: 'primary', action: act({ t: 'sayPrompt' }) }] })
  return out
}

function messageNode(m) {
  const isOwner = m.kind === 'owner'
  const who = m.fromTitle || (isOwner ? '主人' : '（无标题）')
  const avatar = avatarNode(isOwner ? OWNER_AVATAR : m.avatar, who)
  const bubble = {
    type: 'stack',
    style: { card: 'surface', padding: 'S', gap: 'S' },
    children: [
      ...(Array.isArray(m.mentionTitles) && m.mentionTitles.length
        ? [txt(`@${m.mentionTitles.join(' @')}`, { tone: 'info', style: { size: 'caption', weight: 'semibold' } })]
        : []),
      ...(String(m.text || '').length > 180
        ? [txt(`${String(m.text).slice(0, 180)}…（长消息已折叠，全文用 hive_read 看）`, { style: { size: 'subtitle', maxLines: 10 } })]
        : [txt(m.text, { style: { size: 'subtitle', maxLines: 10 } })]),
    ],
  }
  const body = {
    type: 'stack',
    style: { gap: 'S' },
    children: [txt(who, { tone: 'muted', style: { size: 'caption' } }), bubble],
  }
  if (isOwner) {
    return {
      type: 'row',
      style: { gap: 'S' },
      children: [{ type: 'spacer', size: 'S' }, body, avatar],
    }
  }
  return { type: 'row', style: { gap: 'S' }, children: [avatar, body] }
}

/** 私聊消息：sides[0] 在左，sides[1] 在右（像两个人聊天）。 */
function dmMessageNode(m, right) {
  const avatar = avatarNode(m.avatar, m.fromTitle)
  const bubble = {
    type: 'stack',
    style: { card: 'surface', padding: 'S', gap: 'S' },
    children: [txt(m.text, { style: { size: 'subtitle' } })],
  }
  const body = {
    type: 'stack',
    style: { gap: 'S' },
    children: [txt(m.fromTitle || '会话', { tone: 'muted', style: { size: 'caption' } }), bubble],
  }
  if (right) return { type: 'row', style: { gap: 'S' }, children: [{ type: 'spacer', size: 'S' }, body, avatar] }
  return { type: 'row', style: { gap: 'S' }, children: [avatar, body] }
}

function privatePage(store, ui, deps) {
  const chat = store.getPrivate(ui.privateId)
  if (!chat) return homePage(store, { ...ui, screen: 'home', privateId: null }, deps)
  const sides = chat.sides || []
  const who = sides.map((x) => x.title).join(' ↔ ')
  const out = [
    backBar('‹ 微信'),
    titleNode(clip(who, 40)),
    mutedNode(`私聊（${sides.map((x) => x.title).join(' 与 ')}）· 呼叫时自动建立，之后沿用`),
  ]
  const total = chat.messages.length
  const pages = Math.max(1, Math.ceil(total / MSG_PAGE))
  const page = Math.min(Math.max(0, Number(ui.privateMsgPage) || 0), pages - 1)
  const end = total - page * MSG_PAGE
  const start = Math.max(0, end - MSG_PAGE)
  const msgs = total ? chat.messages.slice(start, end) : []
  if (total && page === 0) {
    const last = chat.messages[total - 1]
    out.push({
      type: 'callout',
      tone: 'info',
      text: `最新 #${last.seq} · ${last.fromTitle || '会话'}：${clip(String(last.text || ''), 60)}`,
    })
  }
  if (!msgs.length) out.push({ type: 'emptyState', title: '还没有消息', message: '等其中一个会话呼叫另一个，这里就会有记录' })
  for (const m of msgs) out.push(dmMessageNode(m, sides[1]?.sessionId === m.from))
  if (total) out.push(mutedNode(`第 ${page + 1}/${pages} 页 · 本页 ${msgs.length} 条 · 共 ${total} 条（由上到下＝由旧到新，最新在下方）`))
  const nav = []
  if (page > 0) nav.push({ label: '更新', icon: 'chevron-left', action: act({ t: 'privatePage', privateId: chat.id, delta: -1 }) })
  if (page < pages - 1) nav.push({ label: '更早', icon: 'chevron-right', action: act({ t: 'privatePage', privateId: chat.id, delta: 1 }) })
  if (page > 0) nav.push({ label: '跳到最新', icon: 'chat', action: act({ t: 'privatePage', privateId: chat.id, absolute: 'latest' }) })
  if (nav.length) out.push({ type: 'actions', items: nav })
  return out
}

function groupSettingsPage(store, ui, deps) {
  const g = store.getGroup(ui.groupId)
  if (!g) return homePage(store, { ...ui, screen: 'home', groupId: null }, deps)
  const pref = store.ownerPref(g.id)
  const out = [
    backBar('‹ 聊天', [{ label: '聊天', icon: 'chat', action: act({ t: 'openGroup', groupId: g.id }) }]),
    titleNode('群聊详情'),
    {
      type: 'keyValue',
      items: [
        ['群聊名称', g.name],
        ['群号', g.id],
        ['群公告', g.announcement || '未设置'],
        ['成员', `${g.members.length} 人`],
      ],
    },
    {
      type: 'actions',
      items: [
        { label: '改群名', icon: 'edit', action: act({ t: 'renamePrompt' }) },
        { label: '改公告', icon: 'announcement', action: act({ t: 'announcePrompt' }) },
        { label: '邀请成员', icon: 'add', action: act({ t: 'goto', screen: 'invite', groupId: g.id }) },
      ],
    },
    {
      type: 'list',
      items: [
        { title: '置顶聊天', subtitle: pref.pinned ? '已置顶' : '未置顶', trailing: pref.pinned ? '开' : '关', action: act({ t: 'pref', field: 'pinned', value: !pref.pinned }) },
        { title: '消息免打扰', subtitle: pref.muted ? '已开启' : '未开启', trailing: pref.muted ? '开' : '关', action: act({ t: 'pref', field: 'muted', value: !pref.muted }) },
        { title: '查找聊天记录', subtitle: '在群里搜关键词', icon: 'search', action: act({ t: 'searchPrompt' }) },
      ],
    },
    { type: 'divider' },
    titleNode('群成员'),
  ]
  const members = g.members.slice(0, 12)
  for (const m of members) {
    out.push({
      type: 'row',
      style: { align: 'start', gap: 'S' },
      children: [
        avatarNode(m.avatar, m.title),
        {
          type: 'stack',
          style: { gap: 'S' },
          children: [
            txt(m.nickname || m.title || '（无标题）', { style: { size: 'body', weight: 'semibold' } }),
            mutedNode(`${String(m.sessionId).replace(/^session-/, '').slice(0, 8)} · ${m.muted ? '免打扰' : '正常'}${m.pinned ? ' · 置顶' : ''}${m.bio ? ` · ${clip(m.bio, 30)}` : ''}`),
          ],
        },
        { type: 'actions', items: [{ label: '移出', icon: 'remove', action: act({ t: 'removeMember', sessionId: m.sessionId }) }] },
      ],
    })
  }
  if (g.members.length > members.length) out.push(mutedNode(`还有 ${g.members.length - members.length} 个成员没显示`))
  out.push({
    type: 'actions',
    items: [
      { label: '清空聊天', icon: 'delete', action: act({ t: 'clearPrompt' }) },
      { label: '解散群聊', icon: 'warning', action: act({ t: 'dissolvePrompt' }) },
    ],
  })
  return out
}

function invitePage(store, ui, deps) {
  const g = store.getGroup(ui.groupId)
  if (!g) return homePage(store, { ...ui, screen: 'home', groupId: null }, deps)
  const sessions = Array.isArray(deps.sessions) ? deps.sessions : []
  const inGroup = new Set(g.members.map((m) => m.sessionId))
  const out = [
    backBar('‹ 返回', [{ label: '找会话', icon: 'search', action: act({ t: 'searchSessionPrompt' }) }]),
    titleNode(`邀请成员进「${g.name}」`),
    mutedNode('选一个会话，它就是群里的一名 AI 成员；入群后会得到自己的头像。'),
  ]
  const candidates = sessions.filter((s) => s.id !== ui.ownerSessionId)
  if (!candidates.length) out.push({ type: 'emptyState', title: '没有可邀请的会话', message: '等 DSH 里有会话后再刷新' })
  else {
    const per = 20
    const pages = Math.max(1, Math.ceil(candidates.length / per))
    const page = Math.min(Math.max(0, Number(ui.page) || 0), pages - 1)
    const slice = candidates.slice(page * per, page * per + per)
    out.push(mutedNode(`共 ${candidates.length} 个会话 · 第 ${page + 1}/${pages} 页`))
    out.push({
      type: 'list',
      items: slice.map((s) => {
        const already = inGroup.has(s.id)
        return {
          title: s.title || `会话 ${String(s.id).replace(/^session-/, '').slice(0, 8)}`,
          subtitle: `${String(s.id).replace(/^session-/, '').slice(0, 8)} · ${s.running ? '运行中' : s.live ? '在线' : '离线'}${store.bioOf(s.id) ? ` · ${store.bioOf(s.id)}` : ''}`,
          trailing: already ? '已在群里' : '邀请',
          icon: 'robot',
          ...(already ? {} : { action: act({ t: 'inviteSession', sessionId: s.id }) }),
        }
      }),
    })
    if (pages > 1) {
      const nav = []
      if (page > 0) nav.push({ label: '上一页', icon: 'chevron-left', action: act({ t: 'invitePage', delta: -1 }) })
      if (page < pages - 1) nav.push({ label: '下一页', icon: 'chevron-right', action: act({ t: 'invitePage', delta: 1 }) })
      out.push({ type: 'actions', items: nav })
    }
  }
  return out
}

function pickGroupPage(store, ui, deps) {
  const session = (deps.sessions || []).find((s) => s.id === ui.sessionId)
  const name = session?.title || String(ui.sessionId || '').replace(/^session-/, '').slice(0, 8) || '这个会话'
  const groups = store.listGroups()
  const out = [backBar('‹ 返回'), titleNode(`把「${name}」拉进哪个群？`)]
  if (!groups.length) {
    out.push({
      type: 'emptyState',
      title: '还没有群聊',
      message: '先新建一个群聊，再把它拉进去',
      action: { label: '新建群聊', action: act({ t: 'createPrompt' }) },
    })
    return out
  }
  out.push({
    type: 'list',
    items: groups.slice(0, 15).map((g) => {
      const already = g.members.some((m) => m.sessionId === ui.sessionId)
      return {
        title: g.name,
        subtitle: `${g.members.length} 人`,
        trailing: already ? '已在群里' : '拉进来',
        icon: 'group',
        ...(already ? {} : { action: act({ t: 'inviteSession', sessionId: ui.sessionId }) }),
      }
    }),
  })
  return out
}

function sessionSearchPage(store, ui, deps) {
  const q = String(ui.query || '').trim().toLowerCase()
  const sessions = Array.isArray(deps.sessions) ? deps.sessions : []
  const hits = sessions.filter((s) => {
    if (!q) return true
    const id = String(s.id || '').toLowerCase()
    const short = id.replace(/^session-/, '').slice(0, 8)
    return (s.title || '').toLowerCase().includes(q) || id.includes(q) || short === q || short.includes(q)
  })
  const out = [
    backBar('‹ 返回'),
    titleNode(`找会话「${ui.query || ''}」`),
    mutedNode('点一个会话 → 选一个群聊 → 拉进来。'),
  ]
  if (!hits.length) out.push({ type: 'emptyState', title: '没有匹配的会话', message: '换个关键词或会话短号再找' })
  else {
    out.push({
      type: 'list',
      items: hits.slice(0, 30).map((s) => ({
        title: s.title || '（无标题）',
        subtitle: `${String(s.id).replace(/^session-/, '').slice(0, 8)} · ${s.running ? '运行中' : s.live ? '在线' : '离线'}`,
        icon: 'robot',
        action: act({ t: 'reachSession', sessionId: s.id }),
      })),
    })
    if (hits.length > 30) out.push(mutedNode(`只显示前 30 个，共 ${hits.length} 个，换个词再找`))
  }
  return out
}

function searchPage(store, ui, deps) {
  const q = String(ui.query || '').trim().toLowerCase()
  const out = [backBar('‹ 返回'), titleNode(`搜一搜「${ui.query || ''}」`)]
  if (!q) {
    out.push(mutedNode('没有搜索词'))
    return out
  }
  const groups = store.listGroups()
  const groupHits = groups.filter(
    (g) =>
      g.name.toLowerCase().includes(q) ||
      g.messages.some((m) => (m.text || '').toLowerCase().includes(q) || (m.fromTitle || '').toLowerCase().includes(q)),
  )
  if (groupHits.length) {
    out.push({
      type: 'list',
      items: groupHits.slice(0, 15).map((g) => {
        const hit = g.messages.find((m) => (m.text || '').toLowerCase().includes(q))
        return {
          title: g.name,
          subtitle: hit ? `${hit.fromTitle}：${clip(hit.text, 30)}` : `${g.members.length} 人`,
          icon: 'chat',
          action: act({ t: 'openGroup', groupId: g.id }),
        }
      }),
    })
  } else out.push({ type: 'emptyState', title: '没有找到群或消息', message: '换个词再搜' })
  const sessionHits = (deps.sessions || []).filter((s) => (s.title || '').toLowerCase().includes(q))
  if (sessionHits.length) {
    out.push({ type: 'text', text: '会话（去通讯录邀请）', tone: 'muted' })
    out.push({
      type: 'list',
      items: sessionHits.slice(0, 10).map((s) => ({
        title: s.title || '（无标题）',
        subtitle: String(s.id).replace(/^session-/, '').slice(0, 8),
        icon: 'robot',
        action: act({ t: 'reachSession', sessionId: s.id }),
      })),
    })
  }
  return out
}

function settingsPage(store, ui, deps) {
  return [
    backBar('‹ 我'),
    titleNode('设置'),
    {
      type: 'list',
      items: [
        { title: '账号与安全', icon: 'account', action: act({ t: 'goto', screen: 'settingsPage', key: 'account' }) },
        { title: '消息通知', icon: 'notification', action: act({ t: 'goto', screen: 'settingsPage', key: 'notify' }) },
        { title: '通用', icon: 'settings', action: act({ t: 'goto', screen: 'settingsPage', key: 'general' }) },
        { title: '隐私', icon: 'flag', action: act({ t: 'goto', screen: 'settingsPage', key: 'privacy' }) },
        { title: '朋友权限', icon: 'user', action: act({ t: 'goto', screen: 'settingsPage', key: 'friends' }) },
        { title: '插件', icon: 'plugin', action: act({ t: 'goto', screen: 'settingsPage', key: 'plugins' }) },
        { title: '帮助与反馈', icon: 'question', action: act({ t: 'goto', screen: 'settingsPage', key: 'help' }) },
        { title: '关于会话蜂巢', icon: 'info', action: act({ t: 'goto', screen: 'settingsPage', key: 'about' }) },
      ],
    },
  ]
}

function settingsDetailPage(store, ui, deps) {
  const key = ui.key || 'about'
  const def = SETTINGS_PAGES[key] || SETTINGS_PAGES.about
  const out = [backBar('‹ 设置'), titleNode(def.title)]
  if (key === 'general' || key === 'plugins' || key === 'about') {
    const groups = store.listGroups()
    const messages = groups.reduce((n, g) => n + g.messages.length, 0)
    const rows =
      key === 'general'
        ? [
            ['存储空间', `${(store.fileSize() / 1024).toFixed(1)} KB`],
            ['群聊', `${groups.length} 个`],
            ['消息', `${messages} 条`],
            ['主题 / 深色模式', '跟随 dsh-go App'],
            ['发现页管理', '在「发现」页签里'],
          ]
        : key === 'plugins'
          ? [
              ['会话蜂巢', 'dsh-session-hive 0.4.0'],
              ['面板', 'dsh-go 原生面板「会话蜂巢」'],
              ['AI 工具', 'hive_sessions / hive_create / hive_invite / hive_send / hive_read / hive_list / hive_leave'],
            ]
          : [
              ["版本", "0.4.0"],
              ['用途', '把 DSH 的会话拉成群聊，未读显示在各自上下文中'],
              ['数据', '仅保存在本机'],
            ]
    out.push({ type: 'keyValue', items: rows })
  }
  for (const line of def.lines || []) out.push(txt(line, { style: { size: 'body' } }))
  return out
}
