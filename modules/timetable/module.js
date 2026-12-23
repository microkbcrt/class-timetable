/* 课表模块 · 模仿 WakeUp 课程表的周视图 */
(function () {
  'use strict';
  var MOD = 'timetable';
  var C = Panel.el, U = Panel.util;

  var PALETTE = [
    ['#5B7CFA', '#8AA4FF'], ['#38A3F1', '#73C4FF'], ['#E6A23C', '#F6C567'],
    ['#12A672', '#3ED197'], ['#E85694', '#F887B3'], ['#8B5CF6', '#B394FF'],
    ['#0FB5A5', '#43D2C2'], ['#3B82F6', '#78AAFF'], ['#F0752C', '#FF9D52'],
    ['#E5484D', '#F47067']
  ];
  var DAY_CN = ['星期一', '星期二', '星期三', '星期四', '星期五', '星期六', '星期日'];

  var doc = null;          // {settings, courses}
  var viewWeek = 0;        // 0 = 跟随当前周
  var host = null;         // 模块根节点
  var ctx = null;
  var timer = null;        // ticker 停止函数
  var todayHost = null;    // 今日课程卡片容器（定时整体刷新）

  var colorMap = {};
  var BROWN = ['#6D4C41', '#8D6E63'];   /* 中国近现代史纲要：褐色 */
  /* 指定课程固定配色（蓝 / 橙 / 紫 / 绿 / 粉），前缀匹配兼容「高等数学1」等带编号或后缀的名称 */
  var PRESET_COLORS = [
    [/^高等数学/, 7],       /* 蓝 */
    [/^地理信息科学导论/, 8], /* 橙 */
    [/^地图学实习/, 5],     /* 紫（需排在「地图学」之前） */
    [/^地图学/, 3],         /* 绿 */
    [/^大学体育/, 4]        /* 粉 */
  ];
  function presetColor(name) {
    var n = String(name || '').trim();
    if (/^中国近现代史纲要/.test(n)) return BROWN;
    for (var i = 0; i < PRESET_COLORS.length; i++) {
      if (PRESET_COLORS[i][0].test(n)) return PALETTE[PRESET_COLORS[i][1]];
    }
    return null;
  }
  function colorOf(name) { return colorMap[name] || presetColor(name) || PALETTE[0]; }

  /** 同名变体（如 形势与政策1（期末考试））与原名同色：去掉末尾全角括号后缀比较 */
  function baseCourseName(n) {
    return String(n || '').replace(/（[^）]*）$/, '');
  }

  /** 按课程名稳定分配颜色（步长 3 与调色板长度 10 互质，相邻课程不会同色）。
      变体名不占独立色位：否则加一门考试课会把排序靠后的课（如高等数学）颜色挤走 */
  function buildColors(courses) {
    var names = [];
    courses.forEach(function (c) {
      var n = c && c.name;
      if (!n) return;
      var base = baseCourseName(n);
      if (n !== base && names.indexOf(base) !== -1) return;   /* 变体：跟随原名色位 */
      if (names.indexOf(n) === -1) names.push(n);
    });
    names.sort();
    colorMap = {};
    names.forEach(function (n, i) {
      colorMap[n] = presetColor(n) || PALETTE[(i * 3) % PALETTE.length];
    });
    courses.forEach(function (c) {
      var n = c && c.name;
      if (!n) return;
      var base = baseCourseName(n);
      if (n !== base && colorMap[base]) colorMap[n] = colorMap[base];
    });
  }

  function periods() {
    var p = doc && doc.settings && doc.settings.periods;
    if (Array.isArray(p) && p.length) return p;
    var out = [], defs = [
      ['08:00', '08:40'], ['08:45', '09:25'], ['09:30', '10:10'], ['10:30', '11:10'],
      ['11:15', '11:55'], ['14:30', '15:10'], ['15:15', '15:55'], ['16:15', '16:55'],
      ['17:00', '17:40'], ['19:30', '20:10'], ['20:15', '20:55'], ['21:00', '21:40']
    ];
    defs.forEach(function (d, i) { out.push({ n: i + 1, start: d[0], end: d[1] }); });
    return out;
  }

  function currentWeek() {
    var s = doc.settings || {};
    if (s.weekOverride > 0) return s.weekOverride;
    var start = U.parseDate(s.termStart || U.today());
    if (isNaN(start.getTime())) return 1;
    var w = Math.round((U.mondayOf(new Date()) - U.mondayOf(start)) / 604800000) + 1;
    return Math.max(1, w);
  }

  function activeWeek() { return viewWeek > 0 ? viewWeek : currentWeek(); }

  function weekOptions() {
    var max = 20;
    if (doc.settings && Number(doc.settings.weekCount) > max) max = Number(doc.settings.weekCount);
    if (doc.courses) {
      doc.courses.forEach(function (c) {
        (c.weeks || []).forEach(function (w) { if (Number(w) > max) max = Number(w); });
      });
    }
    return Array.apply(null, { length: max }).map(function (_, i) { return i + 1; });
  }

  function sameDay(a, b) {
    return a.getFullYear() === b.getFullYear() && a.getMonth() === b.getMonth() && a.getDate() === b.getDate();
  }

  function inWeek(course, week) {
    if (doc.settings.showAllWeeks) return true;
    if (!Array.isArray(course.weeks)) return true;
    return course.weeks.indexOf(week) !== -1;
  }

  /* 个人面板不显示的课：数据标 personal:false（别的教学班的平行课，例如大学日语）。
     公共课表站（BOOT.readOnly）照常显示——同班有同学上这门课。 */
  function personalHidden(c) {
    return !BOOT.readOnly && !!c && c.personal === false;
  }

  /** 课程最早开课周（用于并排时周数靠前的排左栏） */
  function minWeek(c) {
    if (!Array.isArray(c.weeks) || !c.weeks.length) return 0;
    return c.weeks.reduce(function (m, w) { return w < m ? w : m; }, c.weeks[0]);
  }

  function minutesOf(hhmm) {
    var p = String(hhmm || '').split(':');
    return (+p[0] || 0) * 60 + (+p[1] || 0);
  }

  function nowMinutes() {
    var d = new Date();
    return d.getHours() * 60 + d.getMinutes();
  }

  /** 倒计时文案：默认「还有 X 小时 Y 分钟」，不足 1 小时才显示「还有 X 分钟」 */
  function countdownText(mins) {
    mins = Math.max(0, Math.floor(mins));
    if (mins < 60) return '还有 ' + mins + ' 分钟';
    return '还有 ' + Math.floor(mins / 60) + ' 小时 ' + (mins % 60) + ' 分钟';
  }

  /* ---------------- 调休补课 / 放假（settings.swaps） ---------------- */
  function swapList() {
    var a = doc && doc.settings && doc.settings.swaps;
    return Array.isArray(a) ? a : [];
  }

  function fmtMD(dateStr) {
    var d = U.parseDate(dateStr);
    return (d.getMonth() + 1) + '月' + d.getDate() + '日';
  }

  /** 日期 → 周内序号（0=周一） */
  function dayIdx(dateStr) { return (U.parseDate(dateStr).getDay() + 6) % 7; }

  /** 任意日期所在教学周（相对 termStart） */
  function weekOfDate(dateStr) {
    var s = doc.settings || {};
    var start = U.parseDate(s.termStart || U.today());
    if (isNaN(start.getTime())) return currentWeek();
    var w = Math.round((U.mondayOf(U.parseDate(dateStr)) - U.mondayOf(start)) / 604800000) + 1;
    return Math.max(1, w);
  }

  /**
   * 某日的显示方案。优先级：放假 > 补课 > 正常。
   * 返回 { kind:'off'|'map'|'normal', badge, tone, srcDay, week, from, note }
   * kind='map' 时该列按 from 日的星期与教学周渲染课表。
   */
  function planFor(dateStr) {
    var arr = swapList(), i, e;
    for (i = 0; i < arr.length; i++) {
      e = arr[i];
      if (e && e.mode === 'off' && e.date === dateStr) {
        return { kind: 'off', badge: e.label || '放假', tone: 'off', note: e.note || '', block: e.block || null };
      }
    }
    for (i = 0; i < arr.length; i++) {
      e = arr[i];
      if (e && e.date === dateStr && e.from && (e.mode === 'swap' || e.mode === 'add')) {
        var sd = dayIdx(e.from);
        return {
          kind: 'map', from: e.from, srcDay: sd + 1, week: weekOfDate(e.from),
          badge: '补 ' + U.fmtDate(U.parseDate(e.from)) + ' ' + DAY_CN[sd].replace('星期', '周'),
          tone: 'map',
          note: (e.mode === 'swap' ? '对调补课' : '补课') + '：' + fmtMD(dateStr) +
            ' 按 ' + fmtMD(e.from) + '（' + DAY_CN[sd] + '）的课表上课'
        };
      }
    }
    for (i = 0; i < arr.length; i++) {
      e = arr[i];
      if (e && e.mode === 'swap' && e.from === dateStr && e.date) {
        var td = dayIdx(e.date);
        return {
          kind: 'map', from: e.date, srcDay: td + 1, week: weekOfDate(e.date),
          badge: '调休', tone: 'rev',
          note: '调休：' + fmtMD(dateStr) + ' 按 ' + fmtMD(e.date) +
            '（' + DAY_CN[td] + '）的课表上课'
        };
      }
    }
    return { kind: 'normal' };
  }

  /* ---------------- 专业答疑（settings.mentoring） ----------------
     班主任安排的面对面答疑：每周一条，以宿舍为单位，挂在周一地图学实习（实验课）之后。
     数据驱动（week/day/start/end + dorms），个人面板与班级公共课表共用这段渲染逻辑。 */
  function mentoringCfg() {
    var m = doc && doc.settings && doc.settings.mentoring;
    return m && typeof m === 'object' ? m : null;
  }

  function mentoringFor(week) {
    var cfg = mentoringCfg();
    var items = cfg && Array.isArray(cfg.items) ? cfg.items : [];
    for (var i = 0; i < items.length; i++) {
      if (items[i] && Number(items[i].week) === Number(week)) return items[i];
    }
    return null;
  }

  /** 答疑对象：A403（男） / B409（男） + A505（女） */
  function dormText(m) {
    return (Array.isArray(m && m.dorms) ? m.dorms : []).map(function (d) {
      return typeof d === 'string' ? d : (d.n || '') + (d.g ? '（' + d.g + '）' : '');
    }).join(' + ');
  }

  function periodOf(ps, n) {
    for (var i = 0; i < ps.length; i++) {
      if (Number(ps[i].n) === Number(n)) return ps[i];
    }
    return ps[0];
  }

  /* ---------------- 临时调课（settings.overrides） ----------------
     一次性改动，按「日期 + 课程」覆盖地点：{ date, course, place, note }。
     只影响那一天，不改动课程本身；个人面板与公共课表共用。 */
  function changeList() {
    var a = doc && doc.settings && doc.settings.overrides;
    return Array.isArray(a) ? a : [];
  }

  function courseById(id) {
    for (var i = 0; i < doc.courses.length; i++) {
      if (String(doc.courses[i].id) === String(id)) return doc.courses[i];
    }
    return null;
  }

  function changeFor(dateStr, courseId) {
    var list = changeList();
    for (var i = 0; i < list.length; i++) {
      var o = list[i];
      if (o && o.date === dateStr && String(o.course) === String(courseId)) return o;
    }
    return null;
  }

  function changeNote(list) {
    return C('div', { class: 'kb-change-note' },
      Panel.icon('warn'),
      C('div', { class: 'kb-change-text' },
        list.map(function (o) {
          var c = courseById(o.course) || {};
          return C('div', { class: 'kb-notice-row' },
            C('b', { text: fmtMD(o.date) + ' ' + DAY_CN[dayIdx(o.date)] + ' · ' + (c.name || '课程') }),
            C('span', {
              text: '地点改为 ' + o.place +
                (c.place ? '（原 ' + c.place + '）' : '') +
                (o.note ? ' · ' + o.note : '')
            }));
        })));
  }

  /* 校运会等带提醒的放假日：网格放不下 8 点前/全天的事，用横幅顶在课表上方 */
  function offNote(list) {
    return C('div', { class: 'kb-change-note' },
      Panel.icon('info'),
      C('div', { class: 'kb-change-text' },
        list.map(function (e) {
          return C('div', { class: 'kb-notice-row' },
            C('b', { text: fmtMD(e.date) + ' ' + DAY_CN[dayIdx(e.date)] + ' · ' + (e.label || '放假') }),
            C('span', { text: e.note }));
        })));
  }

  /* ---------------- 全局通知（settings.notices） ----------------
     考试/事务类横幅：按日期区间挂在课表上方，区间与本周有交集才显示 */
  function noticeList() {
    var a = doc && doc.settings && doc.settings.notices;
    return Array.isArray(a) ? a : [];
  }

  function noticeNote(list) {
    return C('div', { class: 'kb-change-note' },
      Panel.icon('warn'),
      C('div', { class: 'kb-change-text' },
        list.map(function (n) {
          var range = n.start === n.end
            ? fmtMD(n.start) + ' ' + DAY_CN[dayIdx(n.start)]
            : fmtMD(n.start) + ' - ' + fmtMD(n.end);
          return C('div', { class: 'kb-notice-row' },
            C('b', { text: range + ' · ' + (n.title || '通知') }),
            C('span', { text: n.note || '' }));
        })));
  }

  /* ---------------- 实验室值日（settings.labDuty） ----------------
     移植自 Flutter lab_duty.dart：按教学周轮换的实验室名单 */
  var LAB_DUTY_COLOR = '#0EA5E9';
  var LAB_DUTY_DEEP = '#4F6BFF';
  var EXAM_COLOR = '#2563EB';

  function labDutyCfg() {
    var c = doc && doc.settings && doc.settings.labDuty;
    return (c && Array.isArray(c.weeks)) ? c : null;
  }
  function labDutyWeekOf(week) {
    var cfg = labDutyCfg();
    if (!cfg) return null;
    for (var i = 0; i < cfg.weeks.length; i++) {
      if (cfg.weeks[i] && Number(cfg.weeks[i].week) === Number(week)) return cfg.weeks[i];
    }
    return null;
  }
  function labDutyRooms(cfg, w) {
    var out = [];
    (cfg.roomOrder || []).forEach(function (r) {
      if (w.rooms && Object.prototype.hasOwnProperty.call(w.rooms, r) && out.indexOf(r) < 0) out.push(r);
    });
    Object.keys(w.rooms || {}).forEach(function (r) { if (out.indexOf(r) < 0) out.push(r); });
    return out;
  }
  function myLabDuty() {
    var cfg = labDutyCfg();
    if (!cfg) return null;
    var name = String((doc.settings && doc.settings.student) || '').trim();
    if (!name) return null;
    for (var i = 0; i < cfg.weeks.length; i++) {
      var w = cfg.weeks[i], rooms = (w && w.rooms) || {};
      var keys = Object.keys(rooms);
      for (var j = 0; j < keys.length; j++) {
        if ((rooms[keys[j]] || []).indexOf(name) >= 0) return { room: keys[j], duty: w };
      }
    }
    return null;
  }
  function labDutyWeekText(w) { return Number(w.week) > 0 ? '第' + w.week + '周' : (w.label || '待排期'); }
  function labDutyDateText(w) {
    if (!w.date) return '时间待定';
    return fmtMD(w.date) + ' ' + DAY_CN[dayIdx(w.date)].replace('星期', '周');
  }
  function labDutyWeekdayText(cfg) {
    var wd = Number(cfg && cfg.weekday) || 3;
    return DAY_CN[Math.max(1, Math.min(7, wd)) - 1].replace('星期', '周');
  }
  /** 课表上方横幅：本周值日（已过日期不显示） */
  function labDutyNote(duty, mine) {
    var cfg = labDutyCfg();
    if (!cfg || !duty) return null;
    if (duty.date && duty.date < U.today()) return null;
    var mineHere = !!mine && Number(mine.duty.week) === Number(duty.week);
    var names = mineHere ? (((duty.rooms || {})[mine.room]) || []) : [];
    var when = duty.date
      ? fmtMD(duty.date) + ' ' + DAY_CN[dayIdx(duty.date)] + ' · ' + (cfg.time || '') + ' 前'
      : (duty.label || '时间待定');
    var roomCount = (cfg.roomOrder || []).length || Object.keys(duty.rooms || {}).length;
    return C('div', { class: 'kb-change-note kb-duty-note', onclick: function () { showLabDutyRoster(duty.week); } },
      Panel.icon('check'),
      C('div', { class: 'kb-change-text' },
        C('div', { class: 'kb-notice-row' },
          C('b', { text: '第' + duty.week + '周 · ' + (mineHere ? '我的实验室值日' : '实验室值日') }),
          C('span', { text: when + '到 ' + (cfg.place || '') + (mineHere ? ' ' + mine.room : '') })),
        C('div', { class: 'kb-notice-row' },
          C('span', {
            text: mineHere
              ? '本组：' + names.join('、')
              : '本班 ' + roomCount + ' 个实验室轮换 · 点开查看完整名单'
          }))));
  }
  /** 完整值日名单弹窗（focusWeek 为高亮周，null 则用当前周） */
  function showLabDutyRoster(focusWeek) {
    var cfg = labDutyCfg();
    if (!cfg) return;
    var mine = BOOT.readOnly ? null : myLabDuty();
    var cur = currentWeek();
    var focus = focusWeek == null ? cur : focusWeek;
    var body = C('div', { class: 'kb-duty-roster' });
    body.appendChild(C('div', { class: 'kb-duty-sub', text: (cfg.place || '') + (cfg.place ? ' · ' : '') + '每' + labDutyWeekdayText(cfg) + ' ' + (cfg.time || '') + ' 前' }));
    if (mine) {
      var names = (mine.duty.rooms && mine.duty.rooms[mine.room]) || [];
      body.appendChild(C('div', { class: 'kb-duty-hero' },
        C('div', { class: 'kb-duty-hero-label', text: '我的实验室值日' }),
        C('div', { class: 'kb-duty-hero-week', text: labDutyWeekText(mine.duty) + ' · ' + labDutyDateText(mine.duty) }),
        C('div', { class: 'kb-duty-hero-line', text: (cfg.time || '') + ' 前到 ' + (cfg.place || '') + ' · ' + mine.room }),
        names.length ? C('div', { class: 'kb-duty-hero-names', text: '本组：' + names.join('、') }) : null));
    } else if (cfg.note) {
      body.appendChild(C('div', { class: 'kb-duty-note', text: cfg.note }));
    }
    cfg.weeks.forEach(function (w) {
      var isMine = !!mine && Number(w.week) === Number(mine.duty.week);
      var isFocus = Number(w.week) > 0 && Number(w.week) === Number(focus);
      var isCur = Number(w.week) > 0 && Number(w.week) === Number(cur);
      var tile = C('div', { class: 'kb-duty-week' + (isFocus ? ' is-focus' : '') + (isMine ? ' is-mine' : '') },
        C('div', { class: 'kb-duty-week-head' },
          C('b', { text: labDutyWeekText(w) }),
          C('span', { text: labDutyDateText(w) }),
          isMine ? C('em', { class: 'kb-duty-badge is-mine', text: '我的' })
            : (isCur ? C('em', { class: 'kb-duty-badge', text: '本周' }) : null)));
      labDutyRooms(cfg, w).forEach(function (room) {
        var rn = (w.rooms && w.rooms[room]) || [];
        var isMeRoom = isMine && mine.room === room;
        tile.appendChild(C('div', { class: 'kb-duty-room' + (isMeRoom ? ' is-me' : '') },
          C('b', { class: 'kb-duty-room-no', text: room }),
          C('span', { class: 'kb-duty-room-names', text: rn.length ? rn.join('、') : '—' }),
          isMeRoom ? C('em', { class: 'kb-duty-me', text: '我' }) : null));
      });
      body.appendChild(tile);
    });
    if (cfg.note && mine) body.appendChild(C('div', { class: 'kb-duty-note', text: cfg.note }));
    Panel.ui.drawer({
      title: cfg.title || '实验室值日',
      body: body,
      actions: [{ label: '知道了', class: 'btn-primary' }]
    });
  }

  /* ---------------- 考试安排（settings.exams） ----------------
     移植自 Flutter exam_schedule.dart：按开考时间排序，个人课表隐藏选考科目（personal:false），公共课表全显示 */
  function examList() {
    var a = doc && doc.settings && doc.settings.exams;
    return Array.isArray(a) ? a : [];
  }
  function examStartAt(e) {
    if (!e || !e.date) return null;
    var d = U.parseDate(e.date);
    if (isNaN(d.getTime())) return null;
    var tm = String(e.start || '').split(':');
    if (!tm[0]) return null;
    d.setHours(parseInt(tm[0], 10) || 0, (tm[1] ? parseInt(tm[1], 10) : 0) || 0, 0, 0);
    return d;
  }
  function examEndAt(e) {
    var s = examStartAt(e);
    if (!s) return null;
    var tm = String(e.end || '').split(':');
    if (tm[0]) {
      return new Date(s.getFullYear(), s.getMonth(), s.getDate(), parseInt(tm[0], 10) || 0, (tm[1] ? parseInt(tm[1], 10) : 0) || 0);
    }
    return new Date(s.getTime() + 7200000);
  }
  function visibleExams() {
    return examList().filter(function (e) {
      return e && e.date && (BOOT.readOnly || e.personal !== false) && examStartAt(e);
    });
  }
  function sortedExams(list) {
    return (list || visibleExams()).slice().sort(function (a, b) {
      return (examStartAt(a) - examStartAt(b)) || String(a.title || '').localeCompare(String(b.title || ''));
    });
  }
  function examsInRange(from, to) {
    var f = U.today(from), t = U.today(to);
    return sortedExams(visibleExams().filter(function (e) { return e.date >= f && e.date <= t; }));
  }
  var examColorMap = {};
  function buildExamColors() {
    var names = [];
    visibleExams().forEach(function (e) {
      var n = String(e.title || '').trim();
      if (n && names.indexOf(n) < 0) names.push(n);
    });
    names.sort();
    examColorMap = {};
    names.forEach(function (n, i) {
      examColorMap[n] = colorMap[n] || presetColor(n) || PALETTE[i % PALETTE.length];
    });
  }
  function examColorOf(title) {
    return examColorMap[String(title || '').trim()] || presetColor(title) || PALETTE[0];
  }
  /** 距开考 / 进行中 / 已结束（与 Flutter examStatus 同口径） */
  function examStatus(e, now) {
    var s = examStartAt(e);
    if (!s) return { label: '', live: false, done: false };
    var end = examEndAt(e) || new Date(s.getTime() + 7200000);
    if (now >= end) return { label: '已结束', live: false, done: true };
    if (now >= s) return { label: '进行中', live: true, done: false };
    var minutes = Math.floor((s - now) / 60000);
    if (minutes < 60) return { label: countdownText(minutes), live: false, done: false };
    var days = Math.floor((new Date(s.getFullYear(), s.getMonth(), s.getDate()) -
      new Date(now.getFullYear(), now.getMonth(), now.getDate())) / 86400000);
    if (days <= 0) return { label: countdownText(minutes), live: false, done: false };
    return { label: days + ' 天后', live: false, done: false };
  }
  /** 本周有考试时的横幅 */
  function examWeekNote(list, week) {
    return C('div', { class: 'kb-change-note kb-exam-note' },
      Panel.icon('calendar'),
      C('div', { class: 'kb-change-text' },
        C('div', { class: 'kb-notice-row' }, C('b', { text: '第' + week + '周 · 期末考试（' + list.length + ' 门）' })),
        list.map(function (e) {
          return C('div', { class: 'kb-notice-row' },
            C('span', {
              text: fmtMD(e.date) + ' ' + DAY_CN[dayIdx(e.date)].replace('星期', '周') + ' ' + (e.start || '--:--') + '–' + (e.end || '--:--') +
                ' · ' + (e.title || '') + (e.place ? ' · ' + e.place : '')
            }));
        })));
  }
  /** 期末考试安排卡片（今日卡片下方） */
  function examScheduleCard() {
    var list = sortedExams(visibleExams());
    if (!list.length) return null;
    var first = examStartAt(list[0]), last = examStartAt(list[list.length - 1]);
    var range = (first.getMonth() === last.getMonth() && first.getDate() === last.getDate())
      ? (first.getMonth() + 1) + '月' + first.getDate() + '日'
      : (first.getMonth() + 1) + '月' + first.getDate() + '日 – ' + (last.getMonth() + 1) + '月' + last.getDate() + '日';
    var kinds = [];
    list.forEach(function (e) {
      var k = String(e.kind || '').trim();
      if (k && kinds.indexOf(k) < 0) kinds.push(k);
    });
    var card = C('div', { class: 'card kb-exam-card' });
    card.appendChild(C('div', { class: 'card-title' },
      C('span', { text: '期末考试安排' }),
      C('span', { class: 'sub', text: '共 ' + list.length + ' 门 · ' + range + (kinds.length ? ' · ' + kinds.join(' · ') : '') })));
    var now = new Date();
    var rows = C('div', { class: 'kb-exam-list' });
    list.forEach(function (e) {
      var s = examStartAt(e);
      var st = examStatus(e, now);
      var col = examColorOf(e.title);
      var sub = [(e.start || '') + (e.end ? '–' + e.end : ''), e.place || '考场待定', e.note || ''].filter(Boolean).join(' · ');
      rows.appendChild(C('div', {
        class: 'kb-exam-row' + (st.done ? ' is-done' : '') + (st.live ? ' is-live' : ''),
        style: { '--exam-c': col[0], '--exam-c2': col[1] },
        onclick: function (ex) { return function () { showExam(ex); }; }(e)
      },
        C('div', { class: 'kb-exam-date' },
          C('b', { text: (s.getMonth() + 1) + '月' + s.getDate() + '日' }),
          C('span', { text: DAY_CN[dayIdx(e.date)].replace('星期', '周') })),
        C('i', { class: 'kb-exam-bar' }),
        C('div', { class: 'kb-exam-main' },
          C('b', { class: 'kb-exam-title', text: e.title || '' }),
          C('span', { class: 'kb-exam-sub', text: sub })),
        st.label ? C('span', { class: 'kb-exam-status' + (st.live ? ' is-live' : ''), text: st.label }) : null));
    });
    card.appendChild(rows);
    return card;
  }
  function showExam(e) {
    var s = examStartAt(e);
    var st = examStatus(e, new Date());
    var col = examColorOf(e.title);
    var head = C('div', { class: 'kb-detail-head', style: { background: 'linear-gradient(135deg,' + col[0] + ',' + col[1] + ')' } },
      C('div', { class: 'kb-detail-kind', text: '期末考试' + (e.kind ? ' · ' + e.kind : '') }),
      C('div', { class: 'kb-detail-name', text: e.title || '' }),
      C('div', {
        class: 'kb-detail-time',
        text: (s ? fmtMD(e.date) + ' ' + DAY_CN[dayIdx(e.date)] + ' · ' : '') + (e.start || '--:--') + '–' + (e.end || '--:--') +
          (st.label ? ' · ' + st.label : '')
      }));
    var rows = [
      ['日期', fmtMD(e.date) + ' ' + DAY_CN[dayIdx(e.date)]],
      ['时间', (e.start || '—') + '–' + (e.end || '—')],
      ['考场', e.place || '待定'],
      ['监考老师', e.teacher || ''],
      ['备注', e.note || '']
    ];
    var dl = C('dl', { class: 'kv' });
    rows.forEach(function (r) {
      if (!r[1]) return;
      dl.appendChild(C('dt', { text: r[0] }));
      dl.appendChild(C('dd', { text: r[1] }));
    });
    Panel.ui.drawer({
      title: '考试详情',
      body: [head, dl],
      actions: [{ label: '关闭', class: 'btn-ghost' }]
    });
  }

  /* ---------------- 临时活动（settings.events） ----------------
     移植自 Flutter _ActivityCard：按节次铺进课表网格的橙色活动块 */
  function eventList() {
    var a = doc && doc.settings && doc.settings.events;
    return Array.isArray(a) ? a : [];
  }
  function showEvent(ev) {
    var head = C('div', { class: 'kb-detail-head kb-event-head' },
      C('div', { class: 'kb-detail-kind', text: '活动' }),
      C('div', { class: 'kb-detail-name', text: ev.title || '集体活动' }),
      C('div', { class: 'kb-detail-time', text: fmtMD(ev.date) + ' ' + DAY_CN[dayIdx(ev.date)] + ' · 第 ' + ev.start + '–' + ev.end + ' 节' }));
    var dl = C('dl', { class: 'kv' });
    [
      ['日期', fmtMD(ev.date) + ' ' + DAY_CN[dayIdx(ev.date)]],
      ['节次', '第' + ev.start + '–' + ev.end + '节'],
      ['地点', ev.place || '待定'],
      ['备注', ev.note || '']
    ].forEach(function (r) {
      if (!r[1]) return;
      dl.appendChild(C('dt', { text: r[0] }));
      dl.appendChild(C('dd', { text: r[1] }));
    });
    Panel.ui.drawer({
      title: '活动详情',
      body: [head, dl],
      actions: [{ label: '关闭', class: 'btn-ghost' }]
    });
  }

  function mentorRangeText(m, ps) {
    return periodOf(ps, m.start).start + '-' + periodOf(ps, m.end).end;
  }

  /** 本周答疑提示条（网格上方）：一眼看到这周的宿舍安排 */
  function mentorNote(m) {
    var cfg = mentoringCfg() || {};
    var ps = periods();
    return C('div', {
      class: 'kb-mentor-note',
      onclick: function () { showMentor(m); }
    },
      Panel.icon('info'),
      C('div', { class: 'kb-mentor-text' },
        C('b', { text: '第' + m.week + '周 · ' + (cfg.title || '专业答疑') + ' · ' + dormText(m) }),
        C('span', { text: mentorRangeText(m, ps) + ' · ' + (cfg.note || '地图学实验课后留下，约 30-40 分钟') })));
  }

  /* 校运会观赛等「放假日里的活动块」：数据在 swap.block（name/start/end/time/place），
     start/end 是节次（决定卡片在网格里的行位），time 是真实钟点（卡片/日历展示用） */
  function blockText(b) {
    return (b.time || '') + (b.place ? ' · ' + b.place : '');
  }

  /* ---- 活动块精确对位（红线同款规则） ----
     任意钟点 → 网格内像素偏移：落在某节内按该节起止线性插值；恰在节界/空隙取中点。
     红线（kb-now-line）就是这么定位的，观赛卡用同一套，保证 10:00-11:00 视觉对准。 */
  function gridOffsetAt(grid, ps, min) {
    var slots = [];
    for (var i = 0; i < ps.length; i++) {
      var s = grid.querySelector('.kb-slot[data-period-index="' + i + '"]');
      if (!s) return null;
      slots.push(s);
    }
    var gTop = grid.getBoundingClientRect().top;
    var first = slots[0].getBoundingClientRect();
    var last = slots[slots.length - 1].getBoundingClientRect();
    if (min <= minutesOf(ps[0].start)) return first.top - gTop;
    if (min >= minutesOf(ps[ps.length - 1].end)) return last.bottom - gTop;
    for (var j = 0; j < ps.length; j++) {
      var a = minutesOf(ps[j].start), b = minutesOf(ps[j].end);
      var rect = slots[j].getBoundingClientRect();
      if (min === a) return rect.top - gTop;
      if (min > a && min < b) return rect.top - gTop + (min - a) / (b - a) * rect.height;
      if (min === b && j < ps.length - 1) return rect.bottom - gTop;
      if (min > b && j < ps.length - 1 && min < minutesOf(ps[j + 1].start)) {
        var ng = slots[j + 1].getBoundingClientRect();
        return (rect.bottom + ng.top) / 2 - gTop;
      }
    }
    return null;
  }

  /* 活动块卡定位/重定位：render 与 30s ticker 都会跑，窗口断点变化也能在半分钟内自愈 */
  function positionBlockCards() {
    if (!host) return;
    var ps = periods();
    host.querySelectorAll('.kb-grid').forEach(function (grid) {
      grid.querySelectorAll('.kb-course[data-bstart]').forEach(function (card) {
        var sMin = +card.dataset.bstart, eMin = +card.dataset.bend;
        if (!(sMin >= 0) || !(eMin > sMin)) return;
        var cell = grid.querySelector('.kb-cell[data-col="' + card.dataset.col + '"]');
        if (!cell) return;
        var top = gridOffsetAt(grid, ps, sMin);
        var bottom = gridOffsetAt(grid, ps, eMin);
        if (top == null || bottom == null || bottom - top <= 18) return;
        var cRect = cell.getBoundingClientRect();
        var gRect = grid.getBoundingClientRect();
        var lanes = Math.max(1, +card.dataset.lanes || 1);
        var lane = Math.max(0, +card.dataset.lane || 0);
        var cellW = cRect.width / lanes;
        var gap = cellW < 70 ? 1 : 2;
        var w = Math.max(8, cellW - gap * 2);
        card.style.position = 'absolute';
        card.style.margin = '0';
        /* 绝对定位后必须清掉回退用的 grid-area，否则按 CSS Grid 规范绝对定位子项
           仍以原网格区域为包含块，top/left 会再叠加一次行列偏移 */
        card.style.gridArea = 'auto';
        card.style.top = (top + 2).toFixed(1) + 'px';
        card.style.height = Math.max(30, bottom - top - 4).toFixed(1) + 'px';
        card.style.left = (cRect.left - gRect.left + lane * cellW + gap).toFixed(1) + 'px';
        card.style.width = w.toFixed(1) + 'px';
      });
    });
  }

  function showOffBlock(dateStr, b) {
    var dl = C('dl', { class: 'kv' });
    [
      ['日期', fmtMD(dateStr) + ' ' + DAY_CN[dayIdx(dateStr)]],
      ['时间', blockText(b)],
      ['内容', b.name || '集体活动']
    ].forEach(function (r) {
      dl.appendChild(C('dt', { text: r[0] }));
      dl.appendChild(C('dd', { text: r[1] }));
    });
    Panel.ui.drawer({
      title: b.name || '集体活动',
      body: [
        C('div', { class: 'kb-detail-head kb-event-head' },
          C('div', { class: 'kb-detail-name', text: b.name || '集体活动' }),
          C('div', { class: 'kb-detail-time', text: fmtMD(dateStr) + ' ' + DAY_CN[dayIdx(dateStr)] + ' · ' + blockText(b) })),
        dl
      ]
    });
  }

  function showMentor(m) {
    var cfg = mentoringCfg() || {};
    var ps = periods();
    var dl = C('dl', { class: 'kv' });
    [
      ['周次', '第 ' + m.week + ' 周 · ' + DAY_CN[(m.day || 1) - 1]],
      ['时间', mentorRangeText(m, ps) + '（' + (cfg.note || '课后留下约 30-40 分钟') + '）'],
      ['答疑对象', dormText(m)],
      ['形式', cfg.form || '以宿舍为单位，和班主任面对面聊专业学习与大学生活']
    ].forEach(function (r) {
      dl.appendChild(C('dt', { text: r[0] }));
      dl.appendChild(C('dd', { text: r[1] }));
    });
    Panel.ui.drawer({
      title: cfg.title || '专业答疑',
      body: [
        C('div', { class: 'kb-detail-head kb-mentor-head' },
          C('div', { class: 'kb-detail-name', text: dormText(m) }),
          C('div', { class: 'kb-detail-time', text: mentorRangeText(m, ps) + ' · 第 ' + m.week + ' 周 ' + DAY_CN[(m.day || 1) - 1] })),
        dl
      ]
    });
  }

  /* ---------------- 左右滑动切周 ----------------
     自写 pointer 手势引擎在真机 WebView 上连修多版仍不可靠（触摸隐式捕获 / compositor
     接管 / 出界事件 / 快滑打断，一坑接一坑），2026-10-17 先换原生 scroll-snap，同日
     「手感实验室」三方案实测（同一真实课表：A 原生 snap / B Swiper / C Embla）后
     按用户手感判定整体换成 Embla 8 分页：拖拽、动量、中途抓停全由 Embla 处理，
     JS 只做 settle 后重建居中 + 拖后 click 抑制兜底。见 enableEmbla。 */
  var slideDir = 0;      /* 下一次 render 的入场方向（仅箭头/概览回退用）：1=从右入，-1=从左入 */
  var dragMoved = false; /* 鼠标拖卷过 → 抑制随后的课程卡片 click */
  var quietGrid = false; /* 滑动落定后的重建：课程卡片不做入场动画（页面已由滚动就位） */

  function goWeek(dir) {
    var t = activeWeek() + dir;
    if (t < 1 || t > weekOptions().length) return;
    if (!doc.settings.showAllWeeks && emblaInst && curPageWeeks.length >= 2) {
      var i = curPageWeeks.indexOf(activeWeek());
      /* 全周渲染后窗口就是 1-20 周：除首尾外始终有邻页，箭头走 Embla 原生平滑翻页
         （settle 走 syncChrome 轻更新，与手指滑动完全一致） */
      if (i >= 0 && (dir > 0 ? i < curPageWeeks.length - 1 : i > 0)) {
        if (dir > 0) emblaInst.scrollNext(); else emblaInst.scrollPrev();
        return;
      }
    }
    slideDir = dir;                              /* 概览模式/边界回退：保留入场动画 */
    viewWeek = t;
    render();
  }

  function sectionOf(n) { return n <= 5 ? 'morning' : n <= 9 ? 'afternoon' : 'evening'; }

  /**
   * 按实际作息生成网格行：第 1 行表头；每个时段前有独立分段行；
   * 同时段内超过 15 分钟的课间额外占一行，避免与 5 分钟课间一样高。
   */
  function periodLayout(ps) {
    var rows = {}, separators = [], row = 2;
    var lastSection = null, lastEnd = null;
    ps.forEach(function (p) {
      var section = sectionOf(p.n);
      if (lastSection === null || section !== lastSection) {
        separators.push({ type: 'section', row: row, section: section });
        row++;
      } else if (lastEnd !== null) {
        var gap = minutesOf(p.start) - lastEnd;
        if (gap >= 15) {
          separators.push({ type: 'break', row: row, minutes: gap, before: p.n });
          row++;
        }
      }
      rows[p.n] = row;
      row++;
      lastSection = section;
      lastEnd = minutesOf(p.end);
    });
    return { rows: rows, separators: separators };
  }

  function periodGridRow(ps, n) {
    return periodLayout(ps).rows[n];
  }

  /* ---- 横向切周控制器（Embla 8，2026-10-17 第五版）----
     手机上「手感实验室」（lab.html：同一张真实课表三栏 A 原生 snap / B Swiper / C Embla）
     实测用户判定：Embla 手感最爽、Swiper 次之、原生 snap 平庸 → 换 Embla。
     结构：.kb-scroll=视口(overflow:hidden)，.kb-track=container，.kb-page=slide；
     触摸/鼠标拖拽与动量、中途抓停全由 Embla 自己的物理处理（自写鼠标拖卷引擎删除）。
     JS 只做两件事：① settle（动量+吸附完全结束）读当前页 → 静默重建居中；
     ② pointer 轨迹 >6px 时置 dragMoved 兜底抑制课程卡 click（双保险，Embla 自带 click 防误触）。 */
  var emblaInst = null;      /* 当前 render 的 Embla 实例（每次 render 重建、旧的销毁） */
  var curPageWeeks = [];     /* 当前 embla 窗口内的周次（与页序对齐），供 goWeek 边界判断 */

  function loadEmbla(cb) {
    if (window.EmblaCarousel) return cb();
    var s = document.createElement('script');
    s.src = 'assets/vendor/embla/embla-carousel.umd.js';
    s.onload = cb;
    document.head.appendChild(s);
  }

  function enableEmbla(scroll, week, weeks) {
    curPageWeeks = weeks;
    if (weeks.length < 2) return;
    function boot() {
      if (emblaInst) { try { emblaInst.destroy(); } catch (e) {} emblaInst = null; }
      var idx = Math.max(0, weeks.indexOf(week));
      scroll.classList.add('kb-embla');        /* 触发 .kb-track will-change: transform（常驻合成层） */
      emblaInst = EmblaCarousel(scroll, {
        align: 'start', startIndex: idx,
        loop: false, containScroll: false, dragFree: false, skipSnaps: false
      });
      /* select：目标页一确定就更新周条（不必等动量完全落定），消除「慢一秒」 */
      emblaInst.on('select', function () {
        if (!emblaInst) return;
        var i = emblaInst.selectedScrollSnap();
        var page = scroll.querySelectorAll('.kb-page')[i];
        var w = page ? Number(page.getAttribute('data-w')) : 0;
        if (!w || w === activeWeek()) return;
        viewWeek = w;
        syncChrome(w);
      });
      emblaInst.on('settle', function () {
        if (!emblaInst) return;
        var i = emblaInst.selectedScrollSnap();
        var page = scroll.querySelectorAll('.kb-page')[i];
        var w = page ? Number(page.getAttribute('data-w')) : 0;
        if (!w || w === activeWeek()) return;
        viewWeek = w;
        syncChrome(w);                           /* 轻更新周条/节数/now 线，DOM 与实例不动 */
      });
      /* 拖动过 → 抑制随后的课程卡 click（每手势起点复位） */
      var sx = 0, moved = false, pid = -1;
      scroll.addEventListener('pointerdown', function (e) { sx = e.clientX; moved = false; pid = e.pointerId; }, true);
      scroll.addEventListener('pointermove', function (e) {
        if (e.pointerId === pid && Math.abs(e.clientX - sx) > 6) moved = true;
      }, true);
      scroll.addEventListener('pointerup', function () {
        if (moved) { dragMoved = true; setTimeout(function () { dragMoved = false; }, 160); }
        pid = -1; moved = false;
      }, true);
    }
    if (window.EmblaCarousel) boot(); else loadEmbla(boot);
  }

  /* 当前视角周对应网格（全周渲染后 host 里有 20 个 .kb-grid，now 高亮/now 线只挂视角页） */
  function activeGrid() {
    return host.querySelector('.kb-page[data-w="' + activeWeek() + '"] .kb-grid');
  }

  /* 滑动落定后的周条轻更新：只改文案/下拉值/回到本周按钮/节数，不重建 DOM 也不动 embla */
  function syncChrome(w) {
    var now = new Date();
    var weekStart = U.addDays(U.mondayOf(now), (w - currentWeek()) * 7);
    var bar = host.querySelector('.kb-bar');
    if (bar) {
      var txt = bar.querySelector('.kb-week-text');
      if (txt) {
        var b = txt.querySelector('b');
        if (b) b.textContent = '第 ' + w + ' 周';
        var span = txt.querySelector('span');
        if (span) span.textContent = U.fmtDate(weekStart) + ' - ' + U.fmtDate(U.addDays(weekStart, 6));
      }
      var sel = bar.querySelector('.kb-week-select');
      if (sel) sel.value = String(w);
      var isCur = w === currentWeek();
      var todayBtn = bar.querySelector('.kb-today-btn');
      if (isCur) { if (todayBtn) todayBtn.remove(); }
      else if (!todayBtn) {
        var tools = bar.querySelector('.kb-tools');
        if (tools) tools.appendChild(C('button', {
          class: 'chip kb-today-btn', type: 'button',
          onclick: function () { viewWeek = 0; render(); }
        }, '回到本周'));
      }
    }
    var visible = doc.courses.filter(function (c) { return !personalHidden(c) && inWeek(c, w); });
    var note = host.querySelector('.kb-extra-note');
    if (note) note.textContent = '本周 ' + visible.length + ' 节课';
    updateNow();
  }

  function subscriptionUrls() {
    var http = '';
    var configured = BOOT.webcalUrl ? String(BOOT.webcalUrl).trim() : '';
    if (configured) {
      http = configured.replace(/^webcal:/i, 'https:');
    } else if (Panel.github.mode() === 'php' && /^https?:$/.test(location.protocol)) {
      var url = new URL('api.php', location.href);
      url.search = '';
      url.hash = '';
      url.searchParams.set('m', MOD);
      url.searchParams.set('a', 'ics');
      if (BOOT.token) url.searchParams.set('token', BOOT.token);
      http = url.href;
    }
    if (!http) return null;
    return { http: http, webcal: http.replace(/^https?:/i, 'webcal:') };
  }

  function copyText(text) {
    if (navigator.clipboard && window.isSecureContext) {
      return navigator.clipboard.writeText(text);
    }
    return new Promise(function (resolve, reject) {
      var area = document.createElement('textarea');
      area.value = text;
      area.setAttribute('readonly', '');
      area.style.position = 'fixed';
      area.style.opacity = '0';
      document.body.appendChild(area);
      area.select();
      var copied = false;
      try { copied = document.execCommand('copy'); } catch (e) {}
      area.remove();
      copied ? resolve() : reject(new Error('浏览器拒绝了复制操作'));
    });
  }

  function showSubscription() {
    var urls = subscriptionUrls();
    if (!urls) {
      Panel.ui.toast('当前环境没有可用的日历订阅地址', 'error');
      return;
    }
    var input = C('input', {
      class: 'input kb-subscribe-url',
      type: 'text',
      value: urls.webcal,
      readonly: true,
      onFocus: function (e) { e.target.select(); }
    });
    Panel.ui.drawer({
      title: '日历订阅',
      bodyClass: 'kb-subscribe-body',
      body: [
        C('div', {
          class: 'kb-subscribe-note',
          text: '复制订阅链接，在手机上导入，即可随时同步最新课表并获得系统级日程上课提醒（仅在安卓上实测）'
        }),
        C('div', { class: 'kb-subscribe-step', text: '导入方式：' }),
        C('div', { class: 'kb-subscribe-step', text: 'iPhone 订阅 [日历-日历-添加日历-添加订阅日历]' }),
        C('div', { class: 'kb-subscribe-step', text: '安卓设备订阅 [日历-添加日历/日程导入-URL导入/URL日历] (名字可能有不同)' }),
        input
      ],
      actions: [
        {
          label: '复制订阅链接',
          class: 'btn-primary',
          closeOnClick: false,
          onClick: function (close) {
            copyText(urls.webcal).then(function () {
              Panel.ui.toast('订阅链接已复制', 'success');
              close();
            }).catch(function (e) {
              Panel.ui.toast('复制失败：' + e.message, 'error');
            });
            return false;
          }
        }
      ]
    });
  }

  /* ---------------- 课表高度自适应（对齐 Flutter _GridLayout / fittedRowHeight） ----------------
     目标：课表网格是首屏第一块内容，并且整张表尽量在不滚动的情况下放进当前视口：
     可用高度 = 视口高度 − 上下内边距 − 12；在 [24, fallback] 之间二分求最大行高，
     fallback 桌面 64 / 窄屏(<700) 70；行高 < 58 时进入 dense（表头 46 / 分段 20 / 课间 17），
     否则 62 / 26 / 22。由 CSS 变量驱动所有预渲染周页的 grid-template-rows。 */
  function fitGridMetrics() {
    var vp = document.getElementById('viewport');
    var ps = periods();
    var layout = periodLayout(ps);
    var secCount = 0, brkCount = 0;
    layout.separators.forEach(function (it) { if (it.type === 'section') secCount++; else brkCount++; });
    var avail = 0;
    if (vp) {
      var cs = getComputedStyle(vp);
      var padTop = parseFloat(cs.paddingTop) || 0;
      var padBottom = parseFloat(cs.paddingBottom) || 0;
      avail = vp.clientHeight - padTop - padBottom - 12;
    }
    if (!(avail > 0)) avail = Math.max(320, (window.innerHeight || 800) - 44);
    function totalFor(r) {
      var dense = r < 58;
      var head = dense ? 46 : 62;
      var sec = dense ? 20 : 26;
      var brk = dense ? 17 : 22;
      return head + secCount * sec + brkCount * brk + ps.length * r;
    }
    var hostW = (host && host.clientWidth) || (vp && vp.clientWidth) || window.innerWidth;
    var minR = 24, maxR = hostW < 700 ? 70 : 64;
    var row;
    if (totalFor(minR) > avail) row = minR;
    else {
      var lo = minR, hi = maxR;
      for (var i = 0; i < 16; i++) {
        var mid = (lo + hi) / 2;
        if (totalFor(mid) <= avail) lo = mid; else hi = mid;
      }
      row = Math.floor(lo * 100) / 100;
    }
    var dense = row < 58;
    return { row: row, head: dense ? 46 : 62, sec: dense ? 20 : 26, brk: dense ? 17 : 22 };
  }

  function applyGridFit() {
    if (!host) return;
    var m = fitGridMetrics();
    host.style.setProperty('--kb-row-h', m.row + 'px');
    host.style.setProperty('--kb-head-h', m.head + 'px');
    host.style.setProperty('--kb-sec-h', m.sec + 'px');
    host.style.setProperty('--kb-break-h', m.brk + 'px');
  }

  /* 按实际作息行类型生成 grid-template-rows（表头 / 分段 / 课间 / 节次），高度全部走 CSS 变量，随视口实时变化 */
  function gridRowTemplate(layout, ps) {
    var maxRow = 1, kind = { 1: 'head' };
    layout.separators.forEach(function (it) {
      kind[it.row] = it.type === 'section' ? 'sec' : 'brk';
      if (it.row > maxRow) maxRow = it.row;
    });
    ps.forEach(function (p) {
      var r = layout.rows[p.n];
      kind[r] = 'row';
      if (r > maxRow) maxRow = r;
    });
    var parts = ['var(--kb-head-h, 60px)'];
    for (var r = 2; r <= maxRow; r++) {
      var k = kind[r];
      parts.push(k === 'sec' ? 'var(--kb-sec-h, 26px)' : k === 'brk' ? 'var(--kb-break-h, 20px)' : 'var(--kb-row-h, 62px)');
    }
    return parts.join(' ');
  }

  /* ---------------- 渲染 ---------------- */
  function render() {
    if (!host) return;
    host.textContent = '';
    /* 先按当前视口算出网格行高，随后建 DOM 时直接用变量排版 */
    applyGridFit();
    var s = doc.settings;
    var week = activeWeek();
    var now = new Date();
    var weekStart = U.addDays(U.mondayOf(now), (week - currentWeek()) * 7);
    var visible = doc.courses.filter(function (c) { return !personalHidden(c) && inWeek(c, week); });

    var bar = C('div', { class: 'card kb-bar' },
      C('div', { class: 'kb-week' },
        C('button', { class: 'kb-arrow', type: 'button', title: '上一周', html: Panel.iconHtml('chevronL'), onclick: function () { goWeek(-1); } }),
        C('select', {
          class: 'select kb-week-select',
          'aria-label': '选择教学周',
          onchange: function (e) {
            viewWeek = Number(e.target.value);
            render();
          }
        }, weekOptions().map(function (w) {
          return C('option', {
            value: String(w),
            selected: w === week,
            text: '第 ' + w + ' 周' + (w === currentWeek() ? '（本周）' : '')
          });
        })),
        C('div', { class: 'kb-week-text' },
          C('b', { text: '第 ' + week + ' 周' }),
          C('span', { text: U.fmtDate(weekStart) + ' - ' + U.fmtDate(U.addDays(weekStart, 6)) })),
        C('button', { class: 'kb-arrow', type: 'button', title: '下一周', html: Panel.iconHtml('chevronR'), onclick: function () { goWeek(1); } })),
      C('div', { class: 'kb-tools' },
        C('button', {
          class: 'chip' + (s.showAllWeeks ? ' active' : ''), type: 'button',
          onclick: function () {
            s.showAllWeeks = !s.showAllWeeks;
            ctx.api.set(MOD, 'settings.showAllWeeks', s.showAllWeeks).catch(function () {});
            render();
          }
        }, s.showAllWeeks ? '显示：全部周' : '显示：本周'),
        (function () {
          if (!labDutyCfg()) return null;
          var md = myLabDuty();
          var label = '值日安排';
          if (md) {
            if (md.duty.date) { var dd = U.parseDate(md.duty.date); label = '我的值日 · ' + (dd.getMonth() + 1) + '/' + dd.getDate(); }
            else label = '我的值日 · ' + (md.duty.label || '待定');
          }
          return C('button', {
            class: 'chip', type: 'button', title: '实验室值日安排',
            onclick: function () { showLabDutyRoster(md ? md.duty.week : null); }
          }, label);
        })(),
        C('button', {
          class: 'chip', type: 'button', title: '订阅日历：复制链接到手机日历，随时同步最新课表',
          onclick: function () { showSubscription(); }
        }, '日历订阅'),
        BOOT.readOnly ? null :
          C('button', { class: 'chip', type: 'button', onclick: function () { Panel.navigate('settings'); } }, '课表设置'),
        /* 工具行在手机端是不换行的横向滚动行：回到本周放这里（margin-left:auto 靠右），
           出现/消失只横向伸缩，不会像挤在周条里那样顶高一整行 */
        week === currentWeek() ? null : C('button', {
          class: 'chip kb-today-btn', type: 'button',
          onclick: function () { viewWeek = 0; render(); }
        }, '回到本周')));

    /* ---- 1. 课表网格（首屏第一块，对齐 Flutter TimetableWeekPager 在 AppCard 中置顶）----
       滑动切周 = Embla 分页（第五版，手感实验室实测用户选定），并按用户建议
       1-20 周全部预渲染成 slides（1.0.19）：
       滑动/惯性全程纯合成，settle 后只轻更新周条文案（syncChrome），
       不再整棵重建 DOM —— 彻底消灭快甩跟不上的掉帧。 */
    var scroll = C('div', { class: 'card kb-scroll' });
    var track = C('div', { class: 'kb-track' });
    scroll.appendChild(track);
    var pageWeeks = s.showAllWeeks ? [week] : weekOptions().slice();
    pageWeeks.forEach(function (w) {
      var page = C('div', { class: 'kb-page', 'data-w': w });
      var grid = C('div', { class: 'kb-grid' });
      page.appendChild(grid);
      track.appendChild(page);
      if (w !== week || quietGrid) grid.classList.add('kb-quiet');   /* 邻页/落定重建：卡片不播入场动画 */
      if (slideDir && w === week) {
        var inClass = slideDir > 0 ? 'kb-in-next' : 'kb-in-prev';
        grid.classList.add(inClass);
        /* 动画结束立即摘掉：fill both 的 transform 会压过后续 transform */
        grid.addEventListener('animationend', function () { grid.classList.remove(inClass); }, { once: true });
      }
      buildGrid(grid, w);
    });
    slideDir = 0;
    quietGrid = false;
    host.appendChild(scroll);
    if (!s.showAllWeeks) enableEmbla(scroll, week, pageWeeks);
    else if (emblaInst) { try { emblaInst.destroy(); } catch (e) {} emblaInst = null; }

    /* ---- 2. 标题信息行（姓名 / 学号 / 学期 / 本周节数）---- */
    host.appendChild(C('div', { class: 'kb-meta' },
      C('span', { text: s.student || '' }),
      C('span', { class: 'dot', text: '·' }),
      C('span', { text: s.studentNo || '' }),
      C('span', { class: 'dot', text: '·' }),
      C('span', { text: s.term || '' }),
      C('span', { class: 'dot', text: '·' }),
      C('span', { class: 'kb-extra-note', text: '本周 ' + visible.length + ' 节课' })));

    /* ---- 3. 周导航 + 工具条 ---- */
    host.appendChild(bar);

    /* 本周专业答疑：全部周概览没有具体周次，不显示 */
    var mEntry = s.showAllWeeks ? null : mentoringFor(week);
    if (mEntry) host.appendChild(mentorNote(mEntry));

    /* 本周临时调课（改地点等）：只提示落在这一周的改动 */
    var wkChanges = s.showAllWeeks ? [] : changeList().filter(function (o) {
      if (!o || !o.place || !courseById(o.course)) return false;
      var d = U.parseDate(o.date);
      return d >= weekStart && d <= U.addDays(weekStart, 6);
    });
    if (wkChanges.length) host.appendChild(changeNote(wkChanges));

    /* 本周带提醒的放假日（校运会等）：只提示落在这一周的 */
    var wkOffNotes = s.showAllWeeks ? [] : swapList().filter(function (e) {
      if (!e || e.mode !== 'off' || !e.note) return false;
      var d = U.parseDate(e.date);
      return d >= weekStart && d <= U.addDays(weekStart, 6);
    });
    if (wkOffNotes.length) host.appendChild(offNote(wkOffNotes));

    /* 本周全局通知（线上考试等）：区间与本周有交集才显示 */
    var wkNotices = s.showAllWeeks ? [] : noticeList().filter(function (n) {
      if (!n || !n.start || !n.end) return false;
      var a = U.parseDate(n.start), b = U.parseDate(n.end);
      return b >= weekStart && a <= U.addDays(weekStart, 6);
    });
    if (wkNotices.length) host.appendChild(noticeNote(wkNotices));

    /* 本周考试安排（期末考试）与实验室值日横幅：全部周概览不显示 */
    var wkExams = s.showAllWeeks ? [] : examsInRange(weekStart, U.addDays(weekStart, 6));
    if (wkExams.length) host.appendChild(examWeekNote(wkExams, week));
    var wkDuty = s.showAllWeeks ? null : labDutyWeekOf(week);
    if (wkDuty) {
      var dutyNote = labDutyNote(wkDuty, myLabDuty());
      if (dutyNote) host.appendChild(dutyNote);
    }

    /* ---- 4. 今日课程 + 期末考试安排 ---- */
    todayHost = C('div', { class: 'kb-today-wrap' });
    todayHost.appendChild(buildToday(periods()));
    host.appendChild(todayHost);
    var examCard = examScheduleCard();
    if (examCard) host.appendChild(examCard);
    updateNow();
  }

  /**
   * 渲染一周的课表格子（render 的网格部分；拖动时预渲染相邻周也复用。
   * 只含节次网格本体：表头/节次列/课程卡，不含顶部周条与今日卡片）。
   */
  function buildGrid(grid, week) {
    var showAll = !!doc.settings.showAllWeeks;
    var now = new Date();
    var todayIdx = (now.getDay() + 6) % 7;
    var weekStart = U.addDays(U.mondayOf(now), (week - currentWeek()) * 7);
    var isCurWeek = week === currentWeek();
    var visible = doc.courses.filter(function (c) { return !personalHidden(c) && inWeek(c, week); });

    /* 每列日期的显示方案（调休补课 / 放假）；全部周概览时不套用调休方案 */
    var plans = [];
    for (var pi = 0; pi < 7; pi++) {
      plans.push(showAll ? { kind: 'normal' } : planFor(U.today(U.addDays(weekStart, pi))));
    }

    grid.appendChild(C('div', { class: 'kb-corner', text: '节次', style: { gridRow: '1', gridColumn: '1' } }));
    for (var d = 1; d <= 7; d++) {
      var date = U.addDays(weekStart, d - 1);
      var dpl = plans[d - 1];
      grid.appendChild(C('div', {
        class: 'kb-day' +
          (isCurWeek && d - 1 === todayIdx ? ' is-today' : '') +
          (dpl.kind !== 'normal' ? ' is-override' : '') +
          (dpl.kind === 'off' ? ' is-off' : ''),
        style: { gridRow: '1', gridColumn: String(d + 1) }
      },
        C('b', { text: DAY_CN[d - 1] }),
        showAll ? null : C('span', { text: U.fmtDate(date) }),
        dpl.kind !== 'normal'
          ? C('span', { class: 'kb-badge' + (dpl.tone === 'off' ? ' kb-badge-off' : dpl.tone === 'rev' ? ' kb-badge-rev' : ''), text: dpl.badge })
          : null));
    }

    var ps = periods();
    var nowMin = nowMinutes();
    var nowRow = -1;
    var layout = periodLayout(ps);
    grid.style.gridTemplateRows = gridRowTemplate(layout, ps);
    ps.forEach(function (p, i) {
      if (isCurWeek && nowMin >= minutesOf(p.start) && nowMin < minutesOf(p.end)) nowRow = i;
    });

    layout.separators.forEach(function (item) {
      if (item.type === 'section') {
        var label = item.section === 'morning' ? '上午' : item.section === 'afternoon' ? '下午' : '晚上';
        grid.appendChild(C('div', {
          class: 'kb-section kb-section-' + item.section,
          dataset: { section: item.section },
          style: { gridRow: String(item.row), gridColumn: '1 / -1' }
        }, C('b', { text: label })));
      } else {
        grid.appendChild(C('div', {
          class: 'kb-break',
          dataset: { breakRow: String(item.row) },
          style: { gridRow: String(item.row), gridColumn: '1 / -1' }
        }, C('span', { text: item.minutes + ' 分钟' })));
      }
    });

    ps.forEach(function (p, i) {
      var row = layout.rows[p.n];
      grid.appendChild(C('div', {
        class: 'kb-slot' + (nowRow === i ? ' is-now' : ''),
        dataset: { row: String(row), periodIndex: String(i) },
        style: { gridRow: String(row), gridColumn: '1' }
      }, C('b', { text: p.n }), C('span', { text: p.start + '\n' + p.end })));

      for (var d2 = 1; d2 <= 7; d2++) {
        var cpl = plans[d2 - 1];
        grid.appendChild(C('div', {
          class: 'kb-cell' +
            (isCurWeek && d2 - 1 === todayIdx ? ' is-today' : '') +
            (nowRow === i ? ' is-now' : '') +
            (cpl.kind !== 'normal' ? ' is-override' : '') +
            (cpl.kind === 'off' ? ' is-off' : ''),
          dataset: { row: String(row), col: String(d2 + 1) },
          style: { gridRow: String(row), gridColumn: String(d2 + 1) }
        }));
      }
    });

    /* ---- 课程卡片（按天分组：仅时间真正冲突的课程并排，其余占满整列） ---- */
    for (var day = 1; day <= 7; day++) {
      var colPlan = plans[day - 1];
      if (colPlan.kind === 'off') continue;              /* 放假：该列不显示课表 */
      var list;
      if (colPlan.kind === 'map') {
        /* 补课/调休列：按来源日期的星期与教学周取课 */
        list = doc.courses.filter(function (c) { return !personalHidden(c) && c.day === colPlan.srcDay && inWeek(c, colPlan.week); });
      } else {
        list = visible.filter(function (c) { return c.day === day; });
      }
      /* 英语在左、日语在右：同段平局按 id 升序（c13 英语 < c22 日语）显式定序 */
      list = list.slice().sort(function (a, b) {
        return a.start - b.start || a.end - b.end || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
      });
      if (!list.length) continue;

      /* 时间段两两相交的课程归入同一组（传递合并） */
      var groups = [];
      list.forEach(function (c) {
        var merged = [c], rest = [];
        groups.forEach(function (g) {
          var hit = g.some(function (m) { return m.start <= c.end && c.start <= m.end; });
          if (hit) merged = merged.concat(g); else rest.push(g);
        });
        rest.push(merged);
        groups = rest;
      });

      /* 组内分配 lane（同时间段的按最早开课周从左到右），列宽只在组内均分 */
      groups.forEach(function (g) {
        var ordered = g.slice().sort(function (a, b) {
          return a.start - b.start || a.end - b.end || minWeek(a) - minWeek(b)
            || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
        });
        var laneEnds = [];
        ordered.forEach(function (c) {
          var lane = -1;
          for (var i = 0; i < laneEnds.length; i++) {
            if (laneEnds[i] < c.start) { lane = i; break; }
          }
          if (lane === -1) { laneEnds.push(0); lane = laneEnds.length - 1; }
          laneEnds[lane] = c.end;
          c._lane = lane;
        });
        g.forEach(function (c) { c._lanes = laneEnds.length; });
      });

      /* 这一列对应的真实日期：临时调课按日期命中 */
      var colDate = U.today(U.addDays(weekStart, day - 1));

      list.forEach(function (c) {
        var cp = colPlan;
        var sw = cp.kind === 'map' ? cp.week : week;
        var w = 100 / c._lanes;
        var col = colorOf(c.name);
        var chg = changeFor(colDate, c.id);
        var place = chg && chg.place ? chg.place : (c.place || '待定');
        var card = C('div', {
          class: 'kb-course',
          style: {
            '--c1': col[0], '--c2': col[1],
            gridRow: layout.rows[c.start] + ' / span ' +
              (layout.rows[c.end] - layout.rows[c.start] + 1),
            gridColumn: String(day + 1),
            width: 'calc(' + w + '% - 4px)',
            marginLeft: 'calc(' + (c._lane * w) + '% + 2px)',
            marginTop: '2px',
            marginBottom: '2px',
            animationDelay: Math.min(0.3, c.start * 0.04) + 's'
          },
          onclick: function () {
            if (dragMoved) { dragMoved = false; return; }
            showDetail(c, sw, cp.kind === 'map' ? cp : null, chg);
          }
        },
          C('div', { class: 'kb-course-name', text: c.name }),
          C('div', { class: 'kb-course-info' },
            C('span', { text: place }),
            chg ? C('span', { class: 'kb-course-flag', text: '改地点' }) : null),
          C('div', {
            class: 'kb-course-sub',
            text: c.start === c.end ? c.start + ' 节' : c.start + '–' + c.end + ' 节'
          }));
        grid.appendChild(card);
      });
    }

    /* ---- 临时活动（settings.events，如法治教育课）：按节次铺进网格，橙色活动块 ---- */
    if (!showAll) {
      for (var evd = 0; evd < 7; evd++) {
        var evDate = U.today(U.addDays(weekStart, evd));
        eventList().filter(function (ev) { return ev && ev.date === evDate; }).forEach(function (ev) {
          var er1 = layout.rows[ev.start], er2 = layout.rows[ev.end];
          if (!er1 || !er2) return;
          grid.appendChild(C('div', {
            class: 'kb-course kb-activity',
            style: { gridRow: er1 + ' / span ' + (er2 - er1 + 1), gridColumn: String(evd + 2), animationDelay: '0.18s' },
            onclick: function (evx) {
              return function () { if (dragMoved) { dragMoved = false; return; } showEvent(evx); };
            }(ev)
          },
            C('div', { class: 'kb-activity-tag', text: '活动' }),
            C('div', { class: 'kb-course-name', text: ev.title || '集体活动' }),
            C('div', { class: 'kb-course-info' }, C('span', { text: ev.place || '' })),
            C('div', { class: 'kb-course-sub', text: '第' + ev.start + '–' + ev.end + '节' })));
        });
      }
    }

    /* ---- 考试块：按开考时间精确定位，同一天多场考试自动分栏 ---- */
    if (!showAll) {
      var wFrom = U.today(weekStart), wTo = U.today(U.addDays(weekStart, 6));
      var wkExamAll = visibleExams().filter(function (e) { return e.date >= wFrom && e.date <= wTo; });
      function rowAtMin(min) {
        for (var ri = 0; ri < ps.length; ri++) {
          if (min < minutesOf(ps[ri].end)) return layout.rows[ps[ri].n];
        }
        return layout.rows[ps[ps.length - 1].n];
      }
      for (var exd = 0; exd < 7; exd++) {
        var dayExams = wkExamAll.filter(function (e) { return dayIdx(e.date) === exd; })
          .sort(function (a, b) { return examStartAt(a) - examStartAt(b); });
        if (!dayExams.length) continue;
        var groups = [];
        dayExams.forEach(function (e) {
          var sm = minutesOf(e.start), em = e.end ? minutesOf(e.end) : sm + 120;
          e._sMin = sm; e._eMin = em;
          var merged = [e], rest = [];
          groups.forEach(function (g) {
            var hit = g.some(function (m) { return m._sMin < e._eMin && e._sMin < m._eMin; });
            if (hit) merged = merged.concat(g); else rest.push(g);
          });
          rest.push(merged);
          groups = rest;
        });
        groups.forEach(function (g) {
          var ordered = g.slice().sort(function (a, b) {
            return a._sMin - b._sMin || a._eMin - b._eMin;
          });
          var laneEnds = [];
          ordered.forEach(function (e) {
            var lane = -1;
            for (var li = 0; li < laneEnds.length; li++) {
              if (laneEnds[li] <= e._sMin) { lane = li; break; }
            }
            if (lane === -1) { laneEnds.push(0); lane = laneEnds.length - 1; }
            laneEnds[lane] = e._eMin;
            e._lane = lane;
          });
          g.forEach(function (e) { e._lanes = laneEnds.length; });
        });
        dayExams.forEach(function (e) {
          var col = examColorOf(e.title);
          var r1 = rowAtMin(e._sMin), r2 = rowAtMin(Math.max(e._sMin, e._eMin - 1));
          grid.appendChild(C('div', {
            class: 'kb-course kb-exam',
            dataset: {
              bstart: String(e._sMin), bend: String(e._eMin),
              col: String(exd + 2), lane: String(e._lane), lanes: String(e._lanes || 1)
            },
            style: {
              '--c1': col[0], '--c2': col[1],
              gridRow: r1 + ' / span ' + Math.max(1, r2 - r1 + 1),
              gridColumn: String(exd + 2),
              animationDelay: '0.22s'
            },
            onclick: function (ex) {
              return function () { if (dragMoved) { dragMoved = false; return; } showExam(ex); };
            }(e)
          },
            C('div', { class: 'kb-exam-tag', text: examStatus(e, new Date()).live ? '考试中' : '考试' }),
            C('div', { class: 'kb-course-name', text: e.title || '' }),
            C('div', { class: 'kb-course-info' }, C('span', { text: e.place || '考场待定' })),
            C('div', { class: 'kb-course-sub', text: (e.start || '') + '–' + (e.end || '') })));
        });
      }
    }

    /* ---- 专业答疑卡片（按周安排，只在对应周的周一列） ---- */
    var mentor = showAll ? null : mentoringFor(week);
    if (mentor && plans[(mentor.day || 1) - 1].kind !== 'off') {
      var mRow = layout.rows[mentor.start];
      var mRowEnd = layout.rows[mentor.end];
      if (mRow && mRowEnd) {
        grid.appendChild(C('div', {
          class: 'kb-course kb-mentor',
          style: {
            gridRow: mRow + ' / span ' + (mRowEnd - mRow + 1),
            gridColumn: String((mentor.day || 1) + 1),
            animationDelay: '0.24s'
          },
          onclick: function () {
            if (dragMoved) { dragMoved = false; return; }
            showMentor(mentor);
          }
        },
          C('div', { class: 'kb-course-name', text: '专业答疑' }),
          C('div', { class: 'kb-course-info' }, C('span', { text: dormText(mentor) })),
          C('div', { class: 'kb-course-sub', text: '课后 · 约30-40分钟' })));
      }
    }

    /* ---- 放假列里的活动块（校运会观赛等）：与答疑卡同形，橙色区分。
       有钟点时按红线同款插值精确定位（如 10:00-11:00 对准格子真实位置）；
       算不出（无钟点/布局未就绪）则退回按节次占格。 ---- */
    for (var d3 = 1; d3 <= 7; d3++) {
      var bpl = plans[d3 - 1];
      var bb = bpl.kind === 'off' ? bpl.block : null;
      var bRow = bb ? layout.rows[bb.start] : 0;
      var bRowEnd = bb ? layout.rows[bb.end] : 0;
      if (!bRow || !bRowEnd) continue;
      var bDate = U.today(U.addDays(weekStart, d3 - 1));
      var btp = String(bb.time || '').split('-');
      var bStartMin = btp[0] ? minutesOf(btp[0]) : -1;
      var bEndMin = btp[1] ? minutesOf(btp[1]) : -1;
      var bStyle = null;
      if (bStartMin >= 0 && bEndMin > bStartMin) {
        var bCell = grid.querySelector('.kb-cell[data-col="' + (d3 + 1) + '"]');
        var bTop = gridOffsetAt(grid, ps, bStartMin);
        var bBottom = gridOffsetAt(grid, ps, bEndMin);
        if (bCell && bTop != null && bBottom != null && bBottom - bTop > 18) {
          var bRect = bCell.getBoundingClientRect();
          bStyle = {
            position: 'absolute',
            top: bTop.toFixed(1) + 'px',
            height: (bBottom - bTop).toFixed(1) + 'px',
            left: (bRect.left - grid.getBoundingClientRect().left + 2).toFixed(1) + 'px',
            width: (bRect.width - 4).toFixed(1) + 'px'
          };
        }
      }
      if (!bStyle) {
        bStyle = { gridRow: bRow + ' / span ' + (bRowEnd - bRow + 1), gridColumn: String(d3 + 1) };
      }
      grid.appendChild(C('div', {
        class: 'kb-course kb-event',
        dataset: { bstart: String(bStartMin), bend: String(bEndMin), col: String(d3 + 1) },
        style: Object.assign({ animationDelay: '0.24s' }, bStyle),
        onclick: function (blk, ds) {
          return function () {
            if (dragMoved) { dragMoved = false; return; }
            showOffBlock(ds, blk);
          };
        }(bb, bDate)
      },
        C('div', { class: 'kb-course-name', text: bb.name || '集体活动' }),
        C('div', { class: 'kb-course-info' }, C('span', { text: bb.place || '' })),
        C('div', { class: 'kb-course-sub', text: bb.time || '' })));
    }
  }

  /* 重建今日课程卡片（含倒计时 / 进行中 / 已上完状态），供定时刷新调用 */
  function refreshToday() {
    if (!todayHost) return;
    todayHost.textContent = '';
    todayHost.appendChild(buildToday(periods()));
  }

  /* ---- 今日课程 / 下一节（始终按真实周次计算） ---- */
  function buildToday(ps) {
    var card = C('div', { class: 'card kb-today' });
    var now = new Date();
    var todayIdx = (now.getDay() + 6) % 7;
    var week = currentWeek();
    var pl = planFor(U.today(now));
    /* 专业答疑只在真实周一、非调休列显示（调休补课时今天按别的星期上课） */
    var mentor = (pl.kind === 'normal' && todayIdx === 0) ? mentoringFor(week) : null;

    if (pl.kind === 'off') {
      card.appendChild(C('div', { class: 'card-title' },
        C('span', { text: '今日课程 · ' + DAY_CN[todayIdx] + ' ' + U.fmtDate(now) + '（' + (pl.badge || '放假') + '）' }),
        C('span', { class: 'sub' })));
      var tb = pl.block;
      if (tb) {
        /* 有活动块（如观赛）：不画"没有课"空态，直接给带状态的条 */
        var tp = String(tb.time || '').split('-');
        var bNow = nowMinutes();
        var tFrom = minutesOf(tp[0]), tTo = minutesOf(tp[1] || tp[0]);
        var tStatus = bNow >= tTo ? '已结束' : bNow >= tFrom ? '进行中' : countdownText(tFrom - bNow);
        var tCls = bNow >= tFrom && bNow < tTo ? 'live' : bNow >= tTo ? 'done' : 'soon';
        card.appendChild(C('div', { class: 'today-item today-mentor', onclick: function () { showOffBlock(U.today(now), tb); } },
          C('i', { class: 'today-bar', style: { background: 'linear-gradient(180deg,#F97316,#FBBF24)' } }),
          C('div', { class: 'today-main' },
            C('div', { class: 'today-name', text: tb.name || '集体活动' }),
            C('div', { class: 'today-sub', text: blockText(tb) + (pl.note && pl.note !== blockText(tb) ? ' · ' + pl.note : '') })),
          C('span', { class: 'today-status ' + tCls, text: tStatus })));
      } else {
        card.appendChild(Panel.ui.empty('check', '今天' + (pl.badge || '放假'), pl.note || '调休放假，没有课'));
      }
      return card;
    }

    var dayNum = todayIdx + 1;
    var title = '今日课程 · ' + DAY_CN[todayIdx] + ' ' + U.fmtDate(now) + '（第' + week + '周）';
    if (pl.kind === 'map') {
      dayNum = pl.srcDay;
      week = pl.week;
      title = '今日课程 · ' + DAY_CN[todayIdx] + ' ' + U.fmtDate(now) +
        '（调休补课 · 按' + fmtMD(pl.from) + DAY_CN[dayNum - 1] + '）';
    }

    var list = doc.courses
      .filter(function (c) {
        if (personalHidden(c) || c.day !== dayNum) return false;
        return !Array.isArray(c.weeks) || c.weeks.indexOf(week) !== -1;
      })
      .sort(function (a, b) { return a.start - b.start; });

    var nowMin = nowMinutes();
    var dutyCfg = labDutyCfg();
    var myDuty = BOOT.readOnly ? null : myLabDuty();
    var dutyToday = !!(dutyCfg && myDuty && Number(myDuty.duty.week) === Number(week) &&
      (Number(dutyCfg.weekday) || 3) === todayIdx + 1);
    var todayExams = sortedExams(visibleExams().filter(function (e) { return e.date === U.today(now); }));

    var head = C('div', { class: 'card-title' },
      C('span', { text: title }),
      C('span', {
        class: 'sub',
        text: list.length ? list.length + ' 节' : ((todayExams.length || dutyToday) ? '今日其他安排' : '')
      }));
    card.appendChild(head);

    if (!list.length && !mentor && !dutyToday && !todayExams.length) {
      card.appendChild(Panel.ui.empty('check', '今天没有课', '好好安排自己的时间吧'));
      return card;
    }

    var nextInfo = '';
    list.forEach(function (c) {
      var p = ps[c.start - 1] || ps.find(function (x) { return x.n === c.start; }) || { start: '--:--', end: '--:--' };
      /* 连堂课结束时间取最后一小节，而非首节（否则 8:00-10:10 会显示成 8:00-8:40、8:40 就判"已上完"） */
      var pe = ps[c.end - 1] || ps.find(function (x) { return x.n === c.end; }) || p;
      var start = minutesOf(p.start), end = minutesOf(pe.end);
      var status = nowMin >= end ? '已上完' : nowMin >= start ? '进行中' : countdownText(start - nowMin);
      var cls = nowMin >= start && nowMin < end ? 'live' : nowMin >= end ? 'done' : 'soon';
      if (!nextInfo && nowMin < start) {
        var h = Math.floor((start - nowMin) / 60), m = (start - nowMin) % 60;
        nextInfo = '下一节：' + c.name + '（' + (h ? h + ' 小时 ' : '') + m + ' 分钟后）';
      }
      var col = colorOf(c.name);
      var chg = changeFor(U.today(now), c.id);
      var placeText = chg && chg.place ? chg.place + '（改地点）' : (c.place || '待定');
      card.appendChild(C('div', {
        class: 'today-item today-course',
        onclick: function () { showDetail(c, week, pl.kind === 'map' ? pl : null, chg); }
      },
        C('i', { class: 'today-bar', style: { background: 'linear-gradient(180deg,' + col[0] + ',' + col[1] + ')' } }),
        C('div', { class: 'today-main' },
          C('div', { class: 'today-name', text: c.name }),
          C('div', { class: 'today-sub', text: p.start + '-' + pe.end + ' · ' + placeText + (c.teacher ? ' · ' + c.teacher : '') })),
        C('span', { class: 'today-status ' + cls, text: status })));
    });

    if (mentor) {
      var m1 = periodOf(ps, mentor.start), m2 = periodOf(ps, mentor.end);
      var mFrom = minutesOf(m1.start), mTo = minutesOf(m2.end);
      var mStatus = nowMin >= mTo ? '已结束' : nowMin >= mFrom ? '进行中' : countdownText(mFrom - nowMin);
      var mCls = nowMin >= mFrom && nowMin < mTo ? 'live' : nowMin >= mTo ? 'done' : 'soon';
      card.appendChild(C('div', { class: 'today-item today-mentor', onclick: function () { showMentor(mentor); } },
        C('i', { class: 'today-bar', style: { background: 'linear-gradient(180deg,#7C5CFA,#A78BFA)' } }),
        C('div', { class: 'today-main' },
          C('div', { class: 'today-name', text: '专业答疑' }),
          C('div', { class: 'today-sub', text: m1.start + '-' + m2.end + ' · ' + dormText(mentor) + ' · 地图学实验课后' })),
        C('span', { class: 'today-status ' + mCls, text: mStatus })));
    }

    if (dutyToday) {
      var cut = minutesOf(dutyCfg.time || '00:00');
      var left = cut - nowMin;
      card.appendChild(C('div', { class: 'today-item today-duty', onclick: function () { showLabDutyRoster(week); } },
        C('i', { class: 'today-bar', style: { background: 'linear-gradient(180deg,' + LAB_DUTY_COLOR + ',' + LAB_DUTY_DEEP + ')' } }),
        C('div', { class: 'today-main' },
          C('div', { class: 'today-name', text: '实验室值日' }),
          C('div', { class: 'today-sub', text: (dutyCfg.time || '') + ' 前 · ' + (dutyCfg.place || '') + ' · ' + myDuty.room })),
        C('span', { class: 'today-status ' + (left <= 0 ? 'live' : 'soon'), text: left > 0 ? countdownText(left) : '时间到，尽快到实验室' })));
    }

    todayExams.forEach(function (e) {
      var st = examStatus(e, now);
      var col = examColorOf(e.title);
      card.appendChild(C('div', { class: 'today-item today-exam', onclick: function () { showExam(e); } },
        C('i', { class: 'today-bar', style: { background: 'linear-gradient(180deg,' + col[0] + ',' + col[1] + ')' } }),
        C('div', { class: 'today-main' },
          C('div', { class: 'today-name', text: '考试 · ' + (e.title || '') }),
          C('div', {
            class: 'today-sub',
            text: (e.start || '') + '–' + (e.end || '') + ' · ' + (e.place || '考场待定') + (e.note ? ' · ' + e.note : '')
          })),
        C('span', { class: 'today-status ' + (st.live ? 'live' : st.done ? 'done' : 'soon'), text: st.label })));
    });

    if (nextInfo) card.appendChild(C('div', { class: 'today-next' }, Panel.icon('timer'), ' ' + nextInfo));
    return card;
  }

  /* ---- 当前节次高亮 ---- */
  function updateNow() {
    if (!host) return;
    var ps = periods();
    var now = new Date();
    var todayIdx = (now.getDay() + 6) % 7;
    var nowMin = nowMinutes();
    var isCurWeek = viewWeek === 0 || viewWeek === currentWeek();
    var row = -1;
    ps.forEach(function (p, i) {
      if (isCurWeek && nowMin >= minutesOf(p.start) && nowMin < minutesOf(p.end)) row = i;
    });
    var currentGridRow = row >= 0 ? periodGridRow(ps, ps[row].n) : -1;
    host.querySelectorAll('.is-now[data-row]').forEach(function (node) { node.classList.remove('is-now'); });
    var grid = activeGrid();
    if (grid && currentGridRow >= 0) {
      grid.querySelectorAll('[data-row]').forEach(function (node) {
        if (node.dataset.row === String(currentGridRow)) node.classList.add('is-now');
      });
    }
    updateNowLine(ps, nowMin);
    positionBlockCards();
  }

  function updateNowLine(ps, nowMin) {
    host.querySelectorAll('.kb-now-line').forEach(function (l) { l.remove(); });
    var grid = activeGrid();
    var start = minutesOf(ps[0].start);
    var end = minutesOf(ps[ps.length - 1].end);
    var isCurWeek = viewWeek === 0 || viewWeek === currentWeek();
    if (!grid || !isCurWeek || nowMin < start || nowMin > end) return;

    var line = C('div', { class: 'kb-now-line' });
    grid.appendChild(line);

    var gridTop = grid.getBoundingClientRect().top;
    var activeIdx = -1;
    ps.forEach(function (p, i) {
      if (nowMin >= minutesOf(p.start) && nowMin < minutesOf(p.end)) activeIdx = i;
    });

    var top;
    if (activeIdx >= 0) {
      var slot = grid.querySelector('[data-period-index="' + activeIdx + '"]');
      var rect = slot.getBoundingClientRect();
      var active = ps[activeIdx];
      var from = minutesOf(active.start), to = minutesOf(active.end);
      top = rect.top - gridTop + (nowMin - from) / Math.max(1, to - from) * rect.height;
    } else {
      var prevIdx = -1, nextIdx = -1;
      ps.forEach(function (p, i) {
        if (minutesOf(p.end) <= nowMin) prevIdx = i;
        if (nextIdx < 0 && minutesOf(p.start) > nowMin) nextIdx = i;
      });
      if (prevIdx < 0 || nextIdx < 0) { line.remove(); return; }
      var prev = grid.querySelector('[data-period-index="' + prevIdx + '"]').getBoundingClientRect();
      var next = grid.querySelector('[data-period-index="' + nextIdx + '"]').getBoundingClientRect();
      top = (prev.bottom + next.top) / 2 - gridTop;
    }

    line.style.top = top.toFixed(1) + 'px';
  }

  /* ---- 课程详情 ---- */
  function showDetail(c, week, ovr, chg) {
    var col = colorOf(c.name);
    var ps = periods();
    var timeText = ps.filter(function (p) { return p.n >= c.start && p.n <= c.end; })
      .map(function (p) { return p.start + '-' + p.end; }).join(' / ');

    var head = C('div', {
      class: 'kb-detail-head',
      style: { background: 'linear-gradient(135deg,' + col[0] + ',' + col[1] + ')' }
    },
      C('div', { class: 'kb-detail-name', text: c.name }),
      C('div', { class: 'kb-detail-time', text: DAY_CN[c.day - 1] + ' · 第 ' + c.period + ' 节 · ' + timeText }));

    var rows = [
      ['周次', c.weekText || (c.weeks ? c.weeks.join(',') + '周' : '')],
      ['上课地点', (c.campus ? c.campus + ' · ' : '') + ((chg && chg.place) || c.place || '待定')],
      ['教师', c.teacher || '—'],
      ['考核方式', c.exam || '—'],
      ['学分', c.credit || '—'],
      ['总学时', c.hours || '—'],
      ['周学时', c.weekHours || '—'],
      ['学时组成', c.hoursCompose || '—'],
      ['教学班', c.class || '—'],
      ['教学班组成', c.group || '—']
    ];
    if (chg && chg.place) {
      rows.push(['临时调课', '本次改到 ' + chg.place + (c.place ? '（原 ' + c.place + '）' : '') +
        (chg.note ? ' · ' + chg.note : '')]);
    }
    if (ovr && ovr.kind === 'map') rows.push(['调休补课', ovr.note]);
    var dl = C('dl', { class: 'kv' });
    rows.forEach(function (r) {
      if (!r || !r[1]) return;
      dl.appendChild(C('dt', { text: r[0] }));
      dl.appendChild(C('dd', { text: r[1] }));
    });

    var weekBadges = C('div', { class: 'row' },
      (c.weeks || []).map(function (w) {
        return C('span', { class: 'chip' + (w === week ? ' active' : '') }, '第' + w + '周');
      }));

    Panel.ui.drawer({
      title: '课程详情',
      body: [head, dl, (c.weeks && c.weeks.length > 1 ? C('div', { class: 'detail-label', text: '开课周次' }) : null), weekBadges],
      actions: BOOT.readOnly ? null : [
        { label: '打开设置', class: 'btn-primary', onClick: function () { Panel.navigate('settings'); } }
      ]
    });
  }

  /* 视口高度变化（窗口缩放、旋转、移动端地址栏伸缩）→ 重新适配网格高度并重定位绝对定位块 */
  var fitTimer = null;
  function scheduleGridFit() {
    if (!host || !doc) return;
    clearTimeout(fitTimer);
    fitTimer = setTimeout(function () {
      if (!host || !doc) return;
      applyGridFit();
      updateNow();
    }, 60);
  }
  window.addEventListener('resize', scheduleGridFit);
  window.addEventListener('orientationchange', scheduleGridFit);

  /* ---------------- 模块注册 ---------------- */
  Panel.registerModule({
    id: MOD,
    mount: function (el, context) {
      ctx = context;
      host = el;
      el.appendChild(ctx.ui.loading('正在读取课表…'));
      return ctx.api.get(MOD).then(function (data) {
        doc = data || {};
        doc.settings = doc.settings || {};
        doc.courses = Array.isArray(doc.courses) ? doc.courses : [];
        buildColors(doc.courses);
        buildExamColors();
        render();
        if (timer) timer();
        /* 30s 刷新当前节高亮与今日课程倒计时；锁屏/休眠/后台切回前台会立即补跑，避免倒计时不准 */
        timer = U.ticker(function () { updateNow(); refreshToday(); }, 30000);
      }).catch(function (e) {
        el.textContent = '';
        el.appendChild(ctx.ui.empty('warn', '课表加载失败', e.message));
        throw e;
      });
    },
    activate: function () {
      if (!doc) return;
      ctx.api.get(MOD).then(function (data) {
        doc = data || doc;
        buildColors(doc.courses || []);
        buildExamColors();
        render();
      }).catch(function () { render(); });
    },
    unmount: function () {
      if (timer) timer();
      timer = null;
    }
  });
})();
