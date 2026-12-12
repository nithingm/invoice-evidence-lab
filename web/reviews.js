// Persist only references to synthetic public cases. Private PDFs and notes live in this tab.
const prefix='invoice-lab-v2:'
const actions = new Set(['approve','reject','request'])
export class ReviewBook {
  constructor(storage) {
    this.memory = new Map()
    this.storage = storage
  }
  list() {
    const entries = new Map(this.memory)
    try {
      for(let i=0;i<this.storage.length;i++) {
        const k=this.storage.key(i)
        if(!k?.startsWith(prefix)) continue
        try {
          const r=JSON.parse(this.storage.getItem(k))
          if(r && k===prefix+r.id && /^[a-f0-9-]{36}$/.test(r.id) &&
             /^Q0(?:[2-5]\d|60)$/.test(r.sample) && r.sample!=='Q020' && /^[0-9a-f]{64}$/.test(r.hash) &&
             ['approve','review'].includes(r.recommendation) &&
             /^[0-9a-f]{32}$/.test(r.run) && (r.action==='pending'||actions.has(r.action)) &&
             typeof r.note==='string' && r.note.length<=500 && Number.isFinite(r.at)) entries.set(r.id,r)
        } catch { /* Bad entries cannot block new decisions. */ }
      }
    } catch { this.storage=null }
    return [...entries.values()].sort((a,b)=>b.at-a.at)
  }
  latest(hash,sample) {return this.list().find(r=>r.hash===hash&&r.sample===sample)}
  record(run, action, note='') {
    if (!run?.result || !run.hash) throw Error('Select a completed run')
    if(action==='pending') {
      if(run.result.decision!=='review'||this.latest(run.hash,run.sample)?.recommendation==='review') return
    } else if(!actions.has(action)||!note.trim()||note.length>500) throw Error('Add a reason for the decision')
    const event={id:crypto.randomUUID(),hash:run.hash,sample:run.sample,run:run.trace.traceId,
      recommendation:run.result.decision,action,note:note.trim(),
      at:Math.max(Date.now(),(this.latest(run.hash,run.sample)?.at||0)+1)}
    if(run.sample && this.storage) {
      try {this.storage.setItem(prefix+event.id,JSON.stringify(event));return event}
      catch {this.storage=null}
    }
    this.memory.set(event.id,event)
    return event
  }
  clear() {
    const keys=this.list().map(e=>prefix+e.id)
    if(this.storage) for(const k of keys) this.storage.removeItem(k)
    this.memory.clear()
  }
}
