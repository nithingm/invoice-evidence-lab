import examples from './router-data.js'

// An inverse-distance classifier for ordering tools. It has no authority to skip a check.
const family = {
  verify_amount:'amount',recover_fields:'amount',find_policy:'policy',
  verify_policy:'policy',find_payments:'payment',verify_payment:'payment'
}
export function priorities(o) {
  const x=[o.pageCount,o.policyPageCount,o.ledgerPageCount,Number(Boolean(o.hasOCR || o.imageFieldCount))]
  if(!x.every(Number.isFinite)) throw Error('Router inputs unavailable')
  const score={payment:0,policy:0,amount:0}
  for(const row of examples) {
    const d=x.reduce((sum,v,i)=>sum+(v-row.x[i])**2*[0.2,1,4,4][i],0)
    score[row.target]+=1/(0.1+d)
  }
  return score
}
export function plan({observations:o,available,signal}) {
  signal?.throwIfAborted()
  const scores=priorities(o)
  const score=t=>scores[family[t]] || 0
  return [...available].sort((a,b)=>score(b)-score(a))[0]
}
