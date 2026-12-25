const $ = id => document.getElementById(id)
const make = (tag, text, cls) => {
  const el = document.createElement(tag)
  if (text !== undefined && text !== null) el.textContent = text
  if (cls) el.className = cls
  return el
}

let risksMeta = {}
let rosterSummaryMap = {}
let rosterStaffMap = {}
let currentDay = ''
let currentIsDemo = false
let selectedFiles = []
let data = []
let urls = []
let cardRefs = []
let selectedRef = null
let userPinnedSelection = false
let detailBoost = false
let activeFilter = 'all'
let sortMode = 'priority'
let batchBusyIds = new Set()
let currentRosterTotalOnDuty = 0
let stopRequested = false
let abortController = null
let activeBatchPrefix = ''
let activeBatchTotal = 0
let activeBatchFinishedLabel = ''

const DEMO_ROWS = [
  'EMP001,张伟,安全管理,一采区安全组,安全监察部,是',
  'EMP002,王芳,安全管理,二采区安全组,安全监察部,否',
  'EMP003,陈建国,安全管理,综采安全组,安全监察部,是',
  'EMP004,李强,机电维修,综采机电一队,机电运输部,是',
  'EMP005,刘洋,机电维修,综采机电二队,机电运输部,否',
  'EMP006,黄浩,机电维修,皮带运输检修班,机电运输部,是',
  'EMP007,陈杰,支护维护,支架维修一班,生产技术部,是',
  'EMP008,吴军,支护维护,支架维修二班,生产技术部,否',
  'EMP009,杨磊,一线人员,一班班组长,生产部,否',
  'EMP010,周敏,一线人员,二班班组长,生产部,否',
  'EMP011,赵刚,应急值班,全矿区应急组,调度指挥中心,是',
  'EMP012,孙涛,应急值班,矿井救援备勤组,调度指挥中心,是',
]

const DEMO_STAFF = DEMO_ROWS.map(line => {
  const [id, name, job, dept, parent, dutyRaw] = line.split(',')
  return { id, name, job, dept, parent, duty: dutyRaw === '是' }
})

function selected() {
  return Array.from(document.querySelectorAll('#options input:checked'), el => el.value)
}

function sampleCsv(dayOverride) {
  const day = dayOverride || $('day').value || '2026-12-20'
  const header = '\ufeff生效日期,员工编号,姓名,工作职责,所属部门,上级部门,是否今日值班\n'
  return new Blob([header + DEMO_ROWS.map(r => day + ',' + r).join('\n')], { type: 'text/csv;charset=utf-8' })
}

function getCurrentStaffList(day) {
  if (currentIsDemo) return DEMO_STAFF
  const key = day || currentDay || $('day').value
  return rosterStaffMap[key] || []
}

function setConfigCollapsed(collapsed) {
  $('config_panel').classList.toggle('collapsed', collapsed)
  $('config_collapsed_bar').style.display = collapsed ? 'flex' : 'none'
  $('config_body').style.display = collapsed ? 'none' : 'block'
  $('collapse_config').style.display = (!collapsed && data.length > 0) ? 'inline-block' : 'none'
}

function updateConfigSummary(demo, fileCount, day, codeCount) {
  const srcLabel = demo ? '模拟样例' : '在线分析'
  $('config_summary').textContent = `${srcLabel} · 共 ${fileCount} 张监控图 · 值班日期 ${day} · 已选 ${codeCount} 项风险`
}

function renderRosterInfo(day) {
  const el = $('roster_info')
  const s = rosterSummaryMap[day]
  if (!s) {
    el.className = 'field-hint'
    el.textContent = '上传后自动识别日期与缺岗部门'
    return
  }
  let text = `在班 ${s.on_duty} 人 / 共 ${s.total} 人`
  if (s.absent_roles && s.absent_roles.length) {
    text += ` · 缺岗：${s.absent_roles.join('、')}`
    el.className = 'field-hint warn'
  } else {
    el.className = 'field-hint'
  }
  el.textContent = text
}

async function previewRoster(file) {
  rosterSummaryMap = {}
  rosterStaffMap = {}
  $('day_select').style.display = 'none'
  $('day_select').replaceChildren()
  if (!file) {
    renderRosterInfo('')
    return
  }
  const fd = new FormData()
  fd.append('csv', file)
  try {
    const res = await fetch('/roster/preview', { method: 'POST', headers: { 'X-Mine': '1' }, body: fd })
    if (!res.ok) {
      $('roster_info').className = 'field-hint err'
      $('roster_info').textContent = '值班表格式错误：' + await res.text()
      return
    }
    const info = await res.json()
    rosterSummaryMap = info.summary || {}
    rosterStaffMap = info.staff || {}
    const dates = info.dates || []
    if (dates.length > 1) {
      for (const d of dates) {
        $('day_select').append(Object.assign(make('option', d), { value: d }))
      }
      $('day_select').value = info.default_day
      $('day_select').style.display = 'block'
    }
    if (info.default_day) $('day').value = info.default_day
    renderRosterInfo($('day').value)
  } catch (e) {
    $('roster_info').className = 'field-hint err'
    $('roster_info').textContent = '读取失败：' + String(e)
  }
}

function updateRiskTitle() {
  const total = Object.keys(risksMeta).length
  $('risk_title').textContent = `监控风险项（已选 ${selected().length} / ${total}）`
}

async function init() {
  const c = await (await fetch('/config')).json()
  risksMeta = c.risks || {}

  const st = $('state_text')
  st.replaceChildren()
  st.append(make('span', '', `dot ${c.ready ? 'ok' : 'warn'}`))
  st.append(document.createTextNode(c.ready ? '在线分析就绪' : '离线模拟模式（未配置 API 密钥）'))

  $('day').value = c.day
  const refreshTemplate = () => { $('sample').href = URL.createObjectURL(sampleCsv()) }
  $('day').onchange = () => {
    refreshTemplate()
    renderRosterInfo($('day').value)
  }
  $('day_select').onchange = () => {
    $('day').value = $('day_select').value
    refreshTemplate()
    renderRosterInfo($('day').value)
  }
  refreshTemplate()

  $('sheet').onchange = () => previewRoster($('sheet').files[0])

  const handleImagePick = (fileList, isFolder) => {
    const allFiles = Array.from(fileList || [])
    const imgRe = /\.(jpe?g|png|webp|bmp)$/i
    const imgs = allFiles.filter(f => imgRe.test(f.name))
    const nonImgs = allFiles.filter(f => !imgRe.test(f.name))
    selectedFiles = imgs

    $('pick_files').classList.toggle('active', !isFolder && allFiles.length > 0)
    $('pick_folder').classList.toggle('active', isFolder && allFiles.length > 0)

    const infoEl = $('folder_info')
    if (!allFiles.length) {
      infoEl.className = 'field-hint'
      infoEl.textContent = '支持单选、多选图片或批量选目录'
      $('pick_files').classList.remove('active')
      $('pick_folder').classList.remove('active')
      return
    }

    const exts = Array.from(new Set(nonImgs.map(f => {
      const m = f.name.match(/\.[^.]+$/)
      return m ? m[0].toLowerCase() : '无后缀'
    }))).slice(0, 3)
    const extNote = exts.length ? `（如 ${exts.join('、')}）` : ''

    if (!imgs.length && nonImgs.length) {
      infoEl.className = 'field-hint err'
      infoEl.textContent = `所选内容共 ${nonImgs.length} 个文件，均非支持的图片格式（jpg/png/webp/bmp），请重新选择`
    } else if (imgs.length && nonImgs.length) {
      infoEl.className = 'field-hint warn'
      infoEl.textContent = `已选 ${imgs.length} 张图片；已自动忽略 ${nonImgs.length} 个非图片文件${extNote}，将正常扫描全部图片`
    } else if (imgs.length === 1) {
      infoEl.className = 'field-hint'
      infoEl.textContent = `已选 1 张图片：${imgs[0].name}`
    } else {
      infoEl.className = 'field-hint'
      infoEl.textContent = `已选 ${imgs.length} 张图片（${isFolder ? '文件夹模式' : '多文件模式'}）`
    }
  }
  $('pick_files').onclick = () => $('files_input').click()
  $('pick_folder').onclick = () => $('folder').click()
  $('files_input').onchange = () => {
    $('folder').value = ''
    handleImagePick($('files_input').files, false)
  }
  $('folder').onchange = () => {
    $('files_input').value = ''
    handleImagePick($('folder').files, true)
  }

  for (const [code, info] of Object.entries(risksMeta)) {
    const name = info.name || info[0]
    const level = info.level || info[1]
    const isHigh = String(level).includes('高')
    const item = make('label', '', 'risk-item')
    item.append(
      Object.assign(make('input', ''), { type: 'checkbox', checked: true, value: code }),
      make('span', code, 'risk-code'),
      make('span', name, 'risk-name'),
      make('span', isHigh ? '高风险' : '中风险', `level-tag ${isHigh ? 'high' : 'mid'}`),
    )
    $('options').append(item)
  }
  $('options').onchange = updateRiskTitle
  updateRiskTitle()

  document.querySelectorAll('.preset-group button').forEach(btn => {
    btn.onclick = () => {
      const preset = btn.dataset.preset
      document.querySelectorAll('#options input[type="checkbox"]').forEach(cb => {
        const cat = (risksMeta[cb.value] && risksMeta[cb.value].category) || ''
        if (preset === 'all') cb.checked = true
        else if (preset === 'none') cb.checked = false
        else cb.checked = (cat === preset)
      })
      updateRiskTitle()
    }
  })

  document.querySelectorAll('#filter_tabs .filter-btn').forEach(btn => {
    btn.onclick = () => {
      activeFilter = btn.dataset.filter
      document.querySelectorAll('#filter_tabs .filter-btn').forEach(b => b.classList.toggle('active', b === btn))
      applyFiltersAndSort()
      const vis = getOrderedRefs(true)
      if (vis.length && (!selectedRef || selectedRef.el.classList.contains('hidden'))) {
        selectRef(vis[0], true)
      } else {
        renderDetailPane()
      }
    }
  })

  $('sort_mode').onchange = () => {
    sortMode = $('sort_mode').value
    applyFiltersAndSort()
    renderDetailPane()
  }

  const triggerStop = () => {
    stopRequested = true
    if (abortController) abortController.abort()
    $('stop').disabled = true
    $('stop_collapsed').disabled = true
  }

  $('run').onclick = () => start(false)
  $('demo').onclick = () => start(true)
  $('stop').onclick = triggerStop
  $('stop_collapsed').onclick = triggerStop
  $('expand_config').onclick = () => setConfigCollapsed(false)
  $('collapse_config').onclick = () => setConfigCollapsed(true)

  $('close_zoom').onclick = closeZoomModal
  $('zoom_modal').onclick = e => { if (e.target === $('zoom_modal')) closeZoomModal() }
  $('zoom_boost').onclick = toggleBoost

  document.addEventListener('keydown', e => {
    if (e.key === 'Escape') {
      if ($('zoom_modal').classList.contains('open')) closeZoomModal()
      else if ($('history_modal').classList.contains('open')) $('history_modal').classList.remove('open')
      return
    }
    if (!data.length || $('workspace').style.display === 'none') return
    if ($('history_modal').classList.contains('open')) return
    const tag = (document.activeElement && document.activeElement.tagName) || ''
    if (tag === 'INPUT' || tag === 'SELECT' || tag === 'TEXTAREA') return
    if (e.key === 'ArrowUp' || e.key === 'ArrowLeft') {
      e.preventDefault()
      navigateSelection(-1)
    } else if (e.key === 'ArrowDown' || e.key === 'ArrowRight') {
      e.preventDefault()
      navigateSelection(1)
    }
  })

  $('open_history').onclick = openHistory
  $('close_history').onclick = () => $('history_modal').classList.remove('open')
  $('history_modal').onclick = e => { if (e.target === $('history_modal')) $('history_modal').classList.remove('open') }
}

function toggleBoost() {
  detailBoost = !detailBoost
  document.querySelectorAll('.compare-canvas, .compare-img').forEach(el => {
    el.classList.toggle('boost', detailBoost)
  })
  const dBtn = $('detail_boost_btn')
  if (dBtn) dBtn.classList.toggle('btn-active', detailBoost)
  $('zoom_boost').classList.toggle('btn-active', detailBoost)
}

function recomputeBusyIds(excludeIndex = -1) {
  const next = new Set()
  for (let i = 0; i < data.length; i++) {
    if (i === excludeIndex) continue
    const r = data[i]
    const arb = r.human_arbitration
    if (arb && (arb.action === 'reject' || (arb.action === 'override' && !arb.risk))) {
      continue
    }
    for (const a of (r.agent2 || [])) {
      if (a.person && a.person.id) next.add(a.person.id)
    }
  }
  return next
}

function classifyRecord(r) {
  const orders = r.agent2 || []
  const arb = r.human_arbitration || null
  const isRejected = arb && (arb.action === 'reject' || (arb.action === 'override' && !arb.risk))

  let isHit = orders.length > 0
  let isAllBusy = orders.some(a => a.all_staff_busy || (!a.person && a.risk))
  let isHigh = orders.some(a => a.risk && String(a.risk.level).includes('高'))
  let isFallback = orders.some(a => a.all_staff_busy || a.is_emergency_fallback || (a.notify_departments && a.notify_departments.length))
  const hasLowConf = !!(r.agent1 && Array.isArray(r.agent1.risks) && r.agent1.risks.some(x => x && x.confidence === 'low'))
  const isUncertainOrigin = !!(r.error || !r.agent1 || (r.agent1 && r.agent1.uncertain) || hasLowConf)
  const needsArb = isUncertainOrigin
  const isPendingArb = !arb && needsArb
  const canArbitrate = needsArb || !!arb
  let isUncertain = !(arb && arb.action === 'override') && isUncertainOrigin
  let isClean = !isUncertain && !isHit

  if (isRejected) {
    isHit = false
    isAllBusy = false
    isHigh = false
    isFallback = false
    isUncertain = false
    isClean = true
  }

  let priority = 0
  if (isRejected) priority = 0
  else if (isAllBusy) priority = 600
  else if (isHigh && orders.some(a => a.is_emergency_fallback)) priority = 500
  else if (isHigh) priority = 400
  else if (isPendingArb) priority = 350
  else if (isFallback && orders.some(a => a.is_emergency_fallback)) priority = 300
  else if (isHit) priority = 200
  else if (isUncertain) priority = 100
  else priority = 0

  return { isHit, isAllBusy, isHigh, isFallback, isClean, isPendingArb, canArbitrate, isRejected, priority }
}

function getOrderedRefs(visibleOnly = true) {
  const ordered = [...cardRefs]
  if (sortMode === 'priority') {
    ordered.sort((a, b) => (b.flags.priority - a.flags.priority) || (a.index - b.index))
  } else {
    ordered.sort((a, b) => a.index - b.index)
  }
  return visibleOnly ? ordered.filter(ref => !ref.el.classList.contains('hidden')) : ordered
}

function applyFiltersAndSort() {
  const counts = { all: 0, pending_arb: 0, hit: 0, fallback: 0, clean: 0 }
  const ordered = getOrderedRefs(false)
  const container = $('results')
  const emptyOld = container.querySelector('.queue-empty')
  if (emptyOld) emptyOld.remove()

  let visibleCount = 0
  for (const ref of ordered) {
    const f = ref.flags
    counts.all++
    if (f.isPendingArb) counts.pending_arb++
    if (f.isHit) counts.hit++
    if (f.isFallback) counts.fallback++
    if (f.isClean) counts.clean++

    const visible =
      activeFilter === 'all' ||
      (activeFilter === 'pending_arb' && f.isPendingArb) ||
      (activeFilter === 'hit' && f.isHit) ||
      (activeFilter === 'fallback' && f.isFallback) ||
      (activeFilter === 'clean' && f.isClean)
    ref.el.classList.toggle('hidden', !visible)
    if (visible) visibleCount++
    container.append(ref.el)
  }

  if (counts.all > 0 && visibleCount === 0) {
    container.append(make('div', '当前筛选条件下没有记录', 'queue-empty'))
  }

  $('queue_title').textContent = `事件清单（${visibleCount} / ${counts.all} 张）`

  const labels = {
    all: '全部',
    pending_arb: '存疑待仲裁',
    hit: '仅看有隐患',
    fallback: '应急与满载告警',
    clean: '正常无隐患',
  }
  document.querySelectorAll('#filter_tabs .filter-btn').forEach(btn => {
    const k = btn.dataset.filter
    btn.textContent = `${labels[k]}（${counts[k]}）`
  })
}

function updateStatusSummary(prefix, total, finishedLabel) {
  const orders = data.flatMap(r => {
    const arb = r.human_arbitration
    if (arb && (arb.action === 'reject' || (arb.action === 'override' && !arb.risk))) return []
    return r.agent2 || []
  })
  const fbCount = orders.filter(a => a.is_emergency_fallback && !a.all_staff_busy).length
  const busyAlertCount = orders.filter(a => a.all_staff_busy).length
  const pendingArbCount = cardRefs.filter(ref => ref.flags.isPendingArb).length
  const arbitratedCount = data.filter(r => !!r.human_arbitration).length
  const notifySet = new Set(orders.flatMap(a => a.notify_departments || []))
  const notifyPart = notifySet.size ? ` · 通知上级：${Array.from(notifySet).join('、')}` : ''
  const busyStaffPart = currentRosterTotalOnDuty > 0
    ? ` · 在班已派出 ${batchBusyIds.size} / ${currentRosterTotalOnDuty} 人`
    : ''
  const alertPart = busyAlertCount > 0 ? ` · 全员满载告警 ${busyAlertCount} 单` : ''
  const arbPart = (pendingArbCount > 0 || arbitratedCount > 0)
    ? ` · 存疑待仲裁 ${pendingArbCount} / 已仲裁 ${arbitratedCount}`
    : ''

  let validCalls = 0, totalCalls = 0
  for (const r of data) {
    if (r.demo || r.vision_skipped || r.error) continue
    if (!r.cache_hit) {
      const st = r.agent1_stats
      if (st && st.total_calls > 0) {
        validCalls += st.valid_calls
        totalCalls += st.total_calls
      } else {
        totalCalls += (r.attempts && r.attempts.length) || 0
        if (r.agent1) validCalls += 1
      }
    }
    for (const a of r.agent2 || []) {
      totalCalls += (a.attempts && a.attempts.length) || 0
      if (a.model) validCalls += 1
    }
  }
  const jsonPart = totalCalls > 0 ? ` · JSON 解析率 ${((validCalls / totalCalls) * 100).toFixed(1)}%` : ''

  $('status_text').textContent =
    `${prefix}${finishedLabel}：已处理 ${data.length} / ${total} 张 · 有效工单 ${orders.length} 单 · 应急兜底 ${fbCount} 单${alertPart}${busyStaffPart}${notifyPart}${arbPart}${jsonPart}`
}

function getQueueBadgeAndSummary(r, flags) {
  const arb = r.human_arbitration || null
  const primary = (r.agent2 && r.agent2[0]) || null
  const tentative = (r.agent1 && Array.isArray(r.agent1.risks) && r.agent1.risks[0]) || null
  const displayRisk = (primary && primary.risk) || tentative
  const shortRiskName = displayRisk
    ? String(displayRisk.name || (risksMeta[displayRisk.code] && risksMeta[displayRisk.code].name) || '').replace(/（.*?）|\(.*?\)/g, '').trim()
    : ''

  if (flags.isRejected) {
    return { tagText: '无隐患', tagCls: 'ok', title: '正常无隐患', meta: '人工判定没问题' }
  }
  if (flags.isAllBusy) {
    return {
      tagText: '全员满载',
      tagCls: 'high',
      title: `${primary.risk.code} ${shortRiskName}`,
      meta: '升级调度 · 建议召回休班',
    }
  }
  if (flags.isPendingArb) {
    return {
      tagText: '存疑',
      tagCls: 'mid',
      title: displayRisk ? `疑似 ${displayRisk.code} ${shortRiskName}` : (r.error ? '分析失败' : '需人工判定'),
      meta: '待人工判定（有问题 / 没问题）',
    }
  }
  if (arb && arb.action === 'override' && primary) {
    return {
      tagText: '已派单',
      tagCls: 'info',
      title: `${primary.risk.code} ${shortRiskName}`,
      meta: primary.person ? `Agent 2 → ${primary.person.name}` : '升级调度',
    }
  }
  if (flags.isHigh && primary) {
    return {
      tagText: '高风险',
      tagCls: 'high',
      title: `${primary.risk.code} ${shortRiskName}`,
      meta: primary.person ? `${primary.is_emergency_fallback ? '应急 ' : '派单 '}${primary.person.name}` : '转人工处理',
    }
  }
  if (flags.isHit && primary) {
    return {
      tagText: primary.is_emergency_fallback ? '应急兜底' : '中风险',
      tagCls: 'mid',
      title: `${primary.risk.code} ${shortRiskName}`,
      meta: primary.person ? `${primary.is_emergency_fallback ? '应急 ' : '派单 '}${primary.person.name}` : '转人工处理',
    }
  }
  if (r.error || !r.agent1) {
    return { tagText: '失败', tagCls: 'high', title: '分析失败', meta: '需人工处理' }
  }
  return { tagText: '正常', tagCls: 'ok', title: '未检出隐患', meta: '无需派单' }
}

function updateQueueItem(ref) {
  const r = ref.record
  const flags = ref.flags
  const el = ref.el
  el.classList.remove('is-busy-alert', 'is-high', 'is-pending-arb', 'is-emergency')
  if (flags.isAllBusy) el.classList.add('is-busy-alert')
  else if (flags.isHigh) el.classList.add('is-high')
  else if (flags.isPendingArb) el.classList.add('is-pending-arb')
  else if (flags.isFallback) el.classList.add('is-emergency')
  el.classList.toggle('active', ref === selectedRef)

  const info = getQueueBadgeAndSummary(r, flags)
  const top = make('div', '', 'queue-top')
  top.append(make('span', info.tagText, `level-tag ${info.tagCls}`), make('span', info.title, 'queue-title'))
  const meta = make('div', `${info.meta} · ${r.file}`, 'queue-meta mono')

  ref.infoEl.replaceChildren(top, meta)
}

function renderQueueItem(r, file, scanIndex) {
  const url = URL.createObjectURL(file)
  urls.push(url)

  const item = make('div', '', 'queue-item')
  item.setAttribute('role', 'button')
  item.tabIndex = 0
  const thumb = Object.assign(make('img', '', 'queue-thumb'), { src: url, alt: r.file })
  const infoEl = make('div', '', 'queue-info')
  item.append(thumb, infoEl)

  const ref = { el: item, infoEl, record: r, flags: classifyRecord(r), index: scanIndex, thumbUrl: url }
  item.onclick = () => {
    userPinnedSelection = true
    selectRef(ref, false)
  }
  item.onkeydown = e => {
    if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault()
      userPinnedSelection = true
      selectRef(ref, false)
    }
  }
  updateQueueItem(ref)
  $('results').append(item)
  cardRefs.push(ref)
  return ref
}

function getSelectionNavState() {
  if (!selectedRef) return { prevRef: null, nextRef: null, posText: '', removedFromFilter: false }
  const visibleList = getOrderedRefs(true)
  const idx = visibleList.indexOf(selectedRef)
  if (idx !== -1) {
    return {
      prevRef: visibleList[idx - 1] || null,
      nextRef: visibleList[idx + 1] || null,
      posText: `第 ${idx + 1} / ${visibleList.length} 张`,
      removedFromFilter: false,
    }
  }
  return {
    prevRef: null,
    nextRef: visibleList[0] || null,
    posText: `已移出当前筛选（剩余 ${visibleList.length} 张）`,
    removedFromFilter: true,
  }
}

function selectRef(ref, scrollList = false) {
  selectedRef = ref
  for (const other of cardRefs) {
    other.el.classList.toggle('active', other === selectedRef)
  }
  if (scrollList && ref && !ref.el.classList.contains('hidden')) {
    ref.el.scrollIntoView({ block: 'nearest' })
  }
  renderDetailPane()
}

function navigateSelection(delta) {
  const visibleList = getOrderedRefs(true)
  if (!visibleList.length) return
  if (!selectedRef) {
    userPinnedSelection = true
    selectRef(visibleList[0], true)
    return
  }
  const nav = getSelectionNavState()
  const target = delta < 0 ? nav.prevRef : nav.nextRef
  if (!target) return
  userPinnedSelection = true
  selectRef(target, true)
}

function findNextPendingArb(excludeRef) {
  const ordered = getOrderedRefs(false)
  return ordered.find(ref => ref !== excludeRef && ref.flags.isPendingArb) || null
}

function renderRiskSpecBox(boxEl, code) {
  boxEl.replaceChildren()
  if (!code) {
    boxEl.append(make('div', '判定为正常无隐患或误报：提交后将释放已占用的在班人员，不生成派单工单。'))
    return
  }
  const info = risksMeta[code]
  if (!info) {
    boxEl.append(make('div', '未找到对应风险项说明。'))
    return
  }
  const addRow = (k, v) => {
    if (!v) return
    const row = make('div', '', 'risk-spec-row')
    row.append(make('span', k, 'risk-spec-key'), document.createTextNode(v))
    boxEl.append(row)
  }
  addRow('正例特征：', info.positive || '')
  addRow('排除情况：', info.exclude || '')
  if (info.roles && info.roles.length) {
    addRow('派单职责：', info.roles.join(' / '))
  }
}

function buildArbSummaryText(arb) {
  const parts = [arb.status_label]
  if (arb.action === 'reject') {
    parts.push('已释放关联在班人员，工单标记为误报')
  } else if (arb.action === 'override' && !arb.risk) {
    parts.push('无需派单')
  } else if (arb.action === 'override' && arb.risk) {
    parts.push(`判定风险：${arb.risk.code} ${arb.risk.name}`)
    const ord = arb.dispatch_order
    if (ord) {
      if (ord.all_staff_busy) {
        parts.push(`Agent 2 结果：${ord.dispatch_type || '全员已派出·升级调度'}`)
      } else if (ord.person) {
        parts.push(`Agent 2 结果：${ord.dispatch_type || '已派单'}（${ord.person.name} ${ord.person.id}）`)
      } else {
        parts.push(`Agent 2 结果：${ord.dispatch_type || '转人工处理'}`)
      }
      if (ord.notify_departments && ord.notify_departments.length) {
        parts.push(`通知上级：${ord.notify_departments.join('、')}`)
      }
    }
  } else {
    parts.push('人工复核通过，维持原识别与派单结果')
  }
  if (arb.note) parts.push(`说明：${arb.note}`)
  return parts.join(' · ')
}

function buildOutcomeNodes(r, container) {
  const arb = r.human_arbitration || null
  const isOverridden = !!(arb && arb.action === 'override')
  const isClearedByArb = !!(arb && (arb.action === 'reject' || (arb.action === 'override' && !arb.risk)))

  if (isOverridden && r.agent2 && r.agent2.length) {
    for (const a of r.agent2) {
      const t = a.risk || {}
      const person = a.person
      const isHigh = String(t.level || '').includes('高')
      const box = make('div', '', 'order-item')

      const title = make('div', '', 'order-title')
      title.append(
        make('span', isHigh ? '高风险' : '中风险', `level-tag ${isHigh ? 'high' : 'mid'}`),
        make('span', `${t.code || ''} ${t.name || ''}`),
      )
      if (a.all_staff_busy) title.append(make('span', '全员已派出·升级调度', 'level-tag high'))
      else if (a.is_emergency_fallback) title.append(make('span', a.dispatch_type || '应急兜底派单', 'level-tag mid'))
      else if (a.dispatch_type) title.append(make('span', a.dispatch_type, 'level-tag ok'))
      box.append(title)

      if (a.all_staff_busy) {
        box.append(make('div', a.reason || '当前相关在班及应急人员均已派出，请立即升级调度', 'alert-line'))
        if (a.standby_recall && a.standby_recall.length) {
          const listText = a.standby_recall.map(p => `${p.name}（${p.id} · ${p.job}）`).join('、')
          box.append(make('div', `建议召回休班备勤人员：${listText}`, 'recall-line'))
        }
      } else {
        const dispatch = make('div', '', 'order-dispatch')
        if (person) {
          dispatch.append(
            make('span', `派遣人员：${person.name}（${person.id}）`),
            make('span', a.duty_status ? '今日值班：是' : '今日值班：否', `level-tag ${a.duty_status ? 'ok' : 'high'}`),
            make('span', `工单号 ${a.ticket}`, 'mono'),
          )
        } else {
          dispatch.append(make('span', '无可用值班人员，请人工处理', 'level-tag high'))
        }
        box.append(dispatch)
      }

      if (a.notify_departments && a.notify_departments.length) {
        box.append(make('div', `需通知上级部门：${a.notify_departments.join('、')}`, 'notify-line'))
      }
      if (t.evidence) box.append(make('p', `依据：${t.evidence}`, 'order-ev'))
      container.append(box)
    }
  } else if (isOverridden && (!r.agent2 || !r.agent2.length)) {
    const head = make('div', '', 'res-head')
    head.append(make('span', '正常无隐患', 'level-tag ok'))
    container.append(head, make('div', '人工判定没问题（无隐患），无需派单。', 'plain-msg'))
  } else if (r.error || !r.agent1) {
    const head = make('div', '', 'res-head')
    head.append(make('span', '分析失败', 'level-tag high'))
    container.append(head, make('div', r.error || '模型调用或格式解析失败，请人工复核', 'err-msg'))
  } else if (r.agent1.uncertain && !isOverridden) {
    const head = make('div', '', 'res-head')
    head.append(make('span', '存疑 · 待人工判定', 'level-tag mid'))
    container.append(head, make('div', r.agent1.summary || '画面光线或遮挡严重，AI 无法确定，请对照上方双图判定有问题还是没问题。', 'plain-msg'))
    if (Array.isArray(r.agent1.risks) && r.agent1.risks.length) {
      for (const item of r.agent1.risks) {
        const meta = risksMeta[item.code] || {}
        const rName = item.name || meta.name || ''
        const clue = make('div', `AI 疑似：${item.code} ${rName}${item.evidence ? ' — ' + item.evidence : ''}（暂未派单，请对照上方双图判定）`, 'notify-line')
        container.append(clue)
      }
    }
  } else if (!r.agent2 || !r.agent2.length) {
    const head = make('div', '', 'res-head')
    head.append(make('span', '正常无隐患', 'level-tag ok'))
    container.append(head, make('div', '未检出已勾选的风险项，无需派单。', 'plain-msg'))
  } else {
    for (const a of r.agent2) {
      const t = a.risk || {}
      const person = a.person
      const isHigh = String(t.level || '').includes('高')
      const box = make('div', '', 'order-item')

      const title = make('div', '', 'order-title')
      title.append(
        make('span', isHigh ? '高风险' : '中风险', `level-tag ${isHigh ? 'high' : 'mid'}`),
        make('span', `${t.code || ''} ${t.name || ''}`),
      )
      if (isClearedByArb) title.append(make('span', '已驳回误报', 'level-tag muted'))
      else if (a.all_staff_busy) title.append(make('span', '全员已派出·升级调度', 'level-tag high'))
      else if (a.is_emergency_fallback) title.append(make('span', a.dispatch_type || '应急兜底派单', 'level-tag mid'))
      else if (a.dispatch_type) title.append(make('span', a.dispatch_type, 'level-tag ok'))
      box.append(title)

      if (a.all_staff_busy && !isClearedByArb) {
        box.append(make('div', a.reason || '当前相关在班及应急人员均已派出，请立即升级调度', 'alert-line'))
        if (a.standby_recall && a.standby_recall.length) {
          const listText = a.standby_recall.map(p => `${p.name}（${p.id} · ${p.job}）`).join('、')
          box.append(make('div', `建议召回休班备勤人员：${listText}`, 'recall-line'))
        }
      } else if (!isClearedByArb) {
        const dispatch = make('div', '', 'order-dispatch')
        if (person) {
          dispatch.append(
            make('span', `派遣人员：${person.name}（${person.id}）`),
            make('span', a.duty_status ? '今日值班：是' : '今日值班：否', `level-tag ${a.duty_status ? 'ok' : 'high'}`),
            make('span', `工单号 ${a.ticket}`, 'mono'),
          )
        } else {
          dispatch.append(make('span', '无可用值班人员，请人工处理', 'level-tag high'))
        }
        box.append(dispatch)
      }

      if (a.notify_departments && a.notify_departments.length && !isClearedByArb) {
        box.append(make('div', `需通知上级部门：${a.notify_departments.join('、')}`, 'notify-line'))
      }
      if (t.evidence) box.append(make('p', `证据：${t.evidence}`, 'order-ev'))
      container.append(box)
    }
  }
}

function collectAiBoxes(r) {
  const entries = []
  const rawRisks = (r.agent1 && Array.isArray(r.agent1.risks) && r.agent1.risks.length)
    ? r.agent1.risks
    : (r.original_agent2 || r.agent2 || []).map(a => a && a.risk).filter(Boolean)

  for (const item of rawRisks) {
    if (!item || !item.code) continue
    const meta = risksMeta[item.code] || {}
    const name = item.name || meta.name || ''
    const level = item.level || meta.level || ''
    const boxes = Array.isArray(item.bboxes) ? item.bboxes : []
    for (const box of boxes) {
      if (Array.isArray(box) && box.length === 4 && box.every(v => typeof v === 'number' && !Number.isNaN(v))) {
        entries.push({ code: item.code, name, level, box })
      }
    }
  }
  return entries
}

function drawAnnotatedCanvas(canvas, imgUrl, boxEntries, emptyLabel = '') {
  const renderToken = String(Date.now()) + ':' + Math.random()
  canvas.dataset.renderToken = renderToken
  const img = new Image()
  img.onload = () => {
    if (canvas.dataset.renderToken !== renderToken) return
    const nw = img.naturalWidth || 856
    const nh = img.naturalHeight || 480
    const scale = nw > 1400 ? 1400 / nw : 1
    const cw = Math.round(nw * scale)
    const ch = Math.round(nh * scale)
    canvas.width = cw
    canvas.height = ch
    const ctx = canvas.getContext('2d')
    ctx.drawImage(img, 0, 0, cw, ch)

    const strokeW = Math.max(2.5, Math.round(cw / 260))
    const fontSize = Math.max(13, Math.round(cw / 42))
    ctx.font = `600 ${fontSize}px "PingFang SC", "Microsoft YaHei UI", "Segoe UI", sans-serif`
    ctx.textBaseline = 'top'

    if (boxEntries.length) {
      for (const entry of boxEntries) {
        const [bx1, by1, bx2, by2] = entry.box
        const x = Math.round((bx1 / 1000) * cw)
        const y = Math.round((by1 / 1000) * ch)
        const w = Math.max(4, Math.round(((bx2 - bx1) / 1000) * cw))
        const h = Math.max(4, Math.round(((by2 - by1) / 1000) * ch))
        const isHigh = String(entry.level || '').includes('高')
        const strokeColor = isHigh ? '#ef4444' : '#f59e0b'
        const fillColor = isHigh ? 'rgba(239, 68, 68, 0.14)' : 'rgba(245, 158, 11, 0.14)'

        ctx.fillStyle = fillColor
        ctx.fillRect(x, y, w, h)
        ctx.strokeStyle = strokeColor
        ctx.lineWidth = strokeW
        ctx.strokeRect(x, y, w, h)

        const shortName = String(entry.name || '').replace(/（.*?）|\(.*?\)/g, '').trim()
        const label = shortName ? `${entry.code} ${shortName}` : entry.code
        const padX = Math.max(6, Math.round(fontSize * 0.45))
        const padY = Math.max(3, Math.round(fontSize * 0.22))
        const tw = ctx.measureText(label).width
        const lh = fontSize + padY * 2
        const lw = tw + padX * 2
        const lx = Math.max(2, Math.min(x, cw - lw - 2))
        const ly = (y - lh - 2 >= 0) ? (y - lh - 2) : Math.min(y + 2, ch - lh - 2)

        ctx.fillStyle = strokeColor
        ctx.fillRect(lx, ly, lw, lh)
        ctx.fillStyle = '#ffffff'
        ctx.fillText(label, lx + padX, ly + padY)
      }
    } else if (emptyLabel) {
      const msgSize = Math.max(13, Math.round(cw / 44))
      ctx.font = `500 ${msgSize}px "PingFang SC", "Microsoft YaHei UI", "Segoe UI", sans-serif`
      const padX = 10
      const padY = 6
      const tw = ctx.measureText(emptyLabel).width
      ctx.fillStyle = 'rgba(24, 24, 27, 0.78)'
      ctx.fillRect(12, 12, tw + padX * 2, msgSize + padY * 2)
      ctx.fillStyle = '#f4f4f5'
      ctx.fillText(emptyLabel, 12 + padX, 12 + padY)
    }
  }
  img.src = imgUrl
}

async function submitArbitrationForRef(ref, action, extra = {}) {
  const r = ref.record
  const primaryOrder = (r.agent2 && r.agent2[0]) || null
  const origTicket = (r.original_agent2 && r.original_agent2[0] && r.original_agent2[0].ticket)
    || (primaryOrder && primaryOrder.ticket)
    || ''
  const payload = {
    file: r.file,
    day: r.day || currentDay,
    demo: !!r.demo,
    action,
    ticket: origTicket,
    risk_code: extra.risk_code !== undefined ? extra.risk_code : ((primaryOrder && primaryOrder.risk && primaryOrder.risk.code) || ''),
    note: extra.note || '',
  }
  if (action === 'override') {
    payload.busy_ids = Array.from(recomputeBusyIds(ref.index))
    payload.staff = getCurrentStaffList(r.day || currentDay)
  }
  const res = await fetch('/arbitrate', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Mine': '1' },
    body: JSON.stringify(payload),
  })
  if (!res.ok) {
    throw new Error(await res.text())
  }
  const rec = await res.json()
  r.human_arbitration = rec
  if (action === 'override') {
    if (r.original_agent2 === undefined) r.original_agent2 = r.agent2 || []
    r.agent2 = rec.dispatch_order ? [rec.dispatch_order] : []
  }
  batchBusyIds = recomputeBusyIds()
  for (const otherRef of cardRefs) {
    otherRef.flags = classifyRecord(otherRef.record)
    updateQueueItem(otherRef)
  }
  applyFiltersAndSort()
  updateStatusSummary(activeBatchPrefix, activeBatchTotal, activeBatchFinishedLabel)
  if (selectedRef === ref) {
    renderDetailPane()
  }
  return rec
}

function renderDetailPane() {
  const pane = $('detail_pane')
  pane.replaceChildren()

  if (!selectedRef) {
    pane.append(make('div', '请在左侧事件清单中选择一条监控记录查看详情。', 'detail-empty'))
    return
  }

  const ref = selectedRef
  const r = ref.record
  const flags = ref.flags
  const arb = r.human_arbitration || null
  const primaryOrder = (r.agent2 && r.agent2[0]) || null
  const isClearedByArb = !!(arb && (arb.action === 'reject' || (arb.action === 'override' && !arb.risk)))
  const hasHazard = !!(r.agent2 && r.agent2.length)
  const hasAiHit = !!(r.agent1 && Array.isArray(r.agent1.risks) && r.agent1.risks.length) || !!(r.original_agent2 && r.original_agent2.length) || hasHazard
  const showDual = hasAiHit || flags.canArbitrate
  const aiBoxes = collectAiBoxes(r)

  // 1. Header & Quick Navigation
  const nav = getSelectionNavState()
  const head = make('div', '', 'detail-head')
  const headLeft = make('div', '', 'detail-head-left')
  headLeft.append(
    make('span', r.file, 'detail-file'),
    make('span', nav.posText, 'detail-pos mono'),
    make('span', `日期 ${r.day || currentDay}${r.demo ? ' · 模拟样例' : ''}`, 'detail-pos'),
  )

  const headActions = make('div', '', 'detail-actions')
  const boostBtn = Object.assign(make('button', '提亮暗部', `btn btn-sm${detailBoost ? ' btn-active' : ''}`), {
    id: 'detail_boost_btn',
    type: 'button',
  })
  boostBtn.onclick = toggleBoost

  const prevBtn = make('button', '上一张', 'btn btn-sm')
  prevBtn.type = 'button'
  prevBtn.disabled = !nav.prevRef
  prevBtn.onclick = () => navigateSelection(-1)

  const nextBtn = make('button', nav.removedFromFilter ? '下一张待审' : '下一张', 'btn btn-sm')
  nextBtn.type = 'button'
  nextBtn.disabled = !nav.nextRef
  nextBtn.onclick = () => navigateSelection(1)

  const zoomBtn = make('button', '全屏大图', 'btn btn-sm')
  zoomBtn.type = 'button'
  zoomBtn.onclick = () => openZoomModal(ref)

  headActions.append(boostBtn, prevBtn, nextBtn, zoomBtn)
  head.append(headLeft, headActions)
  pane.append(head)

  // 2. Side-by-Side Comparison (AI Annotated vs Original)
  const compare = make('div', '', `detail-compare${showDual ? '' : ' single'}`)
  if (showDual) {
    const aiFig = make('figure', '', 'compare-box')
    const aiHead = make('div', '', 'compare-head')
    aiHead.append(
      make('span', 'AI 标注图'),
      make('span', aiBoxes.length ? `${aiBoxes.length} 处标记 · 点击全屏` : '无坐标框 · 点击全屏', 'compare-sub'),
    )
    const aiFrame = make('div', '', 'compare-frame')
    const aiCanvas = make('canvas', '', `compare-canvas${detailBoost ? ' boost' : ''}`)
    drawAnnotatedCanvas(
      aiCanvas,
      ref.thumbUrl,
      aiBoxes,
      hasAiHit ? '模型未返回坐标框，请结合右侧原图与文字证据核验' : 'AI 未标记风险区域',
    )
    aiFrame.append(aiCanvas)
    aiFig.append(aiHead, aiFrame)
    aiFig.onclick = () => openZoomModal(ref)
    compare.append(aiFig)
  }

  const origFig = make('figure', '', 'compare-box')
  const origHead = make('div', '', 'compare-head')
  origHead.append(
    make('span', showDual ? '原始事件图' : '监控图像'),
    make('span', showDual ? '无框对照 · 点击全屏' : '点击全屏', 'compare-sub'),
  )
  const origFrame = make('div', '', 'compare-frame')
  const origImg = Object.assign(make('img', '', `compare-img${detailBoost ? ' boost' : ''}`), {
    src: ref.thumbUrl,
    alt: r.file,
  })
  origFrame.append(origImg)
  origFig.append(origHead, origFrame)
  origFig.onclick = () => openZoomModal(ref)
  compare.append(origFig)
  pane.append(compare)

  // 3. Detection & Agent 2 Dispatch Outcome
  const secOut = make('div', '', 'detail-section')
  secOut.append(make('h4', '识别与派单结果', 'detail-section-title'))
  buildOutcomeNodes(r, secOut)
  if (arb) {
    const sumCls = arb.action === 'confirm' ? 'ok' : (isClearedByArb ? 'muted' : '')
    secOut.append(make('div', buildArbSummaryText(arb), `arb-summary ${sumCls}`))
  } else if (!flags.canArbitrate) {
    secOut.append(make('div', 'AI 判定明确，已由 Agent 2 自动处理，无需人工仲裁。', 'arb-summary ok'))
  }
  pane.append(secOut)

  // 4. Human Arbitration — STRICTLY Uncertain-Only, Binary: 有问题(选风险→Agent 2派单) vs 没问题(无隐患)
  if (flags.canArbitrate) {
    const secArb = make('div', '', 'detail-section')
    secArb.append(make('h4', '存疑人工仲裁', 'detail-section-title'))

    const row = make('div', '', 'arb-row')
    const statusWrap = make('div', '', 'arb-status')
    if (arb) {
      const cls = isClearedByArb ? 'ok' : 'info'
      statusWrap.append(make('span', arb.status_label, `level-tag ${cls}`))
      if (arb.timestamp) statusWrap.append(make('span', arb.timestamp.replace('T', ' '), 'mono'))
    } else {
      statusWrap.append(make('span', '存疑 · 待人工判定', 'level-tag mid'))
    }

    const rowActions = make('div', '', 'arb-actions')
    const nextPending = findNextPendingArb(ref)
    if (nextPending) {
      const nextPendBtn = make('button', '跳到下一张存疑', 'btn btn-sm')
      nextPendBtn.type = 'button'
      nextPendBtn.onclick = () => {
        userPinnedSelection = true
        selectRef(nextPending, true)
      }
      rowActions.append(nextPendBtn)
    }
    row.append(statusWrap, rowActions)
    secArb.append(row)

    const form = make('div', '', 'arb-form')
    const grid = make('div', '', 'arb-form-grid')
    const riskLabel = make('label', '如果判定有问题，请选择风险项')
    const riskSelect = make('select', '')
    const riskCodes = Object.keys(risksMeta)
    for (const [code, info] of Object.entries(risksMeta)) {
      const lv = String(info.level || '').includes('高') ? '高风险' : '中风险'
      riskSelect.append(Object.assign(make('option', `${code} ${info.name}（${lv}）`), { value: code }))
    }
    const tentativeCode = r.agent1 && Array.isArray(r.agent1.risks) && r.agent1.risks[0] && r.agent1.risks[0].code
    riskSelect.value =
      (arb && arb.risk && arb.risk.code) ||
      (primaryOrder && primaryOrder.risk && primaryOrder.risk.code) ||
      (tentativeCode && risksMeta[tentativeCode] ? tentativeCode : '') ||
      (riskCodes[0] || '')
    riskLabel.append(riskSelect)

    const noteLabel = make('label', '仲裁说明（可选）')
    const noteInput = Object.assign(make('input', ''), {
      type: 'text',
      placeholder: '如：放大看矿工确实坐靠采煤机 / 只是光影反光',
      value: (arb && arb.note) || '',
    })
    noteLabel.append(noteInput)
    grid.append(riskLabel, noteLabel)

    const specBox = make('div', '', 'risk-spec-box')
    renderRiskSpecBox(specBox, riskSelect.value)
    riskSelect.onchange = () => renderRiskSpecBox(specBox, riskSelect.value)

    const helper = make('p', '对照上方双图二选一：判定「有问题」将由 Agent 2 自动派单；判定「没问题」则归档为无隐患，不派单。', 'arb-helper')

    const foot = make('div', '', 'arb-form-foot')
    const issueBtn = make('button', '判定有问题 · Agent 2 自动派单', 'btn btn-primary btn-sm')
    issueBtn.type = 'button'
    const okBtn = make('button', '判定没问题（无隐患）', 'btn btn-sm')
    okBtn.type = 'button'
    const errMsg = make('span', '', 'arb-msg')

    const submitDecision = async (riskCode) => {
      errMsg.textContent = ''
      issueBtn.disabled = true
      okBtn.disabled = true
      try {
        await submitArbitrationForRef(ref, 'override', {
          risk_code: riskCode,
          note: noteInput.value.trim(),
        })
      } catch (e) {
        errMsg.textContent = '提交失败：' + e.message
        issueBtn.disabled = false
        okBtn.disabled = false
      }
    }
    issueBtn.onclick = () => submitDecision(riskSelect.value)
    okBtn.onclick = () => submitDecision('')

    foot.append(issueBtn, okBtn, errMsg)
    form.append(grid, specBox, helper, foot)
    secArb.append(form)
    pane.append(secArb)
  }

  // 5. Expandable Dual-Agent JSON Viewer
  const details = make('details', '', 'json-box')
  details.append(make('summary', '查看双 Agent 输出与仲裁 JSON'))
  const split = make('div', '', 'json-split')

  const p1 = make('div', '', 'json-pane')
  p1.append(
    make('div', 'Agent 1 · 视觉识别输出 JSON', 'json-pane-head'),
    make('pre', JSON.stringify(r.agent1, null, 2)),
  )

  const p2 = make('div', '', 'json-pane')
  const p2Head = make('div', '', 'json-pane-head')
  p2Head.append(make('span', 'Agent 2 · 派单与人工仲裁 JSON'))
  const copyBtn = make('button', '复制完整 JSON', 'btn btn-sm')
  copyBtn.type = 'button'
  copyBtn.onclick = async () => {
    try {
      await navigator.clipboard.writeText(JSON.stringify(r, null, 2))
      copyBtn.textContent = '已复制'
      setTimeout(() => { copyBtn.textContent = '复制完整 JSON' }, 1400)
    } catch {
      copyBtn.textContent = '复制失败'
    }
  }
  p2Head.append(copyBtn)
  let a2View = r.agent2 || []
  if (r.human_arbitration) {
    a2View = r.original_agent2 !== undefined
      ? { original_agent2: r.original_agent2, orders: r.agent2 || [], human_arbitration: r.human_arbitration }
      : { orders: r.agent2 || [], human_arbitration: r.human_arbitration }
  }
  p2.append(p2Head, make('pre', JSON.stringify(a2View, null, 2)))
  split.append(p1, p2)
  details.append(split)
  pane.append(details)
}

function openZoomModal(ref) {
  const r = ref.record
  const flags = ref.flags
  const hasAiHit = !!(r.agent1 && Array.isArray(r.agent1.risks) && r.agent1.risks.length) || !!(r.original_agent2 && r.original_agent2.length) || !!(r.agent2 && r.agent2.length)
  const showDual = hasAiHit || flags.canArbitrate
  const aiBoxes = collectAiBoxes(r)

  $('zoom_title').textContent = r.file
  $('zoom_boost').classList.toggle('btn-active', detailBoost)
  const body = $('zoom_body')
  body.replaceChildren()
  body.classList.toggle('single', !showDual)

  if (showDual) {
    const aiFig = make('figure', '', 'zoom-fig')
    aiFig.append(make('div', `AI 标注图 · ${aiBoxes.length ? `已标记 ${aiBoxes.length} 处区域` : '无定位框'}`, 'zoom-fig-head'))
    const aiFrame = make('div', '', 'zoom-media-frame')
    const aiCanvas = make('canvas', '', `compare-canvas${detailBoost ? ' boost' : ''}`)
    drawAnnotatedCanvas(
      aiCanvas,
      ref.thumbUrl,
      aiBoxes,
      hasAiHit ? '模型未返回坐标框，请结合右侧原图与文字证据核验' : 'AI 未标记风险区域',
    )
    aiFrame.append(aiCanvas)
    aiFig.append(aiFrame)
    body.append(aiFig)
  }

  const origFig = make('figure', '', 'zoom-fig')
  origFig.append(make('div', showDual ? '原始事件图（无框对照）' : '监控图像', 'zoom-fig-head'))
  const origFrame = make('div', '', 'zoom-media-frame')
  const origImg = Object.assign(make('img', '', `compare-img${detailBoost ? ' boost' : ''}`), {
    src: ref.thumbUrl,
    alt: r.file,
  })
  origFrame.append(origImg)
  origFig.append(origFrame)
  body.append(origFig)

  $('zoom_modal').classList.add('open')
}

function closeZoomModal() {
  $('zoom_modal').classList.remove('open')
}

function makeDemoFrame(code, caption) {
  return new Promise(resolve => {
    const cv = document.createElement('canvas')
    cv.width = 480
    cv.height = 270
    const ctx = cv.getContext('2d')
    ctx.fillStyle = '#222226'
    ctx.fillRect(0, 0, 480, 270)
    ctx.strokeStyle = '#333339'
    ctx.lineWidth = 1
    for (let x = 48; x < 480; x += 48) {
      ctx.beginPath(); ctx.moveTo(x, 0); ctx.lineTo(x, 270); ctx.stroke()
    }
    for (let y = 45; y < 270; y += 45) {
      ctx.beginPath(); ctx.moveTo(0, y); ctx.lineTo(480, y); ctx.stroke()
    }
    ctx.fillStyle = '#f4f4f1'
    ctx.font = 'bold 28px Consolas, monospace'
    ctx.fillText(code, 30, 126)
    ctx.fillStyle = '#a4a4ad'
    ctx.font = '15px sans-serif'
    ctx.fillText(caption, 30, 162)
    cv.toBlob(blob => resolve(new File([blob], code + '.png', { type: 'image/png' })), 'image/png')
  })
}

async function loadDemoImage(srcPath, targetName, fallbackCode, fallbackCaption) {
  try {
    const res = await fetch(srcPath)
    if (res.ok) {
      const blob = await res.blob()
      return new File([blob], targetName, { type: blob.type || 'image/jpeg' })
    }
  } catch {}
  return makeDemoFrame(fallbackCode, fallbackCaption)
}

async function start(demo) {
  const codes = selected()
  let day = $('day').value
  let files = selectedFiles.slice()
  const useCache = $('force_refresh').checked ? '0' : '1'
  let sheet = demo ? sampleCsv(day || '2026-12-20') : $('sheet').files[0]

  if (demo) {
    day = day || '2026-12-20'
    rosterSummaryMap = {
      [day]: { total: 12, on_duty: 7, off_duty: 5, absent_roles: ['一线人员', '班组长'], notify_departments: ['生产部'] },
    }
    renderRosterInfo(day)
    files = await Promise.all([
      loadDemoImage('/samples/000000000002.jpg', 'CLEAR_000000000002.jpg', 'CLEAR', '正常样本 · 未检出风险'),
      loadDemoImage('/samples/000000000001.jpg', 'R03_000000000001.jpg', 'R03', '护帮板异常 #1 · 支护陈杰'),
      loadDemoImage('/samples/000000000006.jpg', 'TA_FALLBACK_000000000006.jpg', 'TA_FALLBACK', '一线缺岗 · 应急赵刚'),
      loadDemoImage('/samples/000000000003.jpg', 'R03_000000000003.jpg', 'R03', '护帮板异常 #2 · 应急孙涛'),
      loadDemoImage('/samples/000000000004.jpg', 'R03_000000000004.jpg', 'R03', '护帮板异常 #3 · 全员已派出升级'),
      loadDemoImage('/samples/000000000007.jpg', 'R08_000000000007.jpg', 'R08', '矿工摔倒（高风险）· 安管张伟'),
      loadDemoImage('/samples/000000000005.jpg', 'UNCERTAIN_000000000005.jpg', 'UNCERTAIN', '存疑样例 · 逆光遮挡待人工仲裁'),
    ])
  }

  if (!codes.length || !files.length || !sheet || !day) {
    return alert('请选择监控图像、值班表 CSV、日期及至少一个监控风险项')
  }

  currentDay = day
  currentIsDemo = demo
  stopRequested = false
  userPinnedSelection = false
  selectedRef = null
  batchBusyIds = new Set()
  currentRosterTotalOnDuty = (rosterSummaryMap[day] && rosterSummaryMap[day].on_duty) || 0
  activeBatchPrefix = demo ? '模拟演示（不入库）' : '在线分析'
  activeBatchTotal = files.length
  activeBatchFinishedLabel = '进行中'

  document.body.classList.add('has-results')
  updateConfigSummary(demo, files.length, day, codes.length)
  setConfigCollapsed(true)

  $('demo').disabled = $('run').disabled = true
  $('stop').style.display = 'inline-block'
  $('stop').disabled = false
  $('stop_collapsed').style.display = 'inline-block'
  $('stop_collapsed').disabled = false
  $('status_bar').style.display = 'block'
  $('workspace').style.display = 'grid'
  $('progress_track').style.display = 'block'
  $('progress_fill').style.width = '0%'
  $('filter_row').style.display = 'flex'
  $('export_group').style.display = 'flex'

  data = []
  cardRefs = []
  urls.forEach(u => URL.revokeObjectURL(u))
  urls = []
  $('results').replaceChildren()
  renderDetailPane()
  activeFilter = 'all'
  document.querySelectorAll('#filter_tabs .filter-btn').forEach(b => b.classList.toggle('active', b.dataset.filter === 'all'))
  applyFiltersAndSort()

  try {
    for (const file of files) {
      if (stopRequested) break
      const name = file.webkitRelativePath || file.name
      $('status_text').textContent = `${activeBatchPrefix}进行中：正在处理 ${data.length + 1} / ${files.length}（${name}）`
      const fd = new FormData()
      fd.append('day', day)
      fd.append('csv', sheet)
      fd.append('image', file, name)
      fd.append('mode', demo ? 'demo' : 'live')
      fd.append('enhance', '1')
      fd.append('use_cache', useCache)
      codes.forEach(c => fd.append('code', c))
      batchBusyIds.forEach(id => fd.append('busy_id', id))

      abortController = new AbortController()
      let r
      try {
        const res = await fetch('/scan', {
          method: 'POST',
          headers: { 'X-Mine': '1' },
          body: fd,
          signal: abortController.signal,
        })
        r = res.ok ? await res.json() : { file: name, error: await res.text() }
      } catch (e) {
        if (e.name === 'AbortError' && stopRequested) break
        r = { file: name, error: String(e) }
      }
      data.push(r)
      batchBusyIds = recomputeBusyIds()
      const ref = renderQueueItem(r, file, data.length - 1)
      $('progress_fill').style.width = `${Math.round((data.length / files.length) * 100)}%`
      applyFiltersAndSort()
      if (!userPinnedSelection) {
        const vis = getOrderedRefs(true)
        const target = (sortMode === 'priority' && vis.length) ? vis[0] : ref
        if (target !== selectedRef) selectRef(target, false)
        else renderDetailPane()
      }
      updateStatusSummary(activeBatchPrefix, files.length, '进行中')
    }
    activeBatchFinishedLabel = stopRequested ? '已停止' : '完成'
    updateStatusSummary(activeBatchPrefix, files.length, activeBatchFinishedLabel)
  } finally {
    abortController = null
    $('stop').style.display = 'none'
    $('stop').disabled = true
    $('stop_collapsed').style.display = 'none'
    $('stop_collapsed').disabled = true
    $('demo').disabled = $('run').disabled = false
  }
}

async function openHistory() {
  $('history_modal').classList.add('open')
  const body = $('history_body')
  body.textContent = '正在加载历史工单…'
  try {
    const rows = await (await fetch('/orders')).json()
    if (!rows.length) {
      body.textContent = '暂无已归档的在线工单（模拟演示不会写入数据库）。'
      return
    }
    const table = make('table', '', 'history-table')
    const thead = make('thead', '')
    const hr = make('tr', '')
    for (const h of ['工单号', '日期', '文件名称', '风险项', '派遣人员', '派单 / 上级通知', '人工仲裁']) {
      hr.append(make('th', h))
    }
    thead.append(hr)
    const tbody = make('tbody', '')
    for (const item of rows) {
      const o = item.order || {}
      const r = o.risk || {}
      const p = o.person || {}
      const arb = item.arbitration || null
      const tr = make('tr', '')
      const notify = (o.notify_departments || []).join('、')

      let arbText = '—'
      if (item.superseded) {
        arbText = '已被人工重派替代'
      } else if (arb) {
        arbText = arb.status_label || arb.action
        if (arb.action === 'override' && arb.assignee) arbText += ` → ${arb.assignee.name}`
        if (arb.note) arbText += `（${arb.note}）`
      } else if (item.rejected) {
        arbText = '已驳回误报'
      }

      tr.append(
        make('td', o.ticket || '', 'mono'),
        make('td', item.day || '', 'mono'),
        make('td', item.file || '', 'mono'),
        make('td', `${r.code || ''} ${r.name || ''}`),
        make('td', p.name ? `${p.name}（${p.id}）` : '待人工处理'),
        make('td', `${o.dispatch_type || (o.is_emergency_fallback ? '应急兜底' : '专责派单')}${notify ? ' · 通知 ' + notify : ''}`),
        make('td', arbText),
      )
      tbody.append(tr)
    }
    table.append(thead, tbody)
    body.replaceChildren(table)
  } catch (e) {
    body.textContent = '加载失败：' + String(e)
  }
}

function download(name, text) {
  const a = make('a', '')
  a.href = URL.createObjectURL(new Blob([text]))
  a.download = name
  a.click()
}

$('save').onclick = () => download('分析结果.json', JSON.stringify(data, null, 2))
$('table').onclick = () => {
  const rows = [['文件', '模式', '日期', '风险编码', '风险等级', '风险名称', '画面证据', '派遣姓名', '员工编号', '今日值班', '应急兜底', '通知上级部门', '工单号', '说明', '人工仲裁状态', '仲裁后风险', '仲裁后人员', '仲裁说明']]
  for (const r of data) {
    const arb = r.human_arbitration || null
    const arbStatus = arb ? arb.status_label : ''
    const arbRisk = arb ? (arb.risk ? `${arb.risk.code} ${arb.risk.name}` : '无风险') : ''
    const arbPerson = arb && arb.assignee ? `${arb.assignee.name}（${arb.assignee.id}）` : ''
    const arbNote = arb ? (arb.note || '') : ''
    for (const a of (r.agent2 && r.agent2.length) ? r.agent2 : [{}]) {
      const t = a.risk || {}, p = a.person || {}
      rows.push([
        r.file, r.demo ? '模拟' : '在线', r.day, t.code, t.level, t.name, t.evidence,
        p.name, p.id, a.duty_status ? '是' : (p.id ? '否' : ''), a.is_emergency_fallback ? '是' : '否',
        (a.notify_departments || []).join('、'), a.ticket,
        r.error || (!r.agent1 ? '分析失败' : (r.agent1.uncertain ? '请复核 ' : '') + (a.reason || '未检出')),
        arbStatus, arbRisk, arbPerson, arbNote,
      ])
    }
  }
  download('派单工单.csv', '\ufeff' + rows.map(row =>
    row.map(v => '"' + String(v ?? '').replace(/^([\s=+@-])/, "'$1").replaceAll('"', '""') + '"').join(',')
  ).join('\r\n'))
}

init()
