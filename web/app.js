import {analyze} from './pipeline.js'
import {ReviewBook} from './reviews.js'
import {RunTrace} from './trace.js'
import {reconcile,summarize} from './batch.js'

const el = id=>document.getElementById(id)
const node = (tag, text='', cls='')=>{
  const n=document.createElement(tag)
  n.textContent=text
  if(cls)n.className=cls
  return n
}
const button=(text,fn,cls='')=>{
  const b=node('button',text,cls)
  b.type='button'
  b.onclick=fn
  return b
}
const cleanName=s=>s.replaceAll('_',' ').replace(/^./,c=>c.toUpperCase())
const ms=t=>t>=1000?(t/1000).toFixed(2)+' s':(t<.01?'<0.01':t.toFixed(t<10?2:0))+' ms'
function download(data,name) {
  const link=node('a')
  link.href=URL.createObjectURL(new Blob([JSON.stringify(data,null,2)],{type:'application/json'}))
  link.download=name+'.json'
  link.click()
  setTimeout(()=>URL.revokeObjectURL(link.href),1000)
}
async function loadJson(path) {
  const res=await fetch(path)
  if(!res.ok)throw Error('Could not load '+path)
  return res.json()
}
const storage=(()=>{try{return window.localStorage}catch{return null}})()
const book=new ReviewBook(storage)
const labels={pending:'Needs review',request:'Evidence requested',approve:'Approved in simulation',reject:'Rejected in simulation'}
let examples=[], current=null, controller=null, lastInput=null, loading=false, selected=0
const sampleMap=new Map()

function tab(name) {
  if(name==='case'&&!lastInput&&sampleMap.size)return inspect('Q021')
  if(name==='batch')history.replaceState(null,'','#batch')
  else if(location.hash==='#batch')history.replaceState(null,'',current?.sample?'#'+current.sample:location.pathname)
  el('batch').hidden=name!=='batch'
  for(const btn of document.querySelectorAll('[data-tab]')) {
    const active=btn.dataset.tab===name
    el(btn.dataset.tab).hidden=!active
    btn.classList.toggle('active',active)
    btn.setAttribute('aria-pressed',active)
  }
  if(name==='queue')showQueue()
  if(name==='bench')showScores()
}
function pane(name) {
  for(const btn of document.querySelectorAll('[data-pane]')) {
    const active=btn.dataset.pane===name
    el(btn.dataset.pane).hidden=!active
    btn.classList.toggle('active',active)
    btn.setAttribute('aria-pressed',active)
  }
  el('bottom').hidden=name==='decision'
  if(name==='decision')showHistory()
}
for(const btn of document.querySelectorAll('[data-tab]')) btn.onclick=()=>tab(btn.dataset.tab)
for(const btn of document.querySelectorAll('[data-pane]')) btn.onclick=()=>pane(btn.dataset.pane)

function message(text,working=false) {
  el('work').hidden=true
  const box=el('notice')
  box.hidden=false
  box.classList.toggle('working',working)
  box.replaceChildren(node('span',text))
  if(working)box.append(button('Cancel',()=>controller?.abort()))
}

let batch=[], batchController=null
const batchHold=()=>batchController?'Batch checks in progress.':batch.find(r=>r.hash===current?.hash)?.hold

async function readPacket(input,signal,trace,onProgress) {
  const sample=typeof input==='string'?input:null
  let file=input
  if(sample) {
    if(!sampleMap.has(sample))throw Error('Invalid packet')
    file=await trace.measure('example.fetch',async()=>{
      const res=await fetch('packets/'+sample+'.pdf',{signal})
      if(!res.ok)throw Error('Example unavailable')
      return res.blob()
    })
  }
  return analyze(file,{sample,expected:sampleMap.get(sample)?.sha256,signal,trace,onProgress})
}

function updateBatch(busy) {
  for(const id of ['choose-batch','example-batch'])el(id).disabled=busy
  el('batch-export').disabled=busy||!batch.length
  el('open-batch').textContent=batch.length||busy?'Back to batch':'Check a batch'
  if(current)drawRun()
}

async function checkBatch(inputs) {
  const status=el('batch-summary'), list=el('matches')
  if(inputs.length<2||inputs.length>10){
    status.textContent='Choose 2 to 10 files. Existing results are unchanged.'
    return
  }
  batchController=new AbortController()
  const {signal}=batchController
  batch=[]
  list.hidden=true
  list.replaceChildren()
  updateBatch(true)
  const rows=[]
  for(const input of inputs){
    const name=typeof input==='string'?input+'.pdf':input.name
    status.textContent='Reading '+(rows.length+1)+' of '+inputs.length+'…'
    try {
      rows.push({input,name,...summarize(await readPacket(input,signal,new RunTrace()))})
    } catch {
      if(signal.aborted)return
      rows.push({input,name,issues:[],decision:'unreadable'})
    }
    if(signal.aborted)return
  }
  batch=reconcile(rows)
  batchController=null
  for(const row of batch){
    const line=node('div'), info=node('div'), finding=node('div','','finding')
    info.append(node('strong',row.invoice||row.name),node('small',[row.supplier,row.invoice&&row.name].filter(Boolean).join(' · ')))
    const title=row.matches.length?'Duplicate · rows '+[row.row,...row.matches].sort((a,b)=>a-b).join(', '):
      row.clear?'Checks passed':!row.hash?'Unreadable':'Needs review'
    finding.append(node('b',title,row.clear?'':'held'),node('small',row.matches.length?'Same supplier and invoice ID. All copies held.':
      row.issues[0]||row.hold||'No match in this batch or the payment ledger.'))
    line.append(node('span',String(row.row).padStart(2,'0'),'label'),info,finding)
    if(row.hash)line.append(button('Inspect →',()=>{inspect(row.input);window.scrollTo(0,0)}))
    list.append(line)
  }
  const clear=batch.filter(r=>r.clear).length
  status.textContent=clear+' passed · '+(batch.length-clear)+' held · '+batch.filter(r=>r.matches.length).length+' duplicate rows'
  list.hidden=false
  updateBatch(false)
}
const exampleBatch=()=>checkBatch(['Q022','Q021','Q023','Q022','Q027','Q028'])
function openBatch(){
  tab('batch')
  if(!batch.length&&!batchController)exampleBatch()
}
el('open-batch').onclick=openBatch
el('example-batch').onclick=exampleBatch
el('choose-batch').onclick=()=>el('batch-files').click()
el('batch-files').onchange=e=>{
  const files=Array.from(e.target.files)
  e.target.value=''
  if(files.length)checkBatch(files)
}
el('batch-export').onclick=()=>download(batch.map(({input,...facts})=>facts),'batch-findings')
el('end-batch').onclick=()=>{
  batchController?.abort()
  batchController=null
  batch=[]
  el('matches').replaceChildren()
  updateBatch(false)
  tab('case')
}

async function inspect(input) {
  controller?.abort()
  controller=new AbortController()
  const {signal}=controller
  lastInput=input
  tab('case')
  loading=true
  current=null
  el('review-form').reset()
  el('again').disabled=true
  const sample=typeof input==='string'?input:null
  el('samples').value=sample??''
  const trace=new RunTrace()
  message('Reading PDF in this browser…',true)
  try {
    const run=await readPacket(input,signal,trace,e=>{
      if(!signal.aborted)el('notice').firstChild.textContent=e.message || 'Analyzing page '+e.page+'…'
    })
    if(signal.aborted)return
    current=run
    book.record(run,'pending')
    drawRun()
    refreshCount()
    if(!el('batch').hidden)return
    if(sample)history.replaceState(null,'','#'+sample)
    else history.replaceState(null,'',location.pathname)
  } catch(e) {
    if(signal!==controller.signal)return
    if(!trace.end)trace.finish(signal.aborted?'cancelled':'error')
    message(signal.aborted?'Analysis cancelled.':sample?'Could not process this example. Reload the page and try again.':
      'Could not read this file. Use a supported, unencrypted PDF under 12 MB. No decision was made.')
    el('notice').append(button('Export trace',()=>download(trace.export(),'run-'+trace.traceId)))
    if(sample&&!signal.aborted)console.error(e)
  } finally {
    if(signal===controller.signal){loading=false;el('again').disabled=false}
  }
}

function showPage(number,citation=null) {
  const page=current.pages.find(p=>p.page===number)
  if(!page)return
  el('pages').value=number
  el('page-image').src='data:image/png;base64,'+page.png
  el('page-image').alt=[page.title,...Object.entries(page.fields).map(([k,v])=>k+' '+v)].join(', ')
  el('back').disabled=number===1
  el('forward').disabled=number===current.pages.length
  const mark=el('mark')
  mark.hidden=!citation?.box
  if(!mark.hidden){
    const [x,y,x2,y2]=citation.box
    Object.assign(mark.style,{left:Math.max(0,100*x/page.width-1)+'%',top:Math.max(0,100*y/page.height-1)+'%',
      width:Math.min(100,100*(x2-x)/page.width+2)+'%',height:Math.min(100,100*(y2-y)/page.height+2)+'%'})
  }
  for(const b of document.querySelectorAll('.refs button')) {
    b.classList.toggle('picked',b.cite===citation)
    b.setAttribute('aria-pressed',b.cite===citation)
  }
}

function showChecks() {
  el('checks').replaceChildren()
  current.result.checks.forEach((check,index)=>{
    const box=node('div','', 'check'+(index===selected?' chosen':'')+(check.passed?'':' failed'))
    const head=button('',()=>{
      selected=index
      showChecks()
      el('checks').children[index].firstChild.focus({preventScroll:true})
    })
    head.setAttribute('aria-expanded',index===selected)
    const label=node('span')
    label.append(node('span',check.title,'key'),node('span',check.note,'note'))
    head.append(node('span',check.passed?'✓':'!','tick'),label,node('span',check.page?'p. '+check.page:'Missing','mini'))
    box.append(head)
    if(index===selected&&check.evidence?.length) {
      const refs=node('div','','refs')
      for(const cite of check.evidence) {
        const b=button('p. '+cite.page+' · '+cite.field+(cite.source==='ocr'?' · OCR '+Math.floor(cite.confidence)+'%':''),()=>{
          showPage(cite.page,cite)
          if(matchMedia('(max-width:860px)').matches)document.querySelector('.source').scrollIntoView({block:'start'})
        })
        b.cite=cite
        b.title=cite.value
        refs.append(b)
      }
      box.append(refs)
    }
    el('checks').append(box)
  })
  const cite=current.result.checks[selected]?.evidence?.[0]
  showPage(cite?.page||1,cite)
}

function showTrace() {
  const t=el('trace'),{result,trace}=current
  t.replaceChildren(node('h3','Tool execution'),node('p','The local router orders tools using patterns from 20 development packets. Every required check still runs.'))
  const render=(title,duration,detail)=>{
    const row=node('div','','row'), item=node('div','','step')
    item.append(node('strong',title),node('small',detail))
    row.append(item,node('code',ms(duration)))
    t.append(row)
  }
  for(const span of trace.spans.filter(s=>s.name.startsWith('pdf.'))) {
    render(cleanName(span.name.slice(4)),(Number(BigInt(span.endTimeUnixNano)-BigInt(span.startTimeUnixNano))/1e6),
      span.name==='pdf.ocr'?'English recognition within extraction':'Local PDF processing')
  }
  for(const event of result.trace)render(cleanName(event.tool),event.ms,event.summary)
  t.append(button('Export OTLP trace',()=>download(trace.export(),'run-'+trace.traceId)),
    node('p','Trace exports include timings and tool status. Document text and notes are excluded.'))
}

function drawRun() {
  el('notice').hidden=true
  el('work').hidden=false
  const {sample,pages,result,trace}=current
  const failed=result.checks.findIndex(c=>!c.passed)
  const review=result.decision==='review'
  el('origin').textContent=sample?'Sample '+sample:'Local file'
  el('verdict').textContent=review?'Needs human review':'Checks passed'
  el('verdict').classList.toggle('warn',review)
  el('reason').textContent=failed>=0?result.checks[failed].note:'The total, effective policy and payment record support this invoice.'
  const hold=batchHold()
  el('action').querySelector('[value=approve]').disabled=!!hold
  if(hold){
    if(el('action').value==='approve')el('action').value=''
    el('verdict').textContent='Batch hold'
    el('verdict').classList.add('warn')
    el('reason').textContent=hold
  }
  const ocr=pages.reduce((n,p)=>n+(p.ocr?.length||0),0)
  const stats=[pages.length+' pages',ms(trace.ms),ocr?ocr+' OCR fields':'PDF text','$0 API cost']
  el('stats').replaceChildren(...stats.map(t=>node('span',t)))
  el('pages').replaceChildren(...pages.map(p=>new Option(p.page+' / '+(p.title||'Document page'),p.page)))
  selected=failed>=0?failed:Math.max(0,result.checks.findIndex(c=>c.title.toLowerCase().includes('limit')))
  if(hold)selected=Math.max(0,result.checks.findIndex(c=>c.title==='Invoice identity'))
  showChecks()
  showTrace()
  showHistory()
  pane('checks')
}

function showHistory() {
  const events=book.list().filter(r=>r.hash===current.hash&&r.sample===current.sample)
  el('review-status').textContent=events.length?labels[events[0].action]:'No reviewer decision'
  el('review').textContent=events.some(e=>e.action!=='pending')?'Review history →':'Review case →'
  el('retention').textContent=current.sample&&book.storage?'Saved in this browser for this example. Use synthetic notes only.':'Private to this tab. Export the log before closing.'
  el('history').replaceChildren()
  for(const event of events){
    const box=node('div')
    box.append(node('strong',labels[event.action]),node('p',event.note),node('small',new Date(event.at).toLocaleString()))
    el('history').append(box)
  }
}

function latestRecords() {
  const unique=new Map()
  for (const r of book.list()) {
    const key=(r.sample||'local')+r.hash
    if(!unique.has(key))unique.set(key,r)
  }
  return [...unique.values()]
}
const needsAction=r=>['pending','request'].includes(r.action)
function refreshCount() {
  el('queue-count').textContent=latestRecords().filter(needsAction).length
  if(!el('queue').hidden)showQueue()
}
function showQueue() {
  const records=latestRecords().sort((a,b)=>Number(needsAction(b))-Number(needsAction(a)))
  el('records').replaceChildren()
  if(!records.length)el('records').append(node('p','No cases waiting. Flagged runs will appear here.'))
  for (const r of records){
    const row=node('div','','row'), info=node('div')
    info.append(node('strong',r.sample?r.sample+' · '+(sampleMap.get(r.sample)?.scenario||'Example'):'Local PDF · '+r.hash.slice(0,10)),
      node('p',labels[r.action]+' · '+new Date(r.at).toLocaleString()+' · Agent recommended '+r.recommendation))
    const open=current?.hash===r.hash&&current.sample===r.sample
    row.append(info,button(open?'View case':r.sample?'Reopen case':'Reselect PDF',()=>{
      if(open){tab('case');pane('decision')}
      else if(r.sample)inspect(r.sample)
      else el('file').click()
    }))
    el('records').append(row)
  }
  el('storage').textContent=book.storage?'Example decisions stay in this browser. Private PDF records stay in this tab. Reselect the same file to restore its history.':'Storage unavailable. History lasts only in this tab.'
  el('export').disabled=el('clear').disabled=!records.length
}

async function showScores(){
  const box=el('scores')
  box.textContent='Loading benchmark results…'
  try {
    const [base,model,live]=await Promise.all([loadJson('results.json'),loadJson('model_eval/results.json'),loadJson('browser-results.json')])
    const table=node('table')
    function line(values,header=false,cls=''){
      const row=node('tr','',cls)
      for (const v of values) row.append(node(header?'th':'td',v))
      table.append(row)
    }
    line(['Method','Correct / 40','Unsupported / 24','Extra reviews / 16','p95','Invalid outputs'],true)
    const measured=(name,r,cls='')=>line([name,r.correct,r.unsupported,r.unnecessary,ms(r.p95_ms),'N/A'],false,cls)
    measured('Live agent + OCR',live.summary,'live')
    measured('FAISS + rules',base.summary.checked)
    measured('Nearest policy',base.summary.baseline)
    for(const m of Object.values(model.models)){
      const r=m.summary
      line([m.repository.split('/').pop(),r.correct_effective_decisions,r.unsupported_approvals,r.unnecessary_reviews,ms(r.p95_latency_ms),r.invalid_outputs+r.errors])
    }
    line(['Always review',24,0,16,'N/A','N/A'])
    box.replaceChildren(table,node('p','Correct counts include fallback reviews. A model with no valid responses gets the same outcome as always requesting review.','footnote'))
  } catch {box.textContent='Benchmark results could not be loaded. Check the connection and try again.'}
}

el('file').onchange=e=>{
  const file=e.target.files[0]
  e.target.value=''
  if(file)inspect(file)
}
el('open').onclick=()=>el('file').click()
el('again').onclick=()=>{if(lastInput&&!loading)inspect(lastInput)}
el('scan').onclick=()=>inspect('Q026')
el('samples').onchange=e=>{if(e.target.value)inspect(e.target.value)}
function step(n){
  const i=examples.findIndex(c=>c.id===el('samples').value)
  if(examples.length)inspect(examples[(i+n+examples.length)%examples.length].id)
}
el('prev').onclick=()=>step(-1)
el('next').onclick=()=>step(1)
el('pages').onchange=e=>showPage(+e.target.value)
el('back').onclick=()=>showPage(+el('pages').value-1)
el('forward').onclick=()=>showPage(+el('pages').value+1)
el('zoom').onclick=()=>{
  const copy=el('paper').cloneNode(true)
  for(const n of [copy,...copy.querySelectorAll('[id]')])n.removeAttribute('id')
  el('zoom-view').replaceChildren(copy)
  el('large').showModal()
}
el('close').onclick=()=>el('large').close()
el('review').onclick=()=>pane('decision')
el('review-form').onsubmit=e=>{
  e.preventDefault()
  if(batchHold()&&el('action').value==='approve')return
  if(!el('note').value.trim()){el('note').focus();return}
  book.record(current,el('action').value,el('note').value)
  e.target.reset()
  showHistory()
  refreshCount()
}
el('export').onclick=()=>download(book.list().reverse(),'invoice-review-log')
el('clear').onclick=()=>{
  if(!confirm('Clear the review log in this browser, including all example decisions?'))return
  book.clear()
  refreshCount()
  if(current)showHistory()
}
window.addEventListener('storage',()=>{refreshCount();if(current)showHistory()})
async function init() {
  examples=(await loadJson('packets/cases.json')).filter(c=>c.split==='test')
  const personal=new Option('Local file','')
  personal.disabled=true
  el('samples').add(personal)
  for(const c of examples) {
    sampleMap.set(c.id,c)
    el('samples').add(new Option(c.id+' · '+c.scenario,c.id))
  }
  refreshCount()
  if(!lastInput){
    const target=location.hash.slice(1)
    if(target==='batch')openBatch()
    else inspect(sampleMap.has(target)?target:'Q021')
  }
}
init().catch(()=>message('Examples unavailable. Open a PDF to start a local run.'))
