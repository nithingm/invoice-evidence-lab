import {runAgent} from './agent.js'
import {plan} from './router.js'
import {RunTrace} from './trace.js'

export async function digest(data) {
  const bytes=await crypto.subtle.digest('SHA-256',data)
  return Array.from(new Uint8Array(bytes),n=>n.toString(16).padStart(2,'0')).join('')
}

export async function analyze(input,{sample=null,expected=null,signal,onProgress,trace=new RunTrace()}={}) {
  try {
    const bytes=await trace.measure('pdf.read',async()=>{
      if(input.size>12*1024*1024) throw Error('File too large')
      return new Uint8Array(await input.arrayBuffer())
    })
    signal?.throwIfAborted()
    const hash=await trace.measure('pdf.hash',()=>digest(bytes))
    if(expected && hash!==expected) throw Error('Example checksum mismatch')
    const {extractPdf}=await trace.measure('pdf.load_engine',()=>import('./extract.js'))
    let ocrStarted
    const {pages}=await trace.measure('pdf.extract',parent=>extractPdf(bytes,{signal,onProgress:event=>{
      if(/ocr/i.test(event.phase)&&ocrStarted==null) ocrStarted=performance.now()
      if(ocrStarted!=null&&!/ocr/i.test(event.phase)) {
        trace.span('pdf.ocr',ocrStarted,performance.now(),parent)
        ocrStarted=null
      }
      onProgress?.(event)
    }}).finally(()=>{
      if(ocrStarted!=null) trace.span('pdf.ocr',ocrStarted,performance.now(),parent)
    }))
    signal?.throwIfAborted()
    const result=await trace.measure('agent.run',parent=>runAgent(pages,{
      signal,planner:plan,onStep:event=>trace.step(event,parent)
    }))
    trace.finish(result.decision)
    return {sample,hash,pages,result,trace}
  } catch (error) {
    trace.finish(signal?.aborted?'cancelled':'error')
    throw error
  }
}
