// OTLP JSON, offline by design. Never export PDF text, filenames, digests or reviewer notes.
const tools = new Set(['observe_packet','find_policy','find_payments','recover_fields','inspect_all_pages',
  'verify_policy','verify_amount','verify_payment','verify_evidence','planner','planner_fallback'])
const id = size => Array.from(crypto.getRandomValues(new Uint8Array(size)), n=>n.toString(16).padStart(2,'0')).join('')
const attribute = (key,value) => ({key,value:{stringValue:String(value)}})
const at = t => String(BigInt(Math.floor(performance.timeOrigin))*1000000n + BigInt(Math.round(t*1e6)))

export class RunTrace {
  constructor() {
    this.traceId = id(16)
    this.spanId = id(8)
    this.start = performance.now()
    this.spans = []
  }
  span(name, start, end, parentSpanId, failed=false) {
    const child = {traceId:this.traceId,spanId:id(8),parentSpanId,name,kind:1,
      startTimeUnixNano:at(start),endTimeUnixNano:at(end),status:{code:failed ? 2 : 1}}
    this.spans.push(child)
    return child
  }
  async measure(name, fn) {
    const begin = performance.now()
    const entry = this.span(name,begin,begin,this.spanId)
    try {return await fn(entry.spanId)}
    catch (e) {entry.status.code=2; throw e}
    finally {entry.endTimeUnixNano=at(performance.now())}
  }
  step(event,parent) {
    const end = performance.now()
    const duration = Number.isFinite(event.ms) && event.ms >= 0 ? event.ms : 0
    const name = tools.has(event.tool) ? event.tool : 'other'
    const item=this.span('agent.'+name, Math.max(this.start,end-duration),end,parent,
      event.status==='error' || name==='planner_fallback')
    const status = ['ok','review','incomplete','error'].includes(event.status) ? event.status : 'unknown'
    item.attributes=[attribute('agent.outcome',status)]
    if (['review','incomplete'].includes(status) && item.status.code===1) item.status.code=0
    if (['model','local'].includes(event.plan)) item.attributes.push(attribute('planner',event.plan))
  }
  finish(status) {
    this.end = performance.now()
    this.outcome = ['approve','review','cancelled','error'].includes(status) ? status : 'error'
    this.ms = this.end - this.start
  }
  export() {
    if (!this.end) throw Error('Trace still active')
    const root = {traceId:this.traceId,spanId:this.spanId,kind:1,name:'invoice.analyze',
      startTimeUnixNano:at(this.start),endTimeUnixNano:at(this.end),
      attributes:[attribute('invoice.outcome',this.outcome), attribute('inference.external_cost_usd','0')],
      status:{code:this.outcome==='error'?2:this.outcome==='approve'?1:0}}
    return {resourceSpans:[{resource:{attributes:[attribute('service.name','invoice-evidence-lab')]},
      scopeSpans:[{scope:{name:'web.pipeline',version:'2.0'},spans:[root,...this.spans]}]}]}
  }
}
