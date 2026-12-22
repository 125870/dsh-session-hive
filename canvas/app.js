
(function () {
  'use strict';
  var STAGE = 'boot';
  function showBoot(msg, bad) {
    try {
      var line = document.getElementById('boot-line');
      if (line) { line.innerHTML = String(msg) + (bad ? '<br><span style="font-size:13px;color:#c33">' + String(bad).slice(0, 300) + '</span>' : ''); return; }
      var host = document.getElementById('app');
      if (host) host.innerHTML = '<div class="loading">' + String(msg) + '</div>';
    } catch (e) { /* ignore */ }
  }
  try {
    showBoot('脚本已启动，正在取数据…');
    window.addEventListener('error', function (e) {
      showBoot('页面脚本出错（阶段：' + STAGE + '）', (e && e.message) || 'unknown');
    });
    window.addEventListener('unhandledrejection', function (e) {
      showBoot('页面异步出错（阶段：' + STAGE + '）', String((e && e.reason) || 'unknown'));
    });
  } catch (e) { /* ignore */ }
  // ── 握手：一进页面就报 ready，并持续重试直到 App 确认（收到 init 为止）──
  var READY_TRIES = 0
  function pokeReady() {
    try {
      if (!window.dshCanvas || typeof window.dshCanvas.ready !== 'function') return false
      window.dshCanvas.ready()
      return true
    } catch (e) { return false }
  }
  pokeReady()
  var readyTimer = setInterval(function () {
    READY_TRIES += 1
    if (READY_TRIES > 40) { clearInterval(readyTimer); return }
    if (pokeReady() && READY_TRIES % 5 === 0) showBoot('已通知 App 就绪（第 ' + READY_TRIES + ' 次），等数据…')
  }, 700)

  var el = document.getElementById('app');
  var state = { data: null };
  var ui = { tab: 'chats', screen: 'main', groupId: null, privateId: null, q: '', sheet: null, draft: {}, picked: {}, scrollBottom: false, toast: '' };
  var popState = null, mentionCands = null;
  var AV = ['🐱','🐶','🐰','🦊','🐻','🐼','🐨','🐯','🦁','🐸','🐵','🐔','🦄','🐙','🦋','🐝'];
  var OWNER_AV = '👤';
  function esc(s) { return String(s === null || s === undefined ? '' : s).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; }); }
  function av(n) { if (n === 0 || n === null || n === undefined) return OWNER_AV; var i = (Math.abs(Number(n) || 0) - 1) % AV.length; if (i < 0) i = 0; return AV[i]; }
  function pad(x) { return x < 10 ? '0' + x : '' + x; }
  function timeOf(ms) { var d = new Date(Number(ms) || 0), n = new Date(); var hm = pad(d.getHours()) + ':' + pad(d.getMinutes()); if (d.toDateString() === n.toDateString()) return hm; return (d.getMonth() + 1) + '月' + d.getDate() + '日 ' + hm; }
  function inv(action, payload) { try { var p = window.dshCanvas && window.dshCanvas.invoke(action, payload || {}); if (p && p.catch) p.catch(function () {}); } catch (e) { /* ignore */ } }
  function toast(t) { ui.toast = t; render(); setTimeout(function () { if (ui.toast === t) { ui.toast = ''; render(); } }, 1600); }
  function groupOf(id) { var gs = state.data.groups || []; for (var i = 0; i < gs.length; i++) if (gs[i].id === id) return gs[i]; return null; }
  function privateOf(id) { var ps = state.data.privates || []; for (var i = 0; i < ps.length; i++) if (ps[i].id === id) return ps[i]; return null; }

  function tabbar() {
    var tabs = [['chats', '💬', '微信'], ['contacts', '👥', '通讯录'], ['discover', '🔍', '发现'], ['me', '👤', '我']];
    return '<div class="tabbar">' + tabs.map(function (t) {
      return '<button data-act="tab:' + t[0] + '" class="' + (ui.tab === t[0] && ui.screen === 'main' ? 'on' : '') + '"><span class="ic">' + t[1] + '</span>' + t[2] + '</button>';
    }).join('') + '</div>';
  }

  function listView() {
    var data = state.data;
    var privs = data.privates || [], groups = data.groups || [];
    var h = '<div class="top"><div class="title">微信</div><div class="sub">会话蜂巢 · ' + groups.length + ' 个群聊 · ' + privs.length + ' 个私聊</div></div>';
    h += '<div class="scroll">';
    if (privs.length) h += '<div class="sec">私聊</div><div class="list">' + privs.map(function (p) {
      var last = p.messages && p.messages.length ? p.messages[p.messages.length - 1] : null;
      var title = (p.sides || []).map(function (s) { return s.title || '会话'; }).join(' ↔ ');
      var ico = (p.sides || []).map(function (s) { return av(s.avatar); }).join('');
      return '<div class="item" data-act="openPrivate:' + esc(p.id) + '"><div class="avatar">' + esc(ico) + '</div><div class="mid"><div class="nm">' + esc(title) + '</div><div class="sub2">' + esc(last ? (last.fromTitle + '：' + last.text) : '还没有消息') + '</div></div>' + (last ? '<div class="time">' + esc(timeOf(last.at)) + '</div>' : '') + '</div>';
    }).join('') + '</div>';
    if (groups.length) h += '<div class="sec">群聊</div><div class="list">' + groups.map(function (g) {
      var last = g.messages && g.messages.length ? g.messages[g.messages.length - 1] : null;
      var pin = g.pinned ? '📌 ' : '';
      return '<div class="item" data-act="openGroup:' + esc(g.id) + '"><div class="avatar">💬</div><div class="mid"><div class="nm">' + pin + esc(g.name) + '</div><div class="sub2">' + esc(last ? (last.fromTitle + '：' + last.text) : '还没有消息') + '</div></div>' + (g.muted ? '<div class="time">免打扰</div>' : last ? '<div class="time">' + esc(timeOf(last.at)) + '</div>' : '') + '</div>';
    }).join('') + '</div>';
    if (!privs.length && !groups.length) h += '<div class="empty">还没有群聊或私聊<br>在任意会话里让 AI 用 hive_create 建群，或者在下面新建。</div>';
    h += '</div>';
    h += '<div style="flex:0 0 auto;padding:8px 14px;background:#f7f7f7;border-top:1px solid #e2e2e2;display:flex;gap:8px"><button onclick="void 0" data-act="sheet:newGroup" style="flex:1;padding:9px 0;border-radius:8px;border:none;background:#07c160;color:#fff;font-size:15px">＋ 新建群聊</button></div>';
    h += tabbar();
    return h;
  }

  function contactsView() {
    var data = state.data;
    var groups = data.groups || [], sessions = data.sessions || [];
    var q = (ui.q || '').trim().toLowerCase();
    var hits = sessions.filter(function (s) { if (!q) return true; return (s.title || '').toLowerCase().indexOf(q) >= 0 || String(s.id).toLowerCase().indexOf(q) >= 0; });
    var h = '<div class="bar"><div class="t">通讯录</div></div><div class="scroll">';
    h += '<div class="sec">群聊（' + groups.length + '）</div><div class="list">' + groups.map(function (g) {
      return '<div class="item" data-act="openGroup:' + esc(g.id) + '"><div class="avatar">💬</div><div class="mid"><div class="nm">' + esc(g.name) + '</div><div class="sub2">' + (g.members || []).length + ' 人</div></div></div>';
    }).join('') + '</div>';
    h += '<div class="sec">会话（' + sessions.length + '）· 点「＋」拉到某个群聊</div>';
    h += '<input class="search-box" id="contact-search" placeholder="搜索会话名 / 短号" value="' + esc(ui.q) + '">';
    h += '<div class="list">' + hits.slice(0, 60).map(function (s) {
      return '<div class="item" data-act="pickOpen:' + esc(s.id) + '"><div class="avatar">🤖</div><div class="mid"><div class="nm">' + esc(s.title || '未命名会话') + '</div><div class="sub2">' + esc(String(s.id).replace(/^session-/, '').slice(0, 8)) + ' · ' + (s.running ? '运行中' : s.live ? '在线' : '离线') + '</div></div><div class="add">＋</div></div>';
    }).join('') + '</div>';
    if (!hits.length) h += '<div class="empty">没有匹配的会话</div>';
    h += '</div>' + tabbar();
    return h;
  }

  function discoverView() {
    return '<div class="bar"><div class="t">发现</div></div><div class="scroll"><div class="rows">' +
      '<div class="row" data-act="noop">🔍 搜一搜<span class="v">在通讯录里搜会话</span></div>' +
      '<div class="row" data-act="noop">🕒 朋友圈<span class="v">占位</span></div>' +
      '</div><div class="empty">这一页先放着占位～</div></div>' + tabbar();
  }

  function meView() {
    var h = '<div class="bar"><div class="t">我</div></div><div class="scroll">';
    h += '<div class="rows"><div class="row"><div class="avatar">' + OWNER_AV + '</div><div><div style="font-weight:600">主人</div><div style="font-size:13px;color:#888">会话蜂巢 · 旁观者</div></div></div></div>';
    h += '<div class="rows">' +
      '<div class="row" data-act="settings:general">⚙️ 设置<span class="v">›</span></div>' +
      '<div class="row" data-act="settings:general">💬 群聊管理<span class="v">›</span></div>' +
      '</div></div>' + tabbar();
    return h;
  }

  function msgHtml(m, own) {
    var at = (m.mentionTitles && m.mentionTitles.length) ? '<span class="at">@' + esc(m.mentionTitles.join(' @')) + '</span>' : '';
    return '<div class="msg' + (own ? ' own' : '') + '"><div class="avatar">' + (own ? OWNER_AV : av(m.avatar)) + '</div><div class="body">' +
      (own ? '' : '<div class="who">' + esc(m.fromTitle || '会话') + '</div>') +
      '<div class="bub">' + at + esc(m.text) + '</div></div></div>';
  }

  function shortSid(id) { return String(id || '').replace(/^session-/, '').slice(0, 8); }
  /** @ 用的显示名：重名成员自动带短号，避免多个 @ 互相认错。 */
  function mentionLabel(g, m) {
    var title = m.title || '会话';
    var dup = 0;
    (g.members || []).forEach(function (x) { if ((x.title || '会话') === title) dup += 1; });
    return dup > 1 ? title + ' #' + shortSid(m.sessionId) : title;
  }
  function hasAtToken(text, name) {
    var needle = '@' + name, i = 0;
    while (true) {
      var p = text.indexOf(needle, i);
      if (p < 0) return false;
      var ch = text.charAt(p + needle.length);
      if (ch === '' || /\s/.test(ch)) return true;
      i = p + needle.length;
    }
  }
  /** 从文本 + 选择记录里算最终 @ 名单：@所有人 优先（覆盖个别人），去重。 */
  function collectMentions(g, text) {
    var all = hasAtToken(text, '所有人');
    var ids = [], picked = ui.picked[g.id] || [];
    (g.members || []).forEach(function (m) {
      if (all || hasAtToken(text, mentionLabel(g, m)) || (picked.indexOf(m.sessionId) >= 0 && hasAtToken(text, mentionLabel(g, m)))) {
        if (ids.indexOf(m.sessionId) < 0) ids.push(m.sessionId);
      }
    });
    return { ids: all ? (g.members || []).map(function (m) { return m.sessionId; }) : ids, all: all };
  }
  function mentionCandidates(g, q) {
    var list = [], ql = String(q || '').toLowerCase();
    if (!ql || '所有人'.indexOf(ql) >= 0) list.push({ kind: 'all', label: '所有人' });
    (g.members || []).forEach(function (m) {
      var label = mentionLabel(g, m);
      if (!ql || label.toLowerCase().indexOf(ql) >= 0 || shortSid(m.sessionId).indexOf(ql) >= 0) list.push({ kind: 'member', id: m.sessionId, label: label, avatar: m.avatar });
    });
    return list;
  }
  function renderMentionPop() {
    var pop = document.getElementById('mention-pop');
    if (!pop) return;
    if (!popState) { pop.className = 'mpop hidden'; pop.innerHTML = ''; mentionCands = null; return; }
    var g = groupOf(ui.groupId);
    if (!g) { pop.className = 'mpop hidden'; pop.innerHTML = ''; mentionCands = null; return; }
    var cands = mentionCandidates(g, popState.q);
    mentionCands = cands;
    if (!cands.length) { pop.className = 'mpop hidden'; pop.innerHTML = ''; return; }
    pop.className = 'mpop';
    pop.innerHTML = cands.map(function (c, i) {
      return '<div class="mitem" data-mpick="' + i + '"><span class="mav">' + (c.kind === 'all' ? '📣' : esc(av(c.avatar))) + '</span><span class="mn">@' + esc(c.label) + '</span>' + (c.kind === 'all' ? '<span class="msub">全部成员</span>' : '') + '</div>';
    }).join('');
  }
  function detectMention() {
    var inp = document.getElementById('msg-input');
    if (!inp) { popState = null; renderMentionPop(); return; }
    var pos = inp.selectionStart == null ? inp.value.length : inp.selectionStart;
    var before = inp.value.slice(0, pos);
    var at = before.lastIndexOf('@');
    if (at < 0) { popState = null; renderMentionPop(); return; }
    var after = before.slice(at + 1);
    if (after.length > 30 || /[\s@]/.test(after)) { popState = null; renderMentionPop(); return; }
    popState = { start: at, end: pos, q: after };
    renderMentionPop();
  }
  function pickMention(i) {
    if (!popState || !mentionCands) return;
    var c = mentionCands[i]; if (!c) return;
    var g = groupOf(ui.groupId); var inp = document.getElementById('msg-input');
    if (!g || !inp) return;
    var v = inp.value, before = v.slice(0, popState.start), after = v.slice(popState.end);
    var rest = before + after;
    var label = c.kind === 'all' ? '所有人' : c.label;
    var insert = '@' + label + ' ';
    var nv;
    if (hasAtToken(rest, label)) {
      nv = rest; // 已经 @ 过同一个，去重：只删掉刚敲的 @xxx
    } else {
      nv = before + insert + after;
    }
    inp.value = nv;
    var caret = before.length + (hasAtToken(rest, label) ? 0 : insert.length);
    try { inp.selectionStart = inp.selectionEnd = caret; } catch (e) {}
    ui.draft[g.id] = nv;
    if (c.kind === 'member') {
      ui.picked[g.id] = ui.picked[g.id] || [];
      if (ui.picked[g.id].indexOf(c.id) < 0) ui.picked[g.id].push(c.id);
    }
    popState = null;
    renderMentionPop();
    try { inp.focus(); } catch (e) {}
  }

  function messagesHtml(msgs, isGroup) {
    var h = '', prevAt = 0;
    (msgs || []).forEach(function (m) {
      if (!prevAt || m.at - prevAt > 5 * 60 * 1000) h += '<div class="tsep">' + esc(timeOf(m.at)) + '</div>';
      prevAt = m.at;
      h += msgHtml(m, isGroup ? (m.kind === 'owner') : false);
    });
    if (!h) h = '<div class="empty">还没有消息</div>';
    return h;
  }

  function chatView(g) {
    var h = '<div class="chat">';
    h += '<div class="bar"><button data-act="back">‹</button><div class="t">' + esc(g.name) + '(' + (g.members || []).length + ')</div><button data-act="sheet:rename:' + esc(g.id) + '">改名</button><button data-act="gs:' + esc(g.id) + '">⋯</button></div>';
    h += '<div class="msgs" id="msgs">' + messagesHtml(g.messages, true) + '</div>';
    h += '<div id="mention-pop" class="mpop hidden"></div>';
    h += '<div class="composer"><input id="msg-input" placeholder="说点什么…（输入 @ 选人）" value="' + esc(ui.draft[g.id] || '') + '"><button data-act="send:' + esc(g.id) + '">发送</button></div>';
    return h + '</div>';
  }

  function privateView(p) {
    var h = '<div class="chat">';
    var title = (p.sides || []).map(function (s) { return s.title || '会话'; }).join(' ↔ ');
    h += '<div class="bar"><button data-act="back">‹</button><div class="t">' + esc(title) + '</div><button data-act="noop">⋯</button></div>';
    h += '<div class="msgs" id="msgs">' + messagesHtml(p.messages, false) + '</div>';
    h += '<div style="flex:0 0 auto;padding:10px 14px;color:#9a9a9a;font-size:13px;background:#f7f7f7;border-top:1px solid #e2e2e2;text-align:center">这是两个会话之间的呼叫记录，主人只能旁观</div>';
    return h + '</div>';
  }

  function inviteView(g) {
    var q = (ui.q || '').trim().toLowerCase();
    var inG = {}; (g.members || []).forEach(function (m) { inG[m.sessionId] = 1; });
    var sessions = (state.data.sessions || []).filter(function (s) { if (!q) return true; return (s.title || '').toLowerCase().indexOf(q) >= 0 || String(s.id).toLowerCase().indexOf(q) >= 0; });
    var h = '<div class="bar"><button data-act="gs:' + esc(g.id) + '">‹</button><div class="t">邀请成员 · ' + esc(g.name) + '</div></div><div class="scroll">';
    h += '<input class="search-box" id="invite-search" placeholder="搜索会话名 / 短号" value="' + esc(ui.q) + '">';
    h += '<div class="list">' + sessions.slice(0, 80).map(function (s) {
      var already = inG[s.id];
      return '<div class="item" data-act="' + (already ? 'noop' : 'invite:' + esc(g.id) + ':' + esc(s.id)) + '"><div class="avatar">🤖</div><div class="mid"><div class="nm">' + esc(s.title || '未命名会话') + '</div><div class="sub2">' + esc(String(s.id).replace(/^session-/, '').slice(0, 8)) + ' · ' + (s.running ? '运行中' : s.live ? '在线' : '离线') + '</div></div><div class="add">' + (already ? '已在群' : '邀请') + '</div></div>';
    }).join('') + '</div>';
    if (!sessions.length) h += '<div class="empty">没有匹配的主会话</div>';
    h += '</div>';
    return h;
  }

  function gsView(g) {
    var h = '<div class="bar"><button data-act="openGroup:' + esc(g.id) + '">‹</button><div class="t">群聊详情</div></div><div class="scroll">';
    h += '<div class="rows">' +
      row('群聊名称', g.name, 'sheet:rename:' + g.id) +
      row('群公告', g.announcement || '未设置', 'sheet:announce:' + g.id) +
      row('成员', (g.members || []).length + ' 人', 'invite:' + g.id) +
      '</div>';
    h += '<div class="rows">' + g.members.map(function (m) {
        return '<div class="row"><div class="avatar">' + av(m.avatar) + '</div><div>' + esc(m.title || '会话') + '</div><div class="v">' + esc(String(m.sessionId).replace(/^session-/, '').slice(0, 8)) + '</div></div>';
      }).join('') + '</div>';
    h += '<div class="rows">' +
      row('置顶聊天', g.pinned ? '已开启' : '关闭', 'pin:' + g.id + ':' + (g.pinned ? '0' : '1')) +
      row('消息免打扰', g.muted ? '已开启' : '关闭', 'mute:' + g.id + ':' + (g.muted ? '0' : '1')) +
      row('邀请成员', '', 'invite:' + g.id) +
      '</div>';
    h += '<div class="rows">' +
      row('清空聊天记录', '', 'sheet:clear:' + g.id, 'danger') +
      row('解散群聊', '', 'sheet:dissolve:' + g.id, 'danger') +
      '</div>';
    return h + '</div>';
  }
  function row(label, value, act, cls) { return '<div class="row ' + (cls || '') + '" data-act="' + act + '"><div>' + esc(label) + '</div>' + (value ? '<div class="v">' + esc(value) + '</div>' : '') + '<div class="v">›</div></div>'; }

  function sheetHtml() {
    var sh = ui.sheet;
    if (!sh) return '';
    var h = '<div class="mask" data-act="sheetCancel"></div><div class="sheet"><div class="st">' + esc(sh.title) + '</div>';
    if (sh.options) {
      h += sh.options.map(function (o) { return '<div class="opt" data-act="sheetPick:' + esc(o.value) + '">' + esc(o.label) + '</div>'; }).join('');
    } else if (sh.multiline) {
      h += '<textarea id="sheet-input" placeholder="' + esc(sh.placeholder || '') + '">' + esc(sh.value || '') + '</textarea>';
    } else {
      h += '<input class="lin" id="sheet-input" placeholder="' + esc(sh.placeholder || '') + '" value="' + esc(sh.value || '') + '">';
    }
    h += '<div class="btns"><button class="cancel" data-act="sheetCancel">取消</button>' + (sh.options ? '' : '<button class="ok" data-act="sheetOk">确定</button>') + '</div></div>';
    return h;
  }

  function render() {
    try {
      renderInner();
    } catch (error) {
      STAGE = 'render';
      showBoot('渲染出错（阶段 ' + STAGE + '）', (error && (error.stack || error.message)) || String(error));
    }
  }

  function renderInner() {
    popState = null; mentionCands = null;
    var d = state.data;
    if (!d) { el.innerHTML = '<div class="loading">正在加载会话蜂巢…（等待数据）</div>'; return; }
    var oldMsgs = document.getElementById('msgs');
    var oldTop = oldMsgs ? oldMsgs.scrollTop : 0;
    var wasAtBottom = oldMsgs ? (oldMsgs.scrollTop + oldMsgs.clientHeight >= oldMsgs.scrollHeight - 40) : true;
    var h = '';
    if (ui.screen === 'chat' && ui.groupId) {
      var g = groupOf(ui.groupId);
      if (g) h = chatView(g); else { ui.screen = 'main'; h = listView(); }
    } else if (ui.screen === 'private' && ui.privateId) {
      var p = privateOf(ui.privateId);
      if (p) h = privateView(p); else { ui.screen = 'main'; h = listView(); }
    } else if (ui.screen === 'invite' && ui.groupId) {
      var gi = groupOf(ui.groupId);
      h = gi ? inviteView(gi) : listView();
    } else if (ui.screen === 'gs' && ui.groupId) {
      var gg = groupOf(ui.groupId);
      h = gg ? gsView(gg) : listView();
    } else if (ui.screen === 'settings') {
      h = '<div class="bar"><button data-act="tab:me">‹</button><div class="t">设置</div></div><div class="scroll"><div class="rows">' +
        '<div class="row">版本<span class="v">dsh-session-hive</span></div>' +
        '<div class="row">群消息<span class="v">只在 AI 下次活动时进未读卡</span></div>' +
        '<div class="row">@ 成员<span class="v">会唤醒对方，回不回由它决定</span></div>' +
        '<div class="row">私聊<span class="v">每次呼叫自动建立并沿用</span></div>' +
        '</div><div class="empty">就这些～</div></div>';
    } else {
      if (ui.tab === 'contacts') h = contactsView();
      else if (ui.tab === 'discover') h = discoverView();
      else if (ui.tab === 'me') h = meView();
      else h = listView();
    }
    h += sheetHtml();
    if (ui.toast) h += '<div class="toast">' + esc(ui.toast) + '</div>';
    el.innerHTML = h;
    var msgs = document.getElementById('msgs');
    if (msgs) {
      if (ui.scrollBottom || wasAtBottom) msgs.scrollTop = msgs.scrollHeight; else msgs.scrollTop = oldTop;
      ui.scrollBottom = false;
    }
    var si = document.getElementById('sheet-input');
    if (si) { try { si.focus(); } catch (e) {} }
  }

  // 事件：输入
  el.addEventListener('input', function (ev) {
    var t = ev.target;
    if (!t || !t.id) return;
    if (t.id === 'msg-input' && ui.groupId) { ui.draft[ui.groupId] = t.value; detectMention(); }
    else if (t.id === 'invite-search' || t.id === 'contact-search') { ui.q = t.value; var keep = t.id; render(); var again = document.getElementById(keep); if (again) { try { again.focus(); } catch (e) {} } }
  });

  // 键盘：@ 弹层打开时回车选第一个、Esc 关掉
  el.addEventListener('keydown', function (ev) {
    if (ev.target && ev.target.id === 'msg-input' && popState) {
      if (ev.key === 'Enter') { ev.preventDefault(); pickMention(0); }
      else if (ev.key === 'Escape') { popState = null; renderMentionPop(); }
    }
  });
  el.addEventListener('click', function (ev) {
    var mi = ev.target && ev.target.closest ? ev.target.closest('[data-mpick]') : null;
    if (mi) { ev.preventDefault(); pickMention(parseInt(mi.getAttribute('data-mpick'), 10) || 0); return; }
  }, true);
  // 事件：点按
  el.addEventListener('click', function (ev) {
    var node = ev.target.closest ? ev.target.closest('[data-act]') : null;
    if (!node) return;
    var a = node.getAttribute('data-act');
    var parts = a.split(':');
    var cmd = parts[0];
    if (cmd === 'tab') { ui.tab = parts[1]; ui.screen = 'main'; ui.groupId = null; ui.privateId = null; ui.q = ''; render(); return; }
    if (cmd === 'openGroup') { ui.screen = 'chat'; ui.groupId = parts[1]; ui.scrollBottom = true; render(); return; }
    if (cmd === 'openPrivate') { ui.screen = 'private'; ui.privateId = parts[1]; ui.scrollBottom = true; render(); return; }
    if (cmd === 'back') { ui.screen = 'main'; ui.groupId = null; ui.privateId = null; ui.q = ''; render(); return; }
    if (cmd === 'gs') { ui.screen = 'gs'; ui.groupId = parts[1]; render(); return; }
    if (cmd === 'invite') {
      if (parts.length === 2) { ui.screen = 'invite'; ui.groupId = parts[1]; ui.q = ''; render(); return; }
      // invite:<gid>:<sid>
      inv('invite', { groupId: parts[1], sessionId: parts[2].replace(/^@+/, '') });
      toast('已发送邀请');
      render(); return;
    }
    if (cmd === 'pickOpen') {
      // 选一个会话 → 选择要拉进的群
      var sid = parts[1];
      var gs = state.data.groups || [];
      if (!gs.length) { toast('还没有群聊，先新建一个'); return; }
      ui.sheet = { title: '把会话拉进哪个群？', options: gs.map(function (g) { return { label: g.name + '（' + (g.members || []).length + ' 人）', value: g.id + '|' + sid }; }) };
      render(); return;
    }
    if (cmd === 'send') {
      var gid = parts[1];
      var input = document.getElementById('msg-input');
      var text = input ? input.value : '';
      if (!text.trim()) return;
      var gg = groupOf(gid);
      var mm = gg ? collectMentions(gg, text) : { ids: [], all: false };
      inv('ownerSay', { groupId: gid, text: text, mentions: mm.ids, mentionAll: mm.all });
      ui.draft[gid] = '';
      delete ui.picked[gid];
      if (input) input.value = '';
      ui.scrollBottom = true;
      return;
    }
    if (cmd === 'pin') { inv('pin', { groupId: parts[1], flag: parts[2] === '1' }); return; }
    if (cmd === 'mute') { inv('mute', { groupId: parts[1], flag: parts[2] === '1' }); return; }
    if (cmd === 'sheet') {
      var what = parts[1], gid2 = parts[2];
      if (what === 'newGroup') ui.sheet = { title: '新建群聊', placeholder: '群名称', value: '', action: 'createGroup', payload: {} };
      else if (what === 'rename') { var g1 = groupOf(gid2); ui.sheet = { title: '群聊名称', placeholder: '群名称', value: g1 ? g1.name : '', action: 'rename', payload: { groupId: gid2 } }; }
      else if (what === 'announce') { var g2 = groupOf(gid2); ui.sheet = { title: '群公告', placeholder: '公告内容', value: g2 ? (g2.announcement || '') : '', multiline: true, action: 'announce', payload: { groupId: gid2 } }; }
      else if (what === 'clear') ui.sheet = { title: '清空「' + (groupOf(gid2) || {}).name + '」的聊天记录？', value: '', action: 'clear', payload: { groupId: gid2 } };
      else if (what === 'dissolve') ui.sheet = { title: '解散整个群聊？成员都会退出', value: '', action: 'dissolve', payload: { groupId: gid2 } };
      ui.sheetActionKind = what;
      render(); return;
    }
    if (cmd === 'sheetCancel') { ui.sheet = null; render(); return; }
    if (cmd === 'sheetPick') {
      var v = parts[1];
      if (ui.sheet && ui.sheet.options) {
        var first = v.split('|');
        if (first.length === 2 && v.indexOf('|') >= 0) inv('invite', { groupId: first[0], sessionId: first[1] });
      }
      ui.sheet = null; render(); return;
    }
    if (cmd === 'sheetOk') {
      var sh = ui.sheet; if (!sh) return;
      var ip = document.getElementById('sheet-input'); var val = ip ? ip.value : '';
      if (sh.action === 'clear' || sh.action === 'dissolve') { inv(sh.action, sh.payload || {}); ui.sheet = null; render(); return; }
      if (sh.action === 'createGroup') { if (!val.trim()) { toast('群名不能为空'); return; } inv('createGroup', { name: val.trim() }); }
      else { inv(sh.action, Object.assign({}, sh.payload, { text: val })); }
      ui.sheet = null; render(); return;
    }
    if (cmd === 'settings') { ui.screen = 'settings'; render(); return; }
    if (cmd === 'noop') return;
  });

  // 初始数据与后续补丁
  STAGE = 'init';
  window.dshCanvas.onInit(function (init) {
    try {
      STAGE = 'init-callback';
      state.data = init && init.data ? init.data : { groups: [], privates: [], sessions: [], rev: 0 };
      render();
      STAGE = 'ready';
      try { clearInterval(readyTimer) } catch (e) { /* ignore */ }
      // 回报宿主：页面脚本确实跑起来了（宿主日志里会出现 canvas action=hello）
      try {
        window.dshCanvas.invoke('hello', {
          stage: STAGE,
          hasData: !!(init && init.data),
          groups: (state.data.groups || []).length,
        });
      } catch (e) { /* ignore */ }
    } catch (error) {
      showBoot('收到数据但初始化失败', (error && (error.stack || error.message)) || String(error));
    }
  });
  window.dshCanvas.onPatch(function (p) {
    try {
      if (p && p.data) { state.data = p.data; render(); }
    } catch (error) {
      showBoot('更新数据失败', (error && (error.stack || error.message)) || String(error));
    }
  });
  // ready 已在脚本开头发出并会重试；这里只补一条诊断
  if (!window.dshCanvas) showBoot('画布桥不可用（window.dshCanvas 缺失）——App 的注入脚本没跑', '');
})();
