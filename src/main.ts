import { Activity, ArrowDownToLine, FileSpreadsheet, FlaskConical, RefreshCw, ShieldCheck, SlidersHorizontal, Sparkles, Upload } from 'lucide'
import './style.css'

type CellValue = string | number | boolean | null
type RowData = CellValue[]
type IconNode = [string, Record<string, string | number | undefined>][]
type RangeRule = { min: string; max: string }
type FilterSettings = { missing: boolean; flagged: boolean; outliers: boolean }
type RemovalCounts = { missing: number; flagged: number; range: number; outliers: number }
type Analysis = {
  columns: string[]
  matrix: number[][]
  eigenvalue: number
  eigenvector: number[]
  varianceShare: number
  iterations: number
  residual: number
  converged: boolean
}

const app = document.querySelector<HTMLDivElement>('#app')!
const flagTokens = new Set(['flag', 'flagged', 'null', 'n/a', 'na', 'nan', 'invalid', 'error', '#n/a'])
const tolerance = 1e-10
const iconRegistry: Record<string, IconNode> = {
  activity: Activity,
  'arrow-down-to-line': ArrowDownToLine,
  'file-spreadsheet': FileSpreadsheet,
  'flask-conical': FlaskConical,
  'refresh-cw': RefreshCw,
  'shield-check': ShieldCheck,
  'sliders-horizontal': SlidersHorizontal,
  sparkles: Sparkles,
  upload: Upload,
}
let headers: string[] = []
let rawRows: RowData[] = []
let sourceName = 'Sample · sensor study'
let originalRowCount = 0
let filters: FilterSettings = { missing: true, flagged: true, outliers: false }
let ranges: Record<string, RangeRule> = {}
let selectedColumns = new Set<string>()
let notice = ''
let noticeKind: 'error' | 'success' = 'success'

function escapeHtml(value: unknown): string {
  return String(value ?? '').replace(/[&<>"']/g, (character) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[character]!)
}

function numberValue(value: CellValue): number | null {
  if (typeof value === 'number' && Number.isFinite(value)) return value
  if (typeof value === 'string' && value.trim() !== '') {
    const parsed = Number(value.replaceAll(',', ''))
    if (Number.isFinite(parsed)) return parsed
  }
  return null
}

function isMissing(value: CellValue): boolean {
  return value === null || (typeof value === 'string' && value.trim() === '') || (typeof value === 'number' && !Number.isFinite(value))
}

function isFlagged(value: CellValue): boolean {
  return typeof value === 'string' && flagTokens.has(value.trim().toLowerCase())
}

function numericHeaders(): string[] {
  return headers.filter((_, index) => {
    const values = rawRows.map((row) => row[index]).filter((value) => !isMissing(value) && !isFlagged(value))
    const numericCount = values.filter((value) => numberValue(value) !== null).length
    return numericCount >= 2 && numericCount / Math.max(values.length, 1) >= 0.75
  })
}

function percentile(values: number[], fraction: number): number {
  const sorted = [...values].sort((a, b) => a - b)
  const position = (sorted.length - 1) * fraction
  const lower = Math.floor(position)
  const upper = Math.ceil(position)
  return sorted[lower] + (sorted[upper] - sorted[lower]) * (position - lower)
}

function cleanedData(): { rows: RowData[]; removed: RemovalCounts } {
  const removed: RemovalCounts = { missing: 0, flagged: 0, range: 0, outliers: 0 }
  const numeric = numericHeaders()
  const candidates: RowData[] = []

  for (const row of rawRows) {
    if (filters.missing && row.some(isMissing)) { removed.missing++; continue }
    if (filters.flagged && row.some(isFlagged)) { removed.flagged++; continue }
    const outsideRange = numeric.some((header) => {
      const index = headers.indexOf(header)
      const value = numberValue(row[index])
      const rule = ranges[header]
      if (value === null || !rule) return false
      return (rule.min !== '' && value < Number(rule.min)) || (rule.max !== '' && value > Number(rule.max))
    })
    if (outsideRange) { removed.range++; continue }
    candidates.push(row)
  }

  const bounds = new Map<string, [number, number]>()
  if (filters.outliers) {
    for (const header of numeric) {
      const index = headers.indexOf(header)
      const values = candidates.map((row) => numberValue(row[index])).filter((value): value is number => value !== null)
      if (values.length < 4) continue
      const q1 = percentile(values, 0.25)
      const q3 = percentile(values, 0.75)
      const spread = q3 - q1
      bounds.set(header, [q1 - spread * 1.5, q3 + spread * 1.5])
    }
  }

  const rows = candidates.filter((row) => {
    const outlier = [...bounds].some(([header, [lower, upper]]) => {
      const value = numberValue(row[headers.indexOf(header)])
      return value !== null && (value < lower || value > upper)
    })
    if (outlier) removed.outliers++
    return !outlier
  })
  return { rows, removed }
}

function dot(left: number[], right: number[]): number {
  return left.reduce((sum, value, index) => sum + value * right[index], 0)
}

function multiply(matrix: number[][], vector: number[]): number[] {
  return matrix.map((row) => dot(row, vector))
}

function vectorLength(vector: number[]): number {
  return Math.sqrt(dot(vector, vector))
}

function covarianceAnalysis(rows: RowData[], columns: string[]): Analysis | null {
  if (columns.length < 2) return null
  const indices = columns.map((column) => headers.indexOf(column))
  const complete = rows.map((row) => indices.map((index) => numberValue(row[index])))
    .filter((row): row is number[] => row.every((value): value is number => value !== null))
  if (complete.length < 2) return null

  const means = indices.map((_, column) => complete.reduce((sum, row) => sum + row[column], 0) / complete.length)
  const matrix = indices.map((_, left) => indices.map((__, right) => {
    const sum = complete.reduce((total, row) => total + (row[left] - means[left]) * (row[right] - means[right]), 0)
    return sum / (complete.length - 1)
  }))

  let vector = Array.from({ length: columns.length }, () => 1 / Math.sqrt(columns.length))
  let priorValue = Number.NaN
  let eigenvalue = 0
  let iterations = 0
  let residual = Number.POSITIVE_INFINITY
  let converged = false
  for (let iteration = 1; iteration <= 1000; iteration++) {
    const product = multiply(matrix, vector)
    const length = vectorLength(product)
    iterations = iteration
    if (length <= Number.EPSILON) {
      eigenvalue = 0
      residual = 0
      converged = true
      break
    }
    vector = product.map((value) => value / length)
    const nextProduct = multiply(matrix, vector)
    eigenvalue = dot(vector, nextProduct)
    residual = vectorLength(nextProduct.map((value, index) => value - eigenvalue * vector[index]))
    const stableValue = Number.isFinite(priorValue) && Math.abs(eigenvalue - priorValue) <= tolerance * Math.max(1, Math.abs(eigenvalue))
    if (stableValue && residual <= tolerance * Math.max(1, Math.abs(eigenvalue))) {
      converged = true
      break
    }
    priorValue = eigenvalue
  }
  const totalVariance = matrix.reduce((sum, row, index) => sum + row[index], 0)
  return {
    columns,
    matrix,
    eigenvalue,
    eigenvector: vector,
    varianceShare: totalVariance > 0 ? Math.max(0, eigenvalue / totalVariance) * 100 : 0,
    iterations,
    residual,
    converged,
  }
}

function formatNumber(value: number, digits = 4): string {
  if (!Number.isFinite(value)) return '—'
  return new Intl.NumberFormat('en-US', { maximumFractionDigits: digits, minimumFractionDigits: 0 }).format(value)
}

function sampleData(): { headers: string[]; rows: RowData[] } {
  const names = ['Signal strength', 'Ambient temp', 'Cycle time', 'Output quality']
  const rows = Array.from({ length: 32 }, (_, index) => {
    const phase = index * 0.61
    const signal = 68 + Math.sin(phase) * 9 + index * 0.28
    const temp = 23 + Math.sin(phase + 0.34) * 3.8 + (index % 5) * 0.22
    const cycle = 41 - Math.sin(phase) * 4.1 + Math.cos(phase * 0.7) * 1.3
    const quality = 78 + Math.sin(phase + 0.12) * 6.7 + Math.cos(phase * 0.55) * 2
    return [signal, temp, cycle, quality].map((value) => Math.round(value * 100) / 100)
  })
  return { headers: names, rows }
}

function setDataset(nextHeaders: string[], nextRows: RowData[], nextSource: string): void {
  headers = nextHeaders.map((header, index) => header.trim() || `Column ${index + 1}`)
  rawRows = nextRows.filter((row) => row.some((value) => !isMissing(value)))
  originalRowCount = nextRows.length
  sourceName = nextSource
  ranges = {}
  filters = { missing: true, flagged: true, outliers: false }
  selectedColumns = new Set(numericHeaders())
  notice = `${rawRows.length.toLocaleString()} rows ready for review.`
  noticeKind = 'success'
  render()
}

function renderRangeRules(columns: string[]): string {
  if (!columns.length) return '<p class="empty-note">No numeric columns detected yet.</p>'
  return columns.map((column) => {
    const rule = ranges[column] ?? { min: '', max: '' }
    return `<div class="range-row">
      <span class="range-name" title="${escapeHtml(column)}">${escapeHtml(column)}</span>
      <label class="range-input"><span>min</span><input class="range-filter" data-column="${escapeHtml(column)}" data-bound="min" type="number" step="any" value="${escapeHtml(rule.min)}" aria-label="Minimum for ${escapeHtml(column)}"></label>
      <label class="range-input"><span>max</span><input class="range-filter" data-column="${escapeHtml(column)}" data-bound="max" type="number" step="any" value="${escapeHtml(rule.max)}" aria-label="Maximum for ${escapeHtml(column)}"></label>
    </div>`
  }).join('')
}

function renderPreview(rows: RowData[]): string {
  if (!headers.length) return '<div class="table-empty">Upload a workbook to inspect its rows.</div>'
  const previewRows = rows.slice(0, 7)
  return `<div class="table-scroll"><table class="data-table"><thead><tr><th class="index-cell">#</th>${headers.map((header) => `<th>${escapeHtml(header)}</th>`).join('')}</tr></thead>
    <tbody>${previewRows.map((row, rowIndex) => `<tr><td class="index-cell">${String(rowIndex + 1).padStart(2, '0')}</td>${headers.map((_, columnIndex) => {
      const value = row[columnIndex]
      return `<td>${isMissing(value) ? '<span class="missing-cell">blank</span>' : escapeHtml(value)}</td>`
    }).join('')}</tr>`).join('')}</tbody></table></div>
    <div class="table-foot"><span>Showing ${previewRows.length} of ${rows.length.toLocaleString()} retained rows</span><span>${headers.length} fields</span></div>`
}

function renderMatrix(result: Analysis | null): string {
  if (!result) return '<div class="matrix-empty">Select at least two numeric fields and keep two complete rows to calculate covariance.</div>'
  return `<div class="matrix-scroll"><table class="matrix-table"><thead><tr><th></th>${result.columns.map((column) => `<th>${escapeHtml(column)}</th>`).join('')}</tr></thead>
    <tbody>${result.matrix.map((row, rowIndex) => `<tr><th>${escapeHtml(result.columns[rowIndex])}</th>${row.map((value, columnIndex) => `<td class="${rowIndex === columnIndex ? 'diagonal' : ''}">${formatNumber(value, 3)}</td>`).join('')}</tr>`).join('')}</tbody></table></div>`
}

function render(): void {
  const cleaned = cleanedData()
  const numeric = numericHeaders()
  const chosen = numeric.filter((column) => selectedColumns.has(column))
  const completeRows = cleaned.rows.filter((row) => chosen.every((column) => numberValue(row[headers.indexOf(column)]) !== null))
  const result = covarianceAnalysis(cleaned.rows, chosen)
  const removedTotal = Object.values(cleaned.removed).reduce((sum, count) => sum + count, 0)
  const keepPercent = originalRowCount > 0 ? Math.round((cleaned.rows.length / originalRowCount) * 100) : 0

  app.innerHTML = `
    <header class="topbar">
      <a class="brand" href="#top" aria-label="Covariance Lab home"><span class="brand-mark"><i data-lucide="activity"></i></span><span>covariance<span class="brand-light">lab</span></span></a>
      <nav class="topnav" aria-label="Main navigation"><a href="#cleaning">Data prep</a><a href="#analysis">Eigen analysis</a></nav>
      <div class="local-badge"><span class="status-dot"></span> runs in your browser</div>
    </header>

    <main id="top" class="page-shell">
      <section class="intro">
        <div class="intro-copy"><div class="eyebrow"><span>01</span> SIGNAL PROCESSING WORKBENCH</div>
          <h1>Find the direction<br><em>your data moves.</em></h1>
          <p>Prepare a clean signal, inspect its covariance structure, and extract the dominant eigenvector with the power method.</p>
        </div>
        <div class="intro-side"><span class="intro-side-mark"><i data-lucide="sparkles"></i></span><div><strong>One pass, fully traceable.</strong><p>Every removed row is counted. Your source file never leaves this device.</p></div></div>
      </section>

      <section class="prep-layout" id="cleaning" aria-labelledby="prep-heading">
        <div class="upload-panel panel">
          <div class="panel-heading"><div><div class="eyebrow">DATA INTAKE</div><h2 id="prep-heading">Start with a workbook</h2></div><span class="step-tag">STEP 01</span></div>
          <label class="drop-zone" id="drop-zone" for="file-input">
            <input id="file-input" type="file" accept=".xlsx,.csv,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet,text/csv" hidden>
            <span class="upload-icon"><i data-lucide="upload"></i></span><span class="drop-title">Drop your file here</span><span class="drop-subtitle">or <span class="browse-link">browse files</span></span><span class="file-types">.XLSX / .CSV <span>·</span> processed locally</span>
          </label>
          <div class="source-line"><span class="source-dot"></span><span class="source-label">CURRENT SOURCE</span><strong title="${escapeHtml(sourceName)}">${escapeHtml(sourceName)}</strong><button class="text-action" data-action="sample" type="button"><i data-lucide="refresh-cw"></i> Load sample</button></div>
        </div>

        <aside class="clean-panel panel">
          <div class="panel-heading"><div><div class="eyebrow">CLEANING RULES</div><h2>Keep only what holds up</h2></div><span class="step-tag">STEP 02</span></div>
          <div class="filter-list">
            <label class="filter-option"><span class="filter-copy"><strong>Remove missing rows</strong><small>Blank cells anywhere in a row</small></span><input class="switch filter-toggle" data-filter="missing" type="checkbox" ${filters.missing ? 'checked' : ''}><span class="switch-ui"></span></label>
            <label class="filter-option"><span class="filter-copy"><strong>Remove flagged values</strong><small>NULL, N/A, error, or flagged cells</small></span><input class="switch filter-toggle" data-filter="flagged" type="checkbox" ${filters.flagged ? 'checked' : ''}><span class="switch-ui"></span></label>
            <label class="filter-option"><span class="filter-copy"><strong>Trim IQR outliers</strong><small>1.5 × IQR rule across numeric fields</small></span><input class="switch filter-toggle" data-filter="outliers" type="checkbox" ${filters.outliers ? 'checked' : ''}><span class="switch-ui"></span></label>
          </div>
          <details class="range-details"><summary><span><i data-lucide="sliders-horizontal"></i> Numeric bounds</span><span class="optional-tag">OPTIONAL</span></summary><div class="range-rules">${renderRangeRules(numeric)}</div></details>
          <div class="audit-strip"><span class="audit-icon"><i data-lucide="shield-check"></i></span><span><strong>${cleaned.rows.length.toLocaleString()} / ${originalRowCount.toLocaleString()} rows retained</strong><small>${removedTotal.toLocaleString()} removed by active rules · ${keepPercent}% kept</small></span><span class="audit-percent">${keepPercent}%</span></div>
        </aside>
      </section>

      ${notice ? `<div class="notice ${noticeKind}" role="status">${escapeHtml(notice)}</div>` : ''}

      <section class="data-section panel" aria-labelledby="preview-heading">
        <div class="section-heading"><div><div class="eyebrow">CLEANED DATASET</div><h2 id="preview-heading">A clearer signal, row by row</h2></div><button class="button button-secondary" data-action="download" type="button" ${cleaned.rows.length ? '' : 'disabled'}><i data-lucide="arrow-down-to-line"></i> Export clean workbook</button></div>
        <div class="data-meta"><span class="file-pill"><i data-lucide="file-spreadsheet"></i> ${escapeHtml(sourceName)}</span><span>${headers.length} columns</span><span>${cleaned.rows.length.toLocaleString()} clean rows</span><span class="removed-meta">${removedTotal.toLocaleString()} removed</span></div>
        ${renderPreview(cleaned.rows)}
      </section>

      <section class="analysis-section" id="analysis" aria-labelledby="analysis-heading">
        <div class="analysis-title"><div><div class="eyebrow">COVARIANCE MATRIX ANALYSER</div><h2 id="analysis-heading">Dominant eigenvalue <span>by the power method</span></h2></div><span class="method-chip"><i data-lucide="flask-conical"></i> SAMPLE COVARIANCE · n − 1</span></div>
        <div class="variable-bar panel"><div class="variable-label"><span class="variable-glyph">x</span><span><strong>Analysis fields</strong><small>${completeRows.length.toLocaleString()} complete observations</small></span></div><div class="variable-select">${numeric.length ? numeric.map((column) => `<label class="column-chip"><input type="checkbox" class="column-check" value="${escapeHtml(column)}" ${selectedColumns.has(column) ? 'checked' : ''}><span>${escapeHtml(column)}</span></label>`).join('') : '<span class="empty-note">Upload numeric columns to begin.</span>'}</div></div>

        <div class="results-grid">
          <article class="matrix-panel panel"><div class="panel-heading compact"><div><div class="eyebrow">STRUCTURE</div><h3>Covariance matrix</h3></div><span class="matrix-size">${result ? `${result.columns.length} × ${result.columns.length}` : '—'}</span></div>${renderMatrix(result)}<div class="matrix-caption"><span>Sample covariance</span><span>Symmetric by construction</span></div></article>
          <article class="eigen-panel panel"><div class="panel-heading compact"><div><div class="eyebrow">POWER METHOD</div><h3>Dominant component</h3></div><span class="live-chip"><span class="status-dot"></span> ${result?.converged ? 'CONVERGED' : result ? 'MAX ITERATIONS' : 'WAITING'}</span></div>
            ${result ? `<div class="eigen-value"><span>λ<sub>max</sub></span><strong>${formatNumber(result.eigenvalue, 5)}</strong></div><div class="eigen-stats"><div><span>Variance captured</span><strong>${formatNumber(result.varianceShare, 2)}%</strong></div><div><span>Iterations</span><strong>${result.iterations}</strong></div><div><span>Residual norm</span><strong>${result.residual.toExponential(2)}</strong></div><div><span>Observations</span><strong>${completeRows.length}</strong></div></div><div class="vector-block"><div class="vector-title"><span>DOMINANT EIGENVECTOR</span><small>L2-normalized</small></div><div class="vector-list">${result.eigenvector.map((value, index) => `<div class="vector-row"><span>${escapeHtml(result.columns[index])}</span><div class="vector-track"><span style="width:${Math.max(3, Math.abs(value) * 100)}%"></span></div><strong>${formatNumber(value, 4)}</strong></div>`).join('')}</div></div>` : '<div class="result-empty"><span class="empty-orbit"><i data-lucide="activity"></i></span><strong>Waiting for a usable matrix</strong><p>Choose two or more numeric fields and ensure at least two complete rows remain after cleaning.</p></div>'}
          </article>
        </div>
        <div class="method-note"><i data-lucide="shield-check"></i><span>Power iteration stops when both the eigenvalue change and residual meet a 1e−10 tolerance, or after 1,000 steps. Cleaning can change the statistical result; review the row counts before exporting.</span></div>
      </section>
      <footer class="page-footer"><span><span class="footer-mark">C</span> COVARIANCE LAB</span><span>Local-first · auditable by design</span><a href="#top">Back to top ↑</a></footer>
    </main>`

  paintIcons(app)
}

function paintIcons(root: ParentNode): void {
  root.querySelectorAll<HTMLElement>('[data-lucide]').forEach((placeholder) => {
    const nodes = iconRegistry[placeholder.dataset.lucide ?? '']
    if (!nodes) return
    const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg')
    svg.setAttribute('viewBox', '0 0 24 24')
    svg.setAttribute('width', '24')
    svg.setAttribute('height', '24')
    svg.setAttribute('fill', 'none')
    svg.setAttribute('stroke', 'currentColor')
    svg.setAttribute('stroke-width', '2')
    svg.setAttribute('stroke-linecap', 'round')
    svg.setAttribute('stroke-linejoin', 'round')
    for (const [tag, attributes] of nodes) {
      const child = document.createElementNS('http://www.w3.org/2000/svg', tag)
      for (const [name, value] of Object.entries(attributes)) {
        child.setAttribute(name.replace(/[A-Z]/g, (character) => `-${character.toLowerCase()}`), String(value))
      }
      svg.append(child)
    }
    placeholder.replaceWith(svg)
  })
}

function parseCsv(text: string): RowData[] {
  const rows: RowData[] = []
  let row: RowData = []
  let cell = ''
  let quoted = false
  for (let index = 0; index < text.length; index++) {
    const character = text[index]
    if (character === '"' && quoted && text[index + 1] === '"') { cell += '"'; index++ }
    else if (character === '"') quoted = !quoted
    else if (character === ',' && !quoted) { row.push(parseCsvCell(cell)); cell = '' }
    else if ((character === '\n' || character === '\r') && !quoted) {
      if (character === '\r' && text[index + 1] === '\n') index++
      row.push(parseCsvCell(cell)); cell = ''
      if (row.some((value) => !isMissing(value))) rows.push(row)
      row = []
    } else cell += character
  }
  row.push(parseCsvCell(cell))
  if (row.some((value) => !isMissing(value))) rows.push(row)
  return rows
}

function parseCsvCell(value: string): CellValue {
  const trimmed = value.trim()
  if (!trimmed) return null
  const number = Number(trimmed.replaceAll(',', ''))
  return Number.isFinite(number) ? number : trimmed
}

function normalizeCell(value: unknown): CellValue {
  if (value === null || value === undefined) return null
  if (typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean') return value
  if (value instanceof Date) return value.toISOString()
  if (typeof value === 'object') {
    const object = value as { result?: unknown; text?: string; richText?: { text: string }[] }
    if ('result' in object) return normalizeCell(object.result)
    if (typeof object.text === 'string') return object.text
    if (Array.isArray(object.richText)) return object.richText.map((part) => part.text).join('')
  }
  return String(value)
}

async function loadFile(file: File): Promise<void> {
  try {
    let rows: RowData[]
    if (file.name.toLowerCase().endsWith('.csv')) {
      rows = parseCsv(await file.text())
    } else if (file.name.toLowerCase().endsWith('.xlsx')) {
      const ExcelJS = (await import('exceljs')).default
      const workbook = new ExcelJS.Workbook()
      await workbook.xlsx.load(await file.arrayBuffer())
      const sheet = workbook.worksheets[0]
      if (!sheet) throw new Error('This workbook does not contain a worksheet.')
      rows = []
      for (let rowIndex = 1; rowIndex <= sheet.rowCount; rowIndex++) {
        const values: RowData = []
        for (let columnIndex = 1; columnIndex <= sheet.getRow(rowIndex).cellCount; columnIndex++) {
          values.push(normalizeCell(sheet.getCell(rowIndex, columnIndex).value))
        }
        rows.push(values)
      }
    } else {
      throw new Error('Choose an .xlsx workbook or .csv file.')
    }

    const nonEmptyRows = rows.filter((row) => row.some((value) => !isMissing(value)))
    if (nonEmptyRows.length < 3) throw new Error('Add a header row and at least two data rows to continue.')
    const width = Math.max(...nonEmptyRows.map((row) => row.length))
    const paddedRows = nonEmptyRows.map((row) => Array.from({ length: width }, (_, index) => row[index] ?? null))
    const nextHeaders = paddedRows[0].map((value, index) => String(value ?? '').trim() || `Column ${index + 1}`)
    setDataset(nextHeaders, paddedRows.slice(1), file.name)
  } catch (error) {
    notice = error instanceof Error ? error.message : 'Could not read this file.'
    noticeKind = 'error'
    render()
  }
}

async function downloadWorkbook(): Promise<void> {
  const cleaned = cleanedData()
  const ExcelJS = (await import('exceljs')).default
  const workbook = new ExcelJS.Workbook()
  const sheet = workbook.addWorksheet('Cleaned data')
  sheet.addRow(headers)
  cleaned.rows.forEach((row) => sheet.addRow(row))
  sheet.getRow(1).font = { bold: true, color: { argb: 'FFFFFFFF' } }
  sheet.getRow(1).fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF203A36' } }
  sheet.columns = headers.map((header) => ({ width: Math.min(34, Math.max(14, header.length + 3)) }))
  const audit = workbook.addWorksheet('Cleaning audit')
  audit.addRows([
    ['Cleaning report', 'Value'],
    ['Source file', sourceName],
    ['Rows in source', originalRowCount],
    ['Rows retained', cleaned.rows.length],
    ['Rows removed: missing', cleaned.removed.missing],
    ['Rows removed: flagged', cleaned.removed.flagged],
    ['Rows removed: numeric bounds', cleaned.removed.range],
    ['Rows removed: IQR outliers', cleaned.removed.outliers],
    ['Missing rule enabled', filters.missing ? 'Yes' : 'No'],
    ['Flagged rule enabled', filters.flagged ? 'Yes' : 'No'],
    ['IQR outlier rule enabled', filters.outliers ? 'Yes' : 'No'],
    ['Numeric bounds', Object.entries(ranges).filter(([, rule]) => rule.min || rule.max).map(([column, rule]) => `${column}: ${rule.min || '−∞'} to ${rule.max || '∞'}`).join('; ') || 'None'],
    ['Note', 'Rows were removed using the selected rules. Review this report before interpreting results.'],
  ])
  audit.getRow(1).font = { bold: true, color: { argb: 'FFFFFFFF' } }
  audit.getRow(1).fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF203A36' } }
  audit.columns = [{ width: 34 }, { width: 76 }]
  const bytes = await workbook.xlsx.writeBuffer()
  const blob = new Blob([bytes as BlobPart], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' })
  const anchor = document.createElement('a')
  const downloadUrl = URL.createObjectURL(blob)
  anchor.href = downloadUrl
  anchor.download = `cleaned-${sourceName.replace(/\.[^.]+$/, '').replace(/[^a-z0-9-_]+/gi, '-')}.xlsx`
  anchor.click()
  window.setTimeout(() => URL.revokeObjectURL(downloadUrl), 1000)
  notice = 'Cleaned workbook and audit report downloaded.'
  noticeKind = 'success'
  render()
}

app.addEventListener('change', (event) => {
  const target = event.target
  if (!(target instanceof HTMLInputElement)) return
  if (target.id === 'file-input' && target.files?.[0]) { void loadFile(target.files[0]); return }
  if (target.matches('.filter-toggle')) {
    const key = target.dataset.filter as keyof FilterSettings
    filters[key] = target.checked
    render()
  } else if (target.matches('.range-filter')) {
    const column = target.dataset.column!
    const bound = target.dataset.bound as keyof RangeRule
    ranges[column] = { ...(ranges[column] ?? { min: '', max: '' }), [bound]: target.value }
    render()
  } else if (target.matches('.column-check')) {
    if (target.checked) selectedColumns.add(target.value)
    else selectedColumns.delete(target.value)
    render()
  }
})

app.addEventListener('click', (event) => {
  const target = event.target instanceof Element ? event.target.closest<HTMLElement>('[data-action]') : null
  if (!target) return
  if (target.dataset.action === 'sample') {
    const sample = sampleData()
    setDataset(sample.headers, sample.rows, 'Sample · sensor study')
  } else if (target.dataset.action === 'download') {
    void downloadWorkbook()
  }
})

const dropZone = (): HTMLElement | null => document.querySelector('#drop-zone')
app.addEventListener('dragover', (event) => {
  if (event.target instanceof Node && dropZone()?.contains(event.target)) {
    event.preventDefault()
    dropZone()?.classList.add('is-dragging')
  }
})
app.addEventListener('dragleave', (event) => {
  if (event.target instanceof Node && dropZone()?.contains(event.target)) dropZone()?.classList.remove('is-dragging')
})
app.addEventListener('drop', (event) => {
  if (!(event.target instanceof Node) || !dropZone()?.contains(event.target)) return
  event.preventDefault()
  dropZone()?.classList.remove('is-dragging')
  const file = (event as DragEvent).dataTransfer?.files[0]
  if (file) void loadFile(file)
})

const sample = sampleData()
setDataset(sample.headers, sample.rows, sourceName)
