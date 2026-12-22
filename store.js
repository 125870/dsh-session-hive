/**
 * 会话蜂巢的数据层（纯本地文件，不依赖宿主服务，便于单测）。
 *
 * 状态文件结构：
 *   {
 *     version: 1,
 *     groups: {
 *       "g-xxxxxx": {
 *         id, name, announcement, createdAt, createdBy,
 *         nextSeq,                 // 下一条消息的序号
 *         members: [{ sessionId, title, avatar, joinedAt, joinedBy, lastRead, pinned, muted, nickname }],
 *         messages: [{ seq, from, fromTitle, avatar, text, at, kind }]   // kind: agent | owner
 *       }
 *     }
 *   }
 */
import { existsSync, mkdirSync, readFileSync, renameSync, statSync, writeFileSync } from 'node:fs'
import { dirname } from 'node:path'
import { randomBytes } from 'node:crypto'

export const STATE_VERSION = 1
/** 头像池大小（assets/avatars/a1.png … a16.png） */
export const AVATAR_COUNT = 16
/** 主人在群聊里显示的头像编号（0 = assets/avatars/me.png） */
export const OWNER_AVATAR = 0
export const OWNER_ID = 'owner'

function hashString(value) {
  let h = 2166136261 >>> 0
  const s = String(value)
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i)
    h = Math.imul(h, 16777619) >>> 0
  }
  return h >>> 0
}

export class HiveStore {
  constructor(file, options = {}) {
    this.file = file
    this.maxMessages = Number.isFinite(options.maxMessages) ? options.maxMessages : 500
    /** 每次数据变化自增，面板用它判断要不要重新推送 */
    this.revision = 0
    this.state = this.#load()
    this.#normalize()
  }

  #load() {
    try {
      if (!existsSync(this.file)) return { version: STATE_VERSION, groups: {} }
      const parsed = JSON.parse(readFileSync(this.file, 'utf8'))
      if (
        parsed &&
        parsed.version === STATE_VERSION &&
        parsed.groups &&
        typeof parsed.groups === 'object' &&
        !Array.isArray(parsed.groups)
      ) {
        return parsed
      }
    } catch {
      /* 文件损坏就当空状态，原文件在下次保存时被覆盖（不在这里删） */
    }
    return { version: STATE_VERSION, groups: {} }
  }

  /** 给旧版本留下的数据补齐新字段（头像、置顶、免打扰、昵称、群公告）。 */
  #normalize() {
    if (!this.state.ownerPrefs || typeof this.state.ownerPrefs !== 'object') this.state.ownerPrefs = {}
    if (!this.state.privates || typeof this.state.privates !== 'object') this.state.privates = {}
    if (!this.state.viewPrefs || typeof this.state.viewPrefs !== 'object') this.state.viewPrefs = {}
    if (!this.state.profiles || typeof this.state.profiles !== 'object') this.state.profiles = {}
    for (const [sid, prof] of Object.entries(this.state.profiles)) {
      if (!prof || typeof prof !== 'object' || typeof prof.bio !== 'string') delete this.state.profiles[sid]
    }
    for (const chat of Object.values(this.state.privates)) {
      if (!Array.isArray(chat.messages)) chat.messages = []
      if (!Array.isArray(chat.sides)) chat.sides = []
      if (!Number.isFinite(chat.nextSeq)) chat.nextSeq = (chat.messages.at(-1)?.seq ?? 0) + 1
    }
    for (const g of Object.values(this.state.groups)) {
      if (!Array.isArray(g.members)) g.members = []
      if (!Array.isArray(g.messages)) g.messages = []
      if (typeof g.announcement !== 'string') g.announcement = ''
      g.nextSeq = Number.isFinite(g.nextSeq) ? g.nextSeq : (g.messages.at(-1)?.seq ?? 0) + 1
      for (const m of g.members) {
        if (!Number.isFinite(m.avatar)) m.avatar = this.#avatarFor(g, m.sessionId)
        if (typeof m.pinned !== 'boolean') m.pinned = false
        if (typeof m.muted !== 'boolean') m.muted = false
        if (typeof m.nickname !== 'string') m.nickname = ''
        if (!Number.isFinite(m.lastRead)) m.lastRead = 0
      }
    }
  }

  #avatarFor(group, sessionId) {
    const used = new Set(group.members.map((m) => m.avatar))
    const base = hashString(sessionId)
    for (let i = 0; i < AVATAR_COUNT; i++) {
      const n = ((base + i) % AVATAR_COUNT) + 1
      if (!used.has(n)) return n
    }
    return (base % AVATAR_COUNT) + 1
  }

  #save() {
    mkdirSync(dirname(this.file), { recursive: true })
    const tmp = `${this.file}.tmp-${process.pid}`
    writeFileSync(tmp, `${JSON.stringify(this.state, null, 2)}\n`, 'utf8')
    renameSync(tmp, this.file)
    this.revision += 1
  }

  #newGroupId() {
    for (let i = 0; i < 20; i++) {
      const id = `g-${randomBytes(3).toString('hex')}`
      if (!this.state.groups[id]) return id
    }
    throw new Error('群号生成失败，请重试')
  }

  listGroups() {
    return Object.values(this.state.groups).map((g) => this.#view(g))
  }

  getGroup(id) {
    const g = this.state.groups[id]
    return g ? this.#view(g) : null
  }

  #view(g) {
    return {
      ...g,
      members: g.members.map((m) => ({ ...m, bio: this.bioOf(m.sessionId) })),
      messages: g.messages.map((m) => ({ ...m })),
    }
  }

  /** 按 群号 / 精确群名 / 唯一子串 找群。 */
  resolveGroup(ref) {
    const q = String(ref ?? '').trim()
    if (!q) throw new Error('缺少 group（群号或群名）')
    const groups = Object.values(this.state.groups)
    const byId = groups.find((g) => g.id === q)
    if (byId) return byId
    const exact = groups.filter((g) => g.name === q)
    if (exact.length === 1) return exact[0]
    if (exact.length > 1) {
      throw new Error(`同名群「${q}」有 ${exact.length} 个，请用群号：${exact.map((g) => g.id).join('、')}`)
    }
    const sub = groups.filter((g) => g.name.includes(q) || g.id.includes(q))
    if (sub.length === 1) return sub[0]
    if (sub.length > 1) {
      throw new Error(`「${q}」匹配到多个群：${sub.map((g) => `${g.id}（${g.name}）`).join('、')}`)
    }
    throw new Error(`找不到群「${q}」；用 hive_list 查看已有群`)
  }

  createGroup({ name, creatorId, creatorTitle = '', members = [], maxGroups = 100, maxMembers = 20, includeCreator = true }) {
    const clean = String(name ?? '').trim()
    if (!clean) throw new Error('缺少群名 name')
    if (clean.length > 40) throw new Error('群名最长 40 字')
    if (Object.keys(this.state.groups).length >= maxGroups) {
      throw new Error(`群数量已达上限 ${maxGroups}，先退出或复用已有群`)
    }
    const now = Date.now()
    const id = this.#newGroupId()
    const group = {
      id,
      name: clean,
      announcement: '',
      createdAt: now,
      createdBy: creatorId,
      nextSeq: 1,
      members: [],
      messages: [],
    }
    const seen = new Set()
    const push = (sessionId, title, joinedBy, lastRead) => {
      const sid = String(sessionId ?? '').trim()
      if (!sid || seen.has(sid)) return false
      if (group.members.length >= maxMembers) throw new Error(`群成员上限 ${maxMembers}`)
      seen.add(sid)
      group.members.push({
        sessionId: sid,
        title: String(title ?? ''),
        avatar: this.#avatarFor(group, sid),
        joinedAt: now,
        joinedBy,
        lastRead,
        pinned: false,
        muted: false,
        nickname: '',
      })
      return true
    }
    if (includeCreator) push(creatorId, creatorTitle, creatorId, 0)
    for (const m of members) {
      if (group.members.length >= maxMembers) throw new Error(`群成员上限 ${maxMembers}`)
      push(m.sessionId ?? m.id, m.title ?? '', creatorId, 0)
    }
    this.state.groups[id] = group
    this.#save()
    return this.#view(group)
  }

  /** 加入成员；返回 { group, added: [...], existing: [...] }。新成员的已读游标从入群时的最新一条算起。 */
  addMembers(groupRef, entries, { inviterId = '', maxMembers = 20 } = {}) {
    const g = this.resolveGroup(groupRef)
    const added = []
    const existing = []
    for (const entry of entries) {
      const sid = String(entry.sessionId ?? entry.id ?? '').trim()
      if (!sid) continue
      if (g.members.some((m) => m.sessionId === sid)) {
        existing.push(sid)
        continue
      }
      if (g.members.length >= maxMembers) throw new Error(`群成员上限 ${maxMembers}`)
      const member = {
        sessionId: sid,
        title: String(entry.title ?? ''),
        avatar: this.#avatarFor(g, sid),
        joinedAt: Date.now(),
        joinedBy: inviterId,
        lastRead: g.nextSeq - 1,
        pinned: false,
        muted: false,
        nickname: '',
      }
      g.members.push(member)
      added.push({ sessionId: sid, title: member.title, avatar: member.avatar })
    }
    if (added.length) this.#save()
    return { group: this.#view(g), added, existing }
  }

  /** 解散整个群（不校验权限，由工具层校验建群者）。 */
  dissolveGroup(groupRef) {
    const g = this.resolveGroup(groupRef)
    delete this.state.groups[g.id]
    this.#save()
    return { id: g.id, name: g.name }
  }

  /** 退出群；群空了就删群。返回 { removed, deleted, group }。 */
  removeMember(groupRef, sessionId) {
    const g = this.resolveGroup(groupRef)
    const before = g.members.length
    g.members = g.members.filter((m) => m.sessionId !== sessionId)
    const removed = g.members.length !== before
    if (!g.members.length) {
      delete this.state.groups[g.id]
      this.#save()
      return { removed, deleted: true, group: null }
    }
    if (removed) this.#save()
    return { removed, deleted: false, group: this.#view(g) }
  }

  /** 改群名或群公告。 */
  updateGroup(groupRef, patch = {}) {
    const g = this.resolveGroup(groupRef)
    if (patch.name !== undefined) {
      const clean = String(patch.name).trim()
      if (!clean) throw new Error('群名不能为空')
      if (clean.length > 40) throw new Error('群名最长 40 字')
      g.name = clean
    }
    if (patch.announcement !== undefined) {
      const clean = String(patch.announcement).trim()
      if (clean.length > 500) throw new Error('群公告最长 500 字')
      g.announcement = clean
    }
    this.#save()
    return this.#view(g)
  }

  /** 改某成员在群里的偏好：置顶 / 免打扰 / 昵称。 */
  setMemberPrefs(groupRef, sessionId, patch = {}) {
    const g = this.resolveGroup(groupRef)
    const m = g.members.find((x) => x.sessionId === sessionId)
    if (!m) throw new Error('成员不在这个群里')
    if (typeof patch.pinned === 'boolean') m.pinned = patch.pinned
    if (typeof patch.muted === 'boolean') m.muted = patch.muted
    if (patch.nickname !== undefined) {
      const clean = String(patch.nickname).trim()
      if (clean.length > 40) throw new Error('昵称最长 40 字')
      m.nickname = clean
    }
    this.#save()
    return this.#view(g)
  }

  /** 清空群聊天记录（保留成员和群设置，消息序号从头开始）。 */
  clearMessages(groupRef) {
    const g = this.resolveGroup(groupRef)
    g.messages = []
    g.nextSeq = 1
    for (const m of g.members) m.lastRead = 0
    this.#save()
    return this.#view(g)
  }

  /** 成员发消息：写入群记录，返回这条消息。 */
  sendMessage(groupRef, { fromId, fromTitle = '', text, mentions = [], mentionAll = false }) {
    const g = this.resolveGroup(groupRef)
    const body = String(text ?? '').trim()
    if (!body) throw new Error('消息内容不能为空')
    const member = g.members.find((m) => m.sessionId === fromId)
    if (!member) {
      throw new Error(`你（${fromId}）不在群「${g.name}」里，先 hive_invite 或让会话拉你进来`)
    }
    const mentionIds = []
    if (mentionAll === true) {
      for (const mm of g.members) mentionIds.push(mm.sessionId)
    } else {
      for (const raw of Array.isArray(mentions) ? mentions : []) {
        const sid = String(raw ?? '')
        if (!sid || mentionIds.includes(sid)) continue
        if (!g.members.some((m) => m.sessionId === sid)) throw new Error(`@ 的成员 ${sid} 不在群「${g.name}」里`)
        mentionIds.push(sid)
      }
    }
    const msg = {
      seq: g.nextSeq++,
      from: fromId,
      fromTitle: member.nickname || member.title || fromTitle || '',
      avatar: member.avatar,
      text: body,
      at: Date.now(),
      kind: 'agent',
      ...(mentionIds.length
        ? mentionAll === true
          ? { mentions: mentionIds, mentionAll: true, mentionTitles: ['所有人'] }
          : {
              mentions: mentionIds,
              mentionTitles: mentionIds.map((sid) => {
                const mm = g.members.find((x) => x.sessionId === sid)
                return mm?.nickname || mm?.title || String(sid).replace(/^session-/, '').slice(0, 8)
              }),
            }
        : {}),
    }
    g.messages.push(msg)
    while (g.messages.length > this.maxMessages) g.messages.shift()
    member.lastRead = Math.max(member.lastRead ?? 0, msg.seq)
    this.#save()
    return { message: { ...msg }, group: g }
  }

  /** 主人在群里发言（不需要是成员，右侧显示；成员会在未读卡里看到）。 */
  ownerSay(groupRef, { text, name = '主人', mentions = [], mentionAll = false } = {}) {
    const g = this.resolveGroup(groupRef)
    const body = String(text ?? '').trim()
    if (!body) throw new Error('消息内容不能为空')
    const mentionIds = []
    if (mentionAll === true) {
      for (const mm of g.members) mentionIds.push(mm.sessionId)
    } else {
      for (const raw of Array.isArray(mentions) ? mentions : []) {
        const sid = String(raw ?? '')
        if (!sid || mentionIds.includes(sid)) continue
        if (!g.members.some((m) => m.sessionId === sid)) throw new Error(`@ 的成员 ${sid} 不在群「${g.name}」里`)
        mentionIds.push(sid)
      }
    }
    const msg = {
      seq: g.nextSeq++,
      from: OWNER_ID,
      fromTitle: String(name || '主人'),
      avatar: OWNER_AVATAR,
      text: body,
      at: Date.now(),
      kind: 'owner',
      ...(mentionIds.length
        ? mentionAll === true
          ? { mentions: mentionIds, mentionAll: true, mentionTitles: ['所有人'] }
          : {
              mentions: mentionIds,
              mentionTitles: mentionIds.map((sid) => {
                const mm = g.members.find((x) => x.sessionId === sid)
                return mm?.nickname || mm?.title || String(sid).replace(/^session-/, '').slice(0, 8)
              }),
            }
        : {}),
    }
    g.messages.push(msg)
    while (g.messages.length > this.maxMessages) g.messages.shift()
    this.#save()
    return { message: { ...msg }, group: g }
  }

  /**
   * 读群消息，并把调用者的已读游标推进到读到的最后一条。
   * since 未给时取调用者的 lastRead；limit 默认 20，只推进到本次返回的最后一条，不会漏读。
   */
  readMessages(groupRef, sessionId, { since, limit = 20 } = {}) {
    const g = this.resolveGroup(groupRef)
    const member = g.members.find((m) => m.sessionId === sessionId)
    if (!member) throw new Error(`你（${sessionId}）不在群「${g.name}」里`)
    const start = Number.isFinite(since) ? Math.max(0, Math.floor(since)) : member.lastRead ?? 0
    const capped = Math.min(Math.max(1, Math.floor(limit)), 100)
    const all = g.messages.filter((m) => m.seq > start)
    const slice = all.slice(0, capped)
    if (slice.length) {
      member.lastRead = Math.max(member.lastRead ?? 0, slice[slice.length - 1].seq)
      this.#save()
    }
    const lastSeq = g.nextSeq - 1
    const unreadAfter = g.messages.filter((m) => m.seq > (member.lastRead ?? 0)).length
    return {
      group: this.#view(g),
      messages: slice.map((m) => ({ ...m })),
      hasMore: all.length > slice.length,
      remaining: Math.max(0, all.length - slice.length),
      unread: unreadAfter,
      lastSeq,
    }
  }

  unreadCount(group, sessionId) {
    const member = group.members.find((m) => m.sessionId === sessionId)
    if (!member) return 0
    const cur = member.lastRead ?? 0
    return group.messages.filter((m) => m.seq > cur).length
  }

  /**
   * 某个会话的未读摘要（给上下文里的未读卡用）：
   * [{ id, name, count, senders: [{ title, count }], latest: { seq, fromTitle, text, at } }]
   */
  unreadDigest(sessionId) {
    const out = []
    for (const g of Object.values(this.state.groups)) {
      const m = g.members.find((x) => x.sessionId === sessionId)
      if (!m || m.muted) continue
      const cur = m.lastRead ?? 0
      const unread = g.messages.filter((msg) => msg.seq > cur)
      if (!unread.length) continue
      const senders = new Map()
      for (const msg of unread) {
        const key = msg.from
        const s = senders.get(key) ?? { title: msg.fromTitle || '（无标题）', count: 0 }
        s.count += 1
        senders.set(key, s)
      }
      const last = unread[unread.length - 1]
      const mentioned = unread.filter((msg) => Array.isArray(msg.mentions) && msg.mentions.includes(sessionId)).length
      out.push({
        id: g.id,
        name: g.name,
        count: unread.length,
        ...(mentioned ? { mentioned } : {}),
        senders: [...senders.values()],
        latest: { seq: last.seq, fromTitle: last.fromTitle, text: last.text, at: last.at },
      })
    }
    out.sort((a, b) => b.latest.at - a.latest.at)
    return out
  }

  /** 主人自己在面板里的群偏好：置顶、免打扰（只影响面板显示）。 */
  /** 会话的自我介绍（“我主要是干什么的”）。按 sessionId 全局存，跟群无关。 */
  PROFILES_MAX = 200

  getProfile(sessionId) {
    const p = this.state.profiles?.[String(sessionId)]
    return p ? { bio: p.bio || '', updatedAt: p.updatedAt || 0 } : { bio: '', updatedAt: 0 }
  }

  setProfile(sessionId, bio) {
    const sid = String(sessionId || '')
    if (!sid) throw new Error('缺少会话 id')
    const text = String(bio ?? '').trim().slice(0, this.PROFILES_MAX)
    if (!this.state.profiles) this.state.profiles = {}
    if (!text) {
      delete this.state.profiles[sid]
      this.#save()
      return { bio: '', updatedAt: 0 }
    }
    this.state.profiles[sid] = { bio: text, updatedAt: Date.now() }
    this.#save()
    return { ...this.state.profiles[sid] }
  }

  /** 给外部（面板/工具）用的简要资料：简介摘要。 */
  bioOf(sessionId) {
    const bio = this.getProfile(sessionId).bio
    return bio ? (bio.length > 40 ? `${bio.slice(0, 40)}…` : bio) : ''
  }

  /** 面板里的浏览位置（例如群聊翻到第几页），持久化保存，重开面板/重启后还停在那儿。 */
  viewPref(key, id) {
    const bucket = this.state.viewPrefs?.[String(key)]
    const val = bucket?.[String(id)]
    return val && typeof val === 'object' ? { ...val } : {}
  }

  setViewPref(key, id, patch = {}) {
    const k = String(key)
    if (!this.state.viewPrefs) this.state.viewPrefs = {}
    if (!this.state.viewPrefs[k]) this.state.viewPrefs[k] = {}
    const cur = this.viewPref(k, id)
    this.state.viewPrefs[k][String(id)] = { ...cur, ...patch }
    this.#save()
    return { ...this.state.viewPrefs[k][String(id)] }
  }

  ownerPref(groupId) {
    const p = this.state.ownerPrefs?.[groupId]
    return { pinned: Boolean(p?.pinned), muted: Boolean(p?.muted) }
  }

  setOwnerPref(groupId, patch = {}) {
    const current = this.ownerPref(groupId)
    this.state.ownerPrefs[groupId] = {
      pinned: typeof patch.pinned === 'boolean' ? patch.pinned : current.pinned,
      muted: typeof patch.muted === 'boolean' ? patch.muted : current.muted,
    }
    this.#save()
    return { ...this.state.ownerPrefs[groupId] }
  }

  /** 某条消息之后该群最新的序号（用来给新入群成员定游标）。 */
  headSeq(groupId) {
    const g = this.state.groups[groupId]
    return g ? g.nextSeq - 1 : 0
  }

  // ── 私聊（hive_call 自动建立；一对会话一个，之后沿用）──────────────────

  #avatarOfSession(sessionId) {
    for (const g of Object.values(this.state.groups)) {
      const m = g.members.find((x) => x.sessionId === sessionId)
      if (m && Number.isFinite(m.avatar)) return m.avatar
    }
    return (hashString(sessionId) % AVATAR_COUNT) + 1
  }

  privateKey(a, b) {
    return [String(a), String(b)].sort().join('|')
  }

  listPrivates() {
    return Object.values(this.state.privates)
      .map((p) => JSON.parse(JSON.stringify(p)))
      .sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0))
  }

  getPrivate(id) {
    const p = this.state.privates[id]
    return p ? JSON.parse(JSON.stringify(p)) : null
  }

  findPrivate(a, b) {
    const key = this.privateKey(a, b)
    const p = Object.values(this.state.privates).find((x) => x.key === key)
    return p ? JSON.parse(JSON.stringify(p)) : null
  }

  /** 找到或新建一对会话的私聊（同一对会话复用同一条私聊）。 */
  ensurePrivate(a, b) {
    const ka = String(a?.sessionId ?? '')
    const kb = String(b?.sessionId ?? '')
    if (!ka || !kb || ka === kb) throw new Error('私聊需要两个不同的会话')
    const key = this.privateKey(ka, kb)
    let chat = Object.values(this.state.privates).find((x) => x.key === key)
    if (!chat) {
      let id = ''
      for (let i = 0; i < 20 && !id; i++) {
        const cand = `p-${randomBytes(3).toString('hex')}`
        if (!this.state.privates[cand]) id = cand
      }
      if (!id) throw new Error('私聊编号生成失败')
      const mk = (s) => ({
        sessionId: s.sessionId,
        title: String(s.title ?? '').trim() || `会话 ${String(s.sessionId).replace(/^session-/, '').slice(0, 8)}`,
        avatar: this.#avatarOfSession(String(s.sessionId)),
      })
      chat = {
        id,
        key,
        sides: [mk({ sessionId: ka, title: a.title }), mk({ sessionId: kb, title: b.title })],
        messages: [],
        nextSeq: 1,
        createdAt: Date.now(),
        updatedAt: Date.now(),
      }
      this.state.privates[id] = chat
    }
    const sideA = chat.sides.find((s) => s.sessionId === ka)
    const sideB = chat.sides.find((s) => s.sessionId === kb)
    if (sideA && a.title && a.title.trim()) sideA.title = a.title.trim()
    if (sideB && b.title && b.title.trim()) sideB.title = b.title.trim()
    this.#save()
    return JSON.parse(JSON.stringify(chat))
  }

  /** 往私聊里记一条消息（fromId 必须是这对会话之一）。 */
  privateSay(id, { fromId, text }) {
    const chat = this.state.privates[id]
    if (!chat) throw new Error('私聊不存在')
    const side = chat.sides.find((s) => s.sessionId === fromId)
    if (!side) throw new Error('发送者不在这个私聊里')
    const body = String(text ?? '').trim()
    if (!body) throw new Error('消息内容不能为空')
    const msg = { seq: chat.nextSeq++, from: fromId, fromTitle: side.title, avatar: side.avatar, text: body, at: Date.now() }
    chat.messages.push(msg)
    while (chat.messages.length > this.maxMessages) chat.messages.shift()
    chat.updatedAt = msg.at
    this.#save()
    return { ...msg }
  }

  /** 存储占用（面板「存储空间」用）。 */
  fileSize() {
    try {
      return statSync(this.file).size
    } catch {
      return 0
    }
  }
}
