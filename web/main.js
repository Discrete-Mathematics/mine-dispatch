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
let activeView = 'events'
let overviewTab = 'busy'
let batchResult = null
let completedTickets = new Set()
let humanDecisions = {}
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
  const srcLabel = demo ? '模拟演示' : '在线分析'
  $('config_summary').textContent = `${srcLabel} · 共 ${fileCount} 张监控图 · 值班日期 ${day} · 已选 ${codeCount} 项风险`
}

function setActiveView(view) {
  activeView = view === 'overview' ? 'overview' : 'events'
  document.querySelectorAll('#view_switch .view-tab').forEach(btn => {
    btn.classList.toggle('active', btn.dataset.view === activeView)
  })
  const showEvents = activeView === 'events'
  $('filter_row').style.display = showEvents ? 'flex' : 'none'
  $('workspace').style.display = showEvents ? 'grid' : 'none'
  $('overview_panel').style.display = showEvents ? 'none' : 'block'
  if (!showEvents) renderOverviewPanel()
}

function renderRosterInfo(day) {
  const el = $('roster_info')
  const s = rosterSummaryMap[day]
  if (!s) {
    el.className = 'field-hint'
    el.textContent = '上传后自动识别日期与缺岗'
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
      infoEl.textContent = '支持单选/多选图片或文件夹'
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

  document.querySelectorAll('#view_switch .view-tab').forEach(btn => {
    btn.onclick = () => setActiveView(btn.dataset.view)
  })

  document.querySelectorAll('#overview_tabs .filter-btn').forEach(btn => {
    btn.onclick = () => {
      overviewTab = btn.dataset.otab
      document.querySelectorAll('#overview_tabs .filter-btn').forEach(b => b.classList.toggle('active', b === btn))
      renderOverviewPanel()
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
    if (activeView !== 'events' || !data.length || $('workspace').style.display === 'none') return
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

function classifyRecord(r) {
  const orders = r.agent2 || []
  const arb = r.human_arbitration || null
  const isRejected = arb && (arb.action === 'reject' || (arb.action === 'override' && !arb.risk))

  let isHit = orders.length > 0
  let isHigh = orders.some(a => a.risk && String(a.risk.level).includes('高'))
  let isFallback = orders.some(a => a.is_emergency_fallback || a.is_queued || (a.notify_departments && a.notify_departments.length))
  const hasLowConf = !!(r.agent1 && Array.isArray(r.agent1.risks) && r.agent1.risks.some(x => x && x.confidence === 'low'))
  const isUncertainOrigin = !!(r.error || !r.agent1 || (r.agent1 && r.agent1.uncertain) || hasLowConf)
  const needsArb = isUncertainOrigin
  const isPendingArb = !arb && needsArb
  const canArbitrate = needsArb || !!arb
  let isUncertain = !(arb && arb.action === 'override') && isUncertainOrigin
  let isClean = !isUncertain && !isHit

  if (isRejected) {
    isHit = false
    isHigh = false
    isFallback = false
    isUncertain = false
    isClean = true
  }

  let priority = 0
  if (isRejected) priority = 0
  else if (isHigh && orders.some(a => a.is_queued)) priority = 600
  else if (isHigh && orders.some(a => a.is_emergency_fallback)) priority = 500
  else if (isHigh) priority = 400
  else if (isPendingArb) priority = 350
  else if (isFallback) priority = 300
  else if (isHit) priority = 200
  else if (isUncertain) priority = 100
  else priority = 0

  return { isHit, isHigh, isFallback, isClean, isPendingArb, canArbitrate, isRejected, priority }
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
  $('tab_events').textContent = `监控事件与复核（${counts.all}）`

  const labels = {
    all: '全部',
    pending_arb: '存疑待仲裁',
    hit: '有隐患',
    fallback: '应急/满载',
    clean: '正常',
  }
  document.querySelectorAll('#filter_tabs .filter-btn').forEach(btn => {
    const k = btn.dataset.filter
    btn.textContent = `${labels[k]}（${counts[k]}）`
  })
}

function updateBusStrip() {
  const strip = $('bus_strip')
  const list = $('bus_log_list')
  list.replaceChildren()
  const logs = (batchResult && batchResult.bus_logs) || []
  if (!logs.length) {
    strip.style.display = 'none'
    return
  }
  strip.style.display = 'block'
  const nDedup = logs.filter(l => l.type === 'dedup').length
  const nMerge = logs.filter(l => l.type === 'merge_upgrade').length
  const nPrio = logs.filter(l => l.type === 'priority_preempt').length
  const parts = []
  if (nDedup) parts.push(`去重合并 ${nDedup} 项`)
  if (nMerge) parts.push(`近类升级 ${nMerge} 项`)
  if (nPrio) parts.push(`优先级抢占 ${nPrio} 项`)
  $('bus_summary').textContent = `总线仲裁记录：${parts.join(' · ')}（点击展开明细）`
  for (const l of logs) {
    list.append(make('li', l.message))
  }
}

function updateStatusSummary(prefix, total, finishedLabel) {
  const allAssignments = batchResult
    ? batchResult.incidents.flatMap(inc => inc.role_assignments || [])
    : []
  const todoCount = allAssignments.filter(a => a.ticket).length
  const doneCount = allAssignments.filter(a => a.ticket && completedTickets.has(a.ticket)).length
  const activeTodos = todoCount - doneCount
  const queuedCount = allAssignments.filter(a => a.is_queued && !(a.ticket && completedTickets.has(a.ticket))).length
  const busyPeopleCount = batchResult ? (batchResult.staff_overview.busy_staff || []).length : 0
  const deptSet = new Set(batchResult ? (batchResult.dept_notifications || []).map(d => d.department) : [])
  const pendingArbCount = cardRefs.filter(ref => ref.flags.isPendingArb).length
  const incCount = batchResult ? batchResult.incidents.length : 0

  $('tab_overview').textContent = `派单总览 · 人员 Todo（${activeTodos} 单待办）`

  const deptPart = deptSet.size ? ` · 通知部门：${Array.from(deptSet).join('、')}` : ''
  const queuePart = queuedCount > 0 ? ` · 排队 ${queuedCount} 单` : ''
  const arbPart = pendingArbCount > 0 ? ` · 存疑待仲裁 ${pendingArbCount}` : ''
  const donePart = doneCount > 0 ? ` · 已完成 ${doneCount}` : ''
  const incPart = batchResult ? ` · 仲裁后事件 ${incCount} 项 · 派单 ${todoCount} 项（${busyPeopleCount} 人）` : ''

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
  }
  if (batchResult && batchResult.agent2_stats) {
    validCalls += batchResult.agent2_stats.valid_calls || 0
    totalCalls += batchResult.agent2_stats.total_calls || 0
  }
  const jsonPart = totalCalls > 0 ? ` · JSON 解析率 ${((validCalls / totalCalls) * 100).toFixed(1)}%` : ''

  $('status_text').textContent =
    `${prefix}${finishedLabel}：已扫 ${data.length} / ${total} 张${incPart}${queuePart}${donePart}${deptPart}${arbPart}${jsonPart}`
}

function getQueueBadgeAndSummary(r, flags) {
  const arb = r.human_arbitration || null
  const primary = (r.agent2 && r.agent2[0]) || null
  const tentative = (r.agent1 && Array.isArray(r.agent1.risks) && r.agent1.risks[0]) || null
  const displayRisk = (primary && primary.risk) || tentative
  const shortRiskName = displayRisk
    ? String(displayRisk.name || (risksMeta[displayRisk.code] && risksMeta[displayRisk.code].name) || '').replace(/（.*?）|\(.*?\)/g, '').trim()
    : ''
  const nFiles = (r.bus_incident && r.bus_incident.source_files) ? r.bus_incident.source_files.length : 1
  const mergeSuffix = nFiles > 1 ? `（合${nFiles}）` : ''

  if (flags.isRejected) {
    return { tagText: '无隐患', tagCls: 'ok', title: '正常无隐患', meta: '人工判定没问题' }
  }
  if (flags.isPendingArb) {
    return {
      tagText: '存疑',
      tagCls: 'mid',
      title: displayRisk ? `疑似 ${displayRisk.code} ${shortRiskName}` : (r.error ? '分析失败' : '需人工判定'),
      meta: '待人工判定',
    }
  }
  if (flags.isHigh && primary) {
    const hasQ = (r.agent2 || []).some(a => a.is_queued)
    return {
      tagText: hasQ ? '高风险·排队' : '高风险',
      tagCls: 'high',
      title: `${primary.risk.code} ${shortRiskName}${mergeSuffix}`,
      meta: `${(r.agent2 || []).length} 个职责协同`,
    }
  }
  if (flags.isHit && primary) {
    const hasEm = (r.agent2 || []).some(a => a.is_emergency_fallback)
    const hasQ = (r.agent2 || []).some(a => a.is_queued)
    return {
      tagText: hasQ ? '排队' : (hasEm ? '应急' : '中风险'),
      tagCls: 'mid',
      title: `${primary.risk.code} ${shortRiskName}${mergeSuffix}`,
      meta: `${(r.agent2 || []).length} 个职责协同`,
    }
  }
  if (r.error || !r.agent1) {
    return { tagText: '失败', tagCls: 'high', title: '分析失败', meta: '待人工判定' }
  }
  return { tagText: '正常', tagCls: 'ok', title: '未检出隐患', meta: '无需派单' }
}

function updateQueueItem(ref) {
  const r = ref.record
  const flags = ref.flags
  const el = ref.el
  el.classList.remove('is-busy-alert', 'is-high', 'is-pending-arb', 'is-emergency')
  if (flags.isHigh) el.classList.add('is-high')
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
    boxEl.append(make('div', '判定为无隐患，不生成派单。'))
    return
  }
  const info = risksMeta[code]
  if (!info) return
  const addRow = (k, v) => {
    if (!v) return
    const row = make('div', '', 'risk-spec-row')
    row.append(make('span', k, 'risk-spec-key'), document.createTextNode(v))
    boxEl.append(row)
  }
  addRow('正例特征：', info.positive || '')
  addRow('排除情况：', info.exclude || '')
  if (info.roles && info.roles.length) addRow('所需职责：', info.roles.join(' / '))
}

function buildOutcomeNodes(r, container) {
  const arb = r.human_arbitration || null
  const isOverridden = !!(arb && arb.action === 'override')
  const isCleared = !!(arb && !arb.risk)
  const inc = r.bus_incident || null

  if (isCleared) {
    const head = make('div', '', 'res-head')
    head.append(make('span', '正常无隐患', 'level-tag ok'))
    container.append(head, make('div', '人工判定没问题，无需派单。', 'plain-msg'))
    return
  }

  if (r.agent1 && r.agent1.uncertain && !isOverridden) {
    const head = make('div', '', 'res-head')
    head.append(make('span', '存疑 · 待人工判定', 'level-tag mid'))
    container.append(head, make('div', r.agent1.summary || '画面存在遮挡或光照异常，请人工判定。', 'plain-msg'))
    if (Array.isArray(r.agent1.risks) && r.agent1.risks.length) {
      for (const item of r.agent1.risks) {
        const meta = risksMeta[item.code] || {}
        const rName = item.name || meta.name || ''
        container.append(make('div', `疑似：${item.code} ${rName}${item.evidence ? ' — ' + item.evidence : ''}（待人工判定后派单）`, 'notify-line'))
      }
    }
    return
  }

  if ((r.error || !r.agent1) && !isOverridden) {
    const head = make('div', '', 'res-head')
    head.append(make('span', '分析失败', 'level-tag high'))
    container.append(head, make('div', r.error || '模型调用或解析失败，请人工判定。', 'err-msg'))
    return
  }

  const orders = r.agent2 || []
  if (!orders.length) {
    const head = make('div', '', 'res-head')
    head.append(make('span', '正常无隐患', 'level-tag ok'))
    container.append(head, make('div', '未检出风险项，无需派单。', 'plain-msg'))
    return
  }

  const title = make('div', '', 'order-title')
  const level = inc ? inc.level : orders[0].level
  const isHigh = String(level || '').includes('高')
  title.append(
    make('span', isHigh ? '高风险' : '中风险', `level-tag ${isHigh ? 'high' : 'mid'}`),
    make('span', inc ? `${inc.code} ${inc.name}` : `${orders[0].code} ${orders[0].name}`),
  )
  container.append(title)

  if (inc && inc.evidence) {
    container.append(make('p', `依据：${inc.evidence}`, 'order-ev'))
  }

  const roleList = make('div', '', 'role-dispatch-list')
  for (const a of orders) {
    const row = make('div', '', 'role-row')
    const top = make('div', '', 'role-row-top')
    top.append(make('span', `职责：${a.role}`, 'level-tag info'))

    if (a.person) {
      top.append(make('span', `${a.person.name}（${a.person.id} · ${a.person.job}）`))
    } else {
      top.append(make('span', '待人工处理', 'level-tag high'))
    }

    const dCls = a.is_queued ? 'mid' : (a.is_emergency_fallback ? 'mid' : 'ok')
    top.append(make('span', a.dispatch_type, `level-tag ${dCls}`))

    if (a.ticket) {
      const done = completedTickets.has(a.ticket)
      const qLabel = done ? '已完成' : (a.queue_pos > 1 ? `排队 #${a.queue_pos}` : '执行中 #1')
      const qCls = done ? 'ok' : (a.queue_pos > 1 ? 'mid' : 'info')
      top.append(make('span', qLabel, `level-tag ${qCls}`))
      top.append(make('span', a.ticket, 'mono'))
    }
    row.append(top)

    if (a.notify_departments && a.notify_departments.length) {
      row.append(make('div', `已通知上级部门：${a.notify_departments.join('、')}`, 'notify-line'))
    }
    row.append(make('div', a.reason || '', 'role-row-sub'))
    roleList.append(row)
  }
  container.append(roleList)
}

function collectAiBoxes(r) {
  const entries = []
  const rawRisks = (r.agent1 && Array.isArray(r.agent1.risks) && r.agent1.risks.length)
    ? r.agent1.risks
    : []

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

async function runBatchBusArbitration(demo) {
  const events = data.map(r => ({
    file: r.file,
    agent1: r.agent1 || null,
    error: r.error || null,
    human_decision: humanDecisions[r.file] || null,
  }))
  const res = await fetch('/batch/arbitrate', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Mine': '1' },
    body: JSON.stringify({
      day: currentDay,
      demo: !!demo,
      events,
      staff: getCurrentStaffList(currentDay),
    }),
  })
  if (!res.ok) {
    throw new Error(await res.text())
  }
  batchResult = await res.json()

  // Map merged incidents back to each file record
  const byFile = {}
  for (const inc of (batchResult.incidents || [])) {
    for (const fn of (inc.source_files || [])) {
      byFile[fn] = byFile[fn] || []
      byFile[fn].push(inc)
    }
  }
  for (const ref of cardRefs) {
    const r = ref.record
    const hitIncs = byFile[r.file] || []
    if (hitIncs.length) {
      // Pick highest-priority incident containing this file
      r.bus_incident = hitIncs[0]
      r.agent2 = hitIncs.flatMap(x => x.role_assignments || [])
    } else {
      r.bus_incident = null
      r.agent2 = []
    }
    ref.flags = classifyRecord(r)
    updateQueueItem(ref)
  }

  updateBusStrip()
  applyFiltersAndSort()
  if (!userPinnedSelection) {
    const vis = getOrderedRefs(true)
    if (vis.length) selectRef(vis[0], false)
    else renderDetailPane()
  } else {
    renderDetailPane()
  }
  renderOverviewPanel()
  updateStatusSummary(activeBatchPrefix, activeBatchTotal, activeBatchFinishedLabel)
}

async function submitUncertainDecision(ref, riskCode, note) {
  const r = ref.record
  const res = await fetch('/arbitrate', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Mine': '1' },
    body: JSON.stringify({
      file: r.file,
      day: r.day || currentDay,
      demo: !!r.demo,
      action: 'override',
      ticket: '',
      risk_code: riskCode,
      note: note || '',
      staff: getCurrentStaffList(r.day || currentDay),
      busy_ids: [],
    }),
  })
  if (!res.ok) throw new Error(await res.text())
  const rec = await res.json()
  r.human_arbitration = {
    ...rec,
    status_label: riskCode ? '人工判定有问题 · 已进入总线派单' : '人工判定没问题',
  }
  humanDecisions[r.file] = { action: 'override', risk_code: riskCode, note: note || '' }
  await runBatchBusArbitration(currentIsDemo)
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
  const isCleared = !!(arb && !arb.risk)
  const hasAiHit = !!(r.agent1 && Array.isArray(r.agent1.risks) && r.agent1.risks.length) || !!(r.agent2 && r.agent2.length)
  const showDual = hasAiHit || flags.canArbitrate
  const aiBoxes = collectAiBoxes(r)

  // 1. Header
  const nav = getSelectionNavState()
  const head = make('div', '', 'detail-head')
  const headLeft = make('div', '', 'detail-head-left')
  headLeft.append(
    make('span', r.file, 'detail-file'),
    make('span', nav.posText, 'detail-pos mono'),
    make('span', `日期 ${r.day || currentDay}`, 'detail-pos'),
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

  // Merged evidence strip if bus combined multiple frames into one incident
  if (r.bus_incident && Array.isArray(r.bus_incident.source_files) && r.bus_incident.source_files.length > 1) {
    const strip = make('div', '', 'merged-file-strip')
    strip.append(make('span', `总线已合并 ${r.bus_incident.source_files.length} 张关联图像为同一工单：`))
    for (const fn of r.bus_incident.source_files) {
      const chip = make('button', fn, `merged-chip${fn === r.file ? ' active' : ''}`)
      chip.type = 'button'
      chip.onclick = () => {
        const target = cardRefs.find(x => x.record.file === fn)
        if (target) {
          userPinnedSelection = true
          selectRef(target, true)
        }
      }
      strip.append(chip)
    }
    pane.append(strip)
  }

  // 2. Side-by-Side Comparison
  const compare = make('div', '', `detail-compare${showDual ? '' : ' single'}`)
  if (showDual) {
    const aiFig = make('figure', '', 'compare-box')
    const aiHead = make('div', '', 'compare-head')
    aiHead.append(
      make('span', 'AI 标注图'),
      make('span', aiBoxes.length ? `${aiBoxes.length} 处标记` : '无定位框', 'compare-sub'),
    )
    const aiFrame = make('div', '', 'compare-frame')
    const aiCanvas = make('canvas', '', `compare-canvas${detailBoost ? ' boost' : ''}`)
    drawAnnotatedCanvas(
      aiCanvas,
      ref.thumbUrl,
      aiBoxes,
      hasAiHit ? '无坐标框，请结合文字依据核验' : '未标记风险区域',
    )
    aiFrame.append(aiCanvas)
    aiFig.append(aiHead, aiFrame)
    aiFig.onclick = () => openZoomModal(ref)
    compare.append(aiFig)
  }

  const origFig = make('figure', '', 'compare-box')
  const origHead = make('div', '', 'compare-head')
  origHead.append(make('span', showDual ? '原始事件图' : '监控图像'))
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

  // 3. Outcome & Multi-Role Dispatch
  const secOut = make('div', '', 'detail-section')
  secOut.append(make('h4', '识别与派单结果', 'detail-section-title'))
  buildOutcomeNodes(r, secOut)
  if (arb) {
    const notePart = arb.note ? ` · 说明：${arb.note}` : ''
    secOut.append(make('div', `${arb.status_label}${notePart}`, `arb-summary ${isCleared ? 'ok' : ''}`))
  }
  pane.append(secOut)

  // 4. Human Arbitration — Strictly Uncertain-Only
  if (flags.canArbitrate) {
    const secArb = make('div', '', 'detail-section')
    secArb.append(make('h4', '人工仲裁', 'detail-section-title'))

    const row = make('div', '', 'arb-row')
    const statusWrap = make('div', '', 'arb-status')
    if (arb) {
      statusWrap.append(make('span', arb.status_label, `level-tag ${isCleared ? 'ok' : 'info'}`))
      if (arb.timestamp) statusWrap.append(make('span', arb.timestamp.replace('T', ' '), 'mono'))
    } else {
      statusWrap.append(make('span', '存疑 · 待人工判定', 'level-tag mid'))
    }
    const rowActions = make('div', '', 'arb-actions')
    const nextPending = findNextPendingArb(ref)
    if (nextPending) {
      const nextPendBtn = make('button', '下一张存疑', 'btn btn-sm')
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
    const riskLabel = make('label', '风险项')
    const riskSelect = make('select', '')
    const riskCodes = Object.keys(risksMeta)
    for (const [code, info] of Object.entries(risksMeta)) {
      const lv = String(info.level || '').includes('高') ? '高风险' : '中风险'
      riskSelect.append(Object.assign(make('option', `${code} ${info.name}（${lv}）`), { value: code }))
    }
    const tentativeCode = r.agent1 && Array.isArray(r.agent1.risks) && r.agent1.risks[0] && r.agent1.risks[0].code
    riskSelect.value =
      (arb && arb.risk && arb.risk.code) ||
      (tentativeCode && risksMeta[tentativeCode] ? tentativeCode : '') ||
      (riskCodes[0] || '')
    riskLabel.append(riskSelect)

    const noteLabel = make('label', '说明（可选）')
    const noteInput = Object.assign(make('input', ''), {
      type: 'text',
      placeholder: '选填判定依据',
      value: (arb && arb.note) || '',
    })
    noteLabel.append(noteInput)
    grid.append(riskLabel, noteLabel)

    const specBox = make('div', '', 'risk-spec-box')
    renderRiskSpecBox(specBox, riskSelect.value)
    riskSelect.onchange = () => renderRiskSpecBox(specBox, riskSelect.value)

    const foot = make('div', '', 'arb-form-foot')
    const issueBtn = make('button', '有问题 · 自动派单', 'btn btn-primary btn-sm')
    issueBtn.type = 'button'
    const okBtn = make('button', '没问题（无隐患）', 'btn btn-sm')
    okBtn.type = 'button'
    const errMsg = make('span', '', 'arb-msg')

    const submitDecision = async (riskCode) => {
      errMsg.textContent = ''
      issueBtn.disabled = true
      okBtn.disabled = true
      try {
        await submitUncertainDecision(ref, riskCode, noteInput.value.trim())
      } catch (e) {
        errMsg.textContent = '提交失败：' + e.message
        issueBtn.disabled = false
        okBtn.disabled = false
      }
    }
    issueBtn.onclick = () => submitDecision(riskSelect.value)
    okBtn.onclick = () => submitDecision('')

    foot.append(issueBtn, okBtn, errMsg)
    form.append(grid, specBox, foot)
    secArb.append(form)
    pane.append(secArb)
  }

  // 5. Expandable Raw JSON Viewer
  const details = make('details', '', 'json-box')
  details.append(make('summary', '查看原始 JSON 数据'))
  const split = make('div', '', 'json-split')

  const p1 = make('div', '', 'json-pane')
  p1.append(
    make('div', 'Agent 1 · 视觉识别输出', 'json-pane-head'),
    make('pre', JSON.stringify(r.agent1, null, 2)),
  )

  const p2 = make('div', '', 'json-pane')
  const p2Head = make('div', '', 'json-pane-head')
  p2Head.append(make('span', '总线仲裁与派单输出'))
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
  p2.append(p2Head, make('pre', JSON.stringify({ bus_incident: r.bus_incident || null, orders: r.agent2 || [], human_arbitration: r.human_arbitration || null }, null, 2)))
  split.append(p1, p2)
  details.append(split)
  pane.append(details)
}

function renderOverviewPanel() {
  const body = $('overview_body')
  body.replaceChildren()
  if (!batchResult) {
    body.append(make('div', '完成扫描并执行总线仲裁后，这里将按人员展示待办 Todo 与在岗情况。', 'detail-empty'))
    return
  }

  const ov = batchResult.staff_overview || { busy_staff: [], idle_staff: [], off_duty_staff: [] }
  const busy = ov.busy_staff || []
  const idle = ov.idle_staff || []
  const off = ov.off_duty_staff || []
  const depts = batchResult.dept_notifications || []

  const tabLabels = {
    busy: `有单执行中（${busy.length} 人）`,
    idle: `在班空闲（${idle.length} 人）`,
    off_duty: `休班与部门通知（${off.length} 人）`,
  }
  document.querySelectorAll('#overview_tabs .filter-btn').forEach(btn => {
    btn.textContent = tabLabels[btn.dataset.otab]
  })

  if (overviewTab === 'busy') {
    if (!busy.length) {
      body.append(make('div', '当前暂无已派单的执行人员。', 'queue-empty'))
      return
    }
    const grid = make('div', '', 'staff-grid')
    for (const s of busy) {
      const card = make('div', '', 'staff-card')
      const head = make('div', '', 'staff-head')
      const left = make('div', '')
      left.append(
        make('div', `${s.name}（${s.id}）`, 'staff-name'),
        make('div', `${s.job} · ${s.dept} · 上级：${s.parent}`, 'staff-meta'),
      )
      const activeCount = s.todos.filter(t => !(t.ticket && completedTickets.has(t.ticket))).length
      head.append(
        left,
        make('span', activeCount > 0 ? `待办 ${activeCount} / ${s.todos.length}` : '全部已完成', `level-tag ${activeCount > 0 ? 'info' : 'ok'}`),
      )
      card.append(head)

      const list = make('div', '', 'todo-list')
      let activeRank = 0
      for (const t of s.todos) {
        const done = !!(t.ticket && completedTickets.has(t.ticket))
        if (!done) activeRank++
        const isHigh = String(t.level || '').includes('高')
        const item = make('div', '', `todo-item ${done ? 'is-done' : (isHigh ? 'is-high' : 'is-mid')}`)

        const top = make('div', '', 'todo-top')
        const posText = done ? '已完成' : (activeRank === 1 ? '执行中 #1' : `排队中 #${activeRank}`)
        const posCls = done ? 'ok' : (activeRank === 1 ? 'info' : 'mid')
        top.append(
          make('span', posText, `level-tag ${posCls}`),
          make('span', isHigh ? '高风险' : '中风险', `level-tag ${isHigh ? 'high' : 'mid'}`),
          make('span', `${t.code} ${t.name}`, 'todo-title-text'),
        )
        item.append(top)

        const fileDesc = (t.source_files || []).length > 1
          ? `合并 ${t.source_files.length} 张图`
          : ((t.source_files || [])[0] || '')
        const notifyTxt = (t.notify_departments && t.notify_departments.length)
          ? ` · 通知 ${t.notify_departments.join('、')}`
          : ''
        item.append(make('div', `职责：${t.role} · ${t.dispatch_type} · ${fileDesc}${notifyTxt}`, 'todo-sub'))

        const actions = make('div', '', 'todo-actions')
        if (t.ticket) {
          const doneBtn = make('button', done ? '撤销完成' : '标记完成', 'btn btn-sm')
          doneBtn.type = 'button'
          doneBtn.onclick = () => {
            if (completedTickets.has(t.ticket)) completedTickets.delete(t.ticket)
            else completedTickets.add(t.ticket)
            renderOverviewPanel()
            if (selectedRef) renderDetailPane()
            updateStatusSummary(activeBatchPrefix, activeBatchTotal, activeBatchFinishedLabel)
          }
          actions.append(doneBtn)
        }
        const firstFile = (t.source_files || [])[0]
        if (firstFile) {
          const viewBtn = make('button', '查看双图', 'btn btn-sm')
          viewBtn.type = 'button'
          viewBtn.onclick = () => {
            const target = cardRefs.find(x => x.record.file === firstFile)
            setActiveView('events')
            if (target) {
              activeFilter = 'all'
              document.querySelectorAll('#filter_tabs .filter-btn').forEach(b => b.classList.toggle('active', b.dataset.filter === 'all'))
              applyFiltersAndSort()
              userPinnedSelection = true
              selectRef(target, true)
            }
          }
          actions.append(viewBtn)
        }
        item.append(actions)
        list.append(item)
      }
      card.append(list)
      grid.append(card)
    }
    body.append(grid)
    return
  }

  if (overviewTab === 'idle') {
    if (!idle.length) {
      body.append(make('div', '今日在班人员均已分配待办。', 'queue-empty'))
      return
    }
    const grid = make('div', '', 'idle-grid')
    for (const p of idle) {
      const card = make('div', '', 'idle-card')
      card.append(
        make('div', `${p.name}（${p.id}）`, 'staff-name'),
        make('div', `${p.job} · ${p.dept}`, 'staff-meta'),
        make('div', `上级部门：${p.parent}`, 'staff-meta'),
        make('span', '在班空闲 · 待命', 'level-tag ok'),
      )
      grid.append(card)
    }
    body.append(grid)
    return
  }

  // off_duty + dept notifications
  if (depts.length) {
    body.append(make('h4', '已触发的上级部门通知', 'overview-subtitle'))
    const dList = make('div', '', 'dept-notice-list')
    for (const d of depts) {
      const card = make('div', '', 'dept-notice-card')
      card.append(
        make('div', `通知部门：${d.department}`, 'dept-notice-title'),
        make('div', `涉及事项：${d.reasons.join('；')}`, 'dept-notice-sub'),
        make('div', `关联图像：${d.files.join('、')}`, 'dept-notice-sub mono'),
      )
      dList.append(card)
    }
    body.append(dList)
  }

  body.append(make('h4', '今日休班人员清单', 'overview-subtitle'))
  if (!off.length) {
    body.append(make('div', '今日无休班人员。', 'queue-empty'))
    return
  }
  const grid = make('div', '', 'idle-grid')
  for (const p of off) {
    const card = make('div', '', 'idle-card')
    card.append(
      make('div', `${p.name}（${p.id}）`, 'staff-name'),
      make('div', `${p.job} · ${p.dept}`, 'staff-meta'),
      make('div', `上级部门：${p.parent}`, 'staff-meta'),
      make('span', '今日休班', 'level-tag muted'),
    )
    grid.append(card)
  }
  body.append(grid)
}

function openZoomModal(ref) {
  const r = ref.record
  const flags = ref.flags
  const hasAiHit = !!(r.agent1 && Array.isArray(r.agent1.risks) && r.agent1.risks.length) || !!(r.agent2 && r.agent2.length)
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
      hasAiHit ? '无坐标框，请结合文字依据核验' : '未标记风险区域',
    )
    aiFrame.append(aiCanvas)
    aiFig.append(aiFrame)
    body.append(aiFig)
  }

  const origFig = make('figure', '', 'zoom-fig')
  origFig.append(make('div', showDual ? '原始事件图' : '监控图像', 'zoom-fig-head'))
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
      loadDemoImage('/samples/000000000002.jpg', 'CLEAR_000000000002.jpg', 'CLEAR', '正常样本'),
      loadDemoImage('/samples/000000000001.jpg', 'R06_000000000001.jpg', 'R06', '中风险倚靠（先扫）'),
      loadDemoImage('/samples/000000000003.jpg', 'R03_000000000003.jpg', 'R03', '护帮板异常 #1'),
      loadDemoImage('/samples/000000000004.jpg', 'R03_000000000004.jpg', 'R03', '护帮板异常 #2（总线合并）'),
      loadDemoImage('/samples/000000000006.jpg', 'R02_000000000006.jpg', 'R02', '大块煤高风险（多职责）'),
      loadDemoImage('/samples/000000000007.jpg', 'R08_000000000007.jpg', 'R08', '矿工摔倒高风险（抢占）'),
      loadDemoImage('/samples/000000000005.jpg', 'UNCERTAIN_000000000005.jpg', 'UNCERTAIN', '存疑待人工判定'),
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
  batchResult = null
  completedTickets = new Set()
  humanDecisions = {}
  activeBatchPrefix = demo ? '模拟演示' : '在线分析'
  activeBatchTotal = files.length
  activeBatchFinishedLabel = '扫描中'

  document.body.classList.add('has-results')
  updateConfigSummary(demo, files.length, day, codes.length)
  setConfigCollapsed(true)

  $('demo').disabled = $('run').disabled = true
  $('stop').style.display = 'inline-block'
  $('stop').disabled = false
  $('stop_collapsed').style.display = 'inline-block'
  $('stop_collapsed').disabled = false
  $('status_bar').style.display = 'block'
  $('bus_strip').style.display = 'none'
  $('view_switch').style.display = 'flex'
  $('progress_track').style.display = 'block'
  $('progress_fill').style.width = '0%'
  $('export_group').style.display = 'flex'
  setActiveView('events')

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
    // Stage 1: Visual scan only (skip_dispatch=1)
    for (const file of files) {
      if (stopRequested) break
      const name = file.webkitRelativePath || file.name
      $('status_text').textContent = `${activeBatchPrefix}（阶段 1/2 视觉扫描）：${data.length + 1} / ${files.length}（${name}）`
      const fd = new FormData()
      fd.append('day', day)
      fd.append('csv', sheet)
      fd.append('image', file, name)
      fd.append('mode', demo ? 'demo' : 'live')
      fd.append('enhance', '1')
      fd.append('use_cache', useCache)
      fd.append('skip_dispatch', '1')
      codes.forEach(c => fd.append('code', c))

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
      const ref = renderQueueItem(r, file, data.length - 1)
      $('progress_fill').style.width = `${Math.round((data.length / files.length) * 100)}%`
      applyFiltersAndSort()
      if (!selectedRef) selectRef(ref, false)
    }

    // Stage 2: Batch bus arbitration (dedup, near-class merge, priority preemption) + multi-role Todo dispatch
    if (data.length) {
      $('status_text').textContent = `${activeBatchPrefix}（阶段 2/2 总线仲裁与多职责派单中…）`
      activeBatchFinishedLabel = stopRequested ? '已停止' : '完成'
      await runBatchBusArbitration(demo)
    } else {
      activeBatchFinishedLabel = '已停止'
      updateStatusSummary(activeBatchPrefix, files.length, activeBatchFinishedLabel)
    }
  } catch (e) {
    $('status_text').textContent = `总线仲裁失败：${String(e)}`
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
      body.textContent = '暂无已归档的在线工单。'
      return
    }
    const table = make('table', '', 'history-table')
    const thead = make('thead', '')
    const hr = make('tr', '')
    for (const h of ['工单号', '日期', '关联文件', '风险项', '负责职责', '派遣人员', '派单状态 / 部门通知']) {
      hr.append(make('th', h))
    }
    thead.append(hr)
    const tbody = make('tbody', '')
    for (const item of rows) {
      const o = item.order || {}
      const r = o.risk || {}
      const p = o.person || {}
      const tr = make('tr', '')
      const notify = (o.notify_departments || []).join('、')
      tr.append(
        make('td', o.ticket || '', 'mono'),
        make('td', item.day || '', 'mono'),
        make('td', item.file || '', 'mono'),
        make('td', `${r.code || ''} ${r.name || ''}`),
        make('td', o.role || '—'),
        make('td', p.name ? `${p.name}（${p.id}）` : '待人工处理'),
        make('td', `${o.dispatch_type || (o.is_emergency_fallback ? '应急兜底' : '专责派单')}${notify ? ' · 通知 ' + notify : ''}`),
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

$('save').onclick = () => download('总线仲裁与派单结果.json', JSON.stringify({ batch: batchResult, items: data }, null, 2))
$('table').onclick = () => {
  const rows = [['工单号', '风险编码', '风险等级', '风险名称', '负责职责', '派遣姓名', '员工编号', '派单类型', '排队位次', '是否完成', '通知上级部门', '关联图像数', '关联图像', '依据说明']]
  if (batchResult && batchResult.incidents) {
    for (const inc of batchResult.incidents) {
      for (const a of (inc.role_assignments || [])) {
        const p = a.person || {}
        const done = a.ticket && completedTickets.has(a.ticket) ? '是' : '否'
        rows.push([
          a.ticket || '', inc.code, inc.level, inc.name, a.role || '',
          p.name || '', p.id || '', a.dispatch_type || '',
          a.queue_pos || '', done, (a.notify_departments || []).join('、'),
          (inc.source_files || []).length, (inc.source_files || []).join('、'), a.reason || '',
        ])
      }
    }
  }
  download('派单工单.csv', '\ufeff' + rows.map(row =>
    row.map(v => '"' + String(v ?? '').replace(/^([\s=+@-])/, "'$1").replaceAll('"', '""') + '"').join(',')
  ).join('\r\n'))
}

init()
