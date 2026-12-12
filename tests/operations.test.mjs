import test from 'node:test'
import assert from 'node:assert/strict'
import {readFile} from 'node:fs/promises'
import {ReviewBook} from '../web/reviews.js'
import {RunTrace} from '../web/trace.js'
import {plan} from '../web/router.js'
import {runAgent} from '../web/agent.js'

class Storage extends Map {
  get length(){return this.size}
  key(i){return [...this.keys()][i]}
  getItem(key){return this.get(key)}
  setItem(key,item){this.set(key,item)}
  removeItem(key){this.delete(key)}
}
const run={hash:'f'.repeat(64),sample:'Q021',trace:{traceId:'a'.repeat(32)},result:{decision:'review'}}
test('a re-run preserves a human decision and a reviewer can append a correction',()=>{
  const storage=new Storage()
  const book=new ReviewBook(storage)
  book.record(run,'pending')
  book.record(run,'reject','Ledger lists this number')
  book.record(run,'pending')
  assert.equal(new ReviewBook(storage).list().length,2)
  assert.throws(()=>book.record(run,'approve','  '))
  book.record(run,'request','Request proof that the entry was reversed')
  assert.deepEqual(book.list().map(e=>e.action),['request','reject','pending'])
  assert.equal(run.result.decision,'review')
  storage.set('other-app','unrelated')
  book.clear()
  assert.equal(book.list().length,0)
  assert.equal(storage.size,1)
})

test('private notes never enter persistent storage, even for a local copy of a sample',()=>{
  const storage=new Storage()
  const book=new ReviewBook(storage)
  book.record(run,'pending')
  const local={...run,sample:null}
  book.record(local,'pending')
  book.record(local,'reject','Private customer')
  assert.equal(book.list().length,3)
  assert.equal(storage.size,1)
  assert.equal(new ReviewBook(storage).list()[0].action,'pending')
  storage.set('invoice-lab-v2:broken','{}')
  storage.set('invoice-lab-v2:oops','not JSON')
  assert.equal(new ReviewBook(storage).list().length,1)
})

test('OTLP spans retain tool outcomes but exclude private values and arbitrary labels', async()=>{
  const t=new RunTrace()
  await t.measure('agent.run',parent=>{
    for (const status of ['review','incomplete','ok','error']) {
      t.step({tool:'verify_amount',ms:0,status,plan:'model',summary:'secret amount',note:'private'},parent)
    }
    t.step({tool:'private supplier',ms:0,plan:'secret',status:'secret'},parent)
  })
  t.finish('review')
  const exported=t.export()
  assert.doesNotMatch(JSON.stringify(exported),/secret|private|supplier/)
  const [root,agent,...steps]=exported.resourceSpans[0].scopeSpans[0].spans
  assert.equal(root.traceId.length,32)
  assert.equal(root.spanId,agent.parentSpanId)
  assert.deepEqual(steps.slice(0,4).map(s=>s.status.code),[0,0,1,2])
  assert.deepEqual(steps.slice(0,4).map(s=>s.attributes[0].value.stringValue),['review','incomplete','ok','error'])
  for(const step of steps) {
    assert.equal(step.parentSpanId,agent.spanId)
    assert.ok(BigInt(step.endTimeUnixNano)<=BigInt(root.endTimeUnixNano))
  }
})

test('learned routing only orders tools. The evidence still determines each decision',async()=>{
  const {cases}=JSON.parse(await readFile(new URL('../results.json',import.meta.url)))
  const orders=new Set()
  for(const c of cases){
    const routed=await runAgent(c.pages,{planner:plan})
    const fixed=await runAgent(c.pages)
    assert.deepEqual(routed.checks,fixed.checks)
    assert.equal(routed.decision,fixed.decision)
    assert.ok(!routed.trace.some(t=>t.tool==='planner_fallback'))
    orders.add(routed.trace.filter(t=>t.tool==='planner').map(t=>t.selected).join('/'))
  }
  assert.ok(orders.size>1)
})

test('published model counts agree with case-level outcomes',async()=>{
  const {models}=JSON.parse(await readFile(new URL('../model_eval/results.json',import.meta.url)))
  const gold=JSON.parse(await readFile(new URL('../packets/cases.json',import.meta.url))).filter(c=>c.split==='test')
  for(const {cases,summary} of Object.values(models)){
    assert.deepEqual(cases.map(c=>[c.id,c.gold]),gold.map(c=>[c.id,c.gold]))
    assert.equal(cases.filter(c=>c.effective_decision===c.gold).length,summary.correct_effective_decisions)
    assert.equal(cases.filter(c=>c.status==='ok').length,summary.valid_proposals)
    assert.ok(cases.filter(c=>c.status!=='ok').every(c=>c.effective_decision==='review'))
  }
})
