import {supplier,invoiceId} from './agent.js'

// Keep the cross-document index small. Page images never enter the report.
export function summarize({hash,result}) {
  const evidence=result.checks.find(c=>c.title==='Invoice identity')?.evidence??[]
  const field=name=>evidence.find(e=>e.field===name)?.value
  return {
    hash,supplier:field('Supplier'),invoice:field('Invoice ID'),
    decision:result.decision,issues:result.checks.filter(c=>!c.passed).map(c=>c.note)
  }
}

function key(row) {
  const name=supplier(row.supplier), id=invoiceId(row.invoice)
  return name&&id?JSON.stringify([name,id]):null
}

export function reconcile(rows) {
  const incomplete=rows.some(row=>!key(row))
  return rows.map((row,i)=>{
    const matches=[]
    rows.forEach((other,j)=>{
      if(i!==j && ((key(row)&&key(row)===key(other)) || (row.hash&&row.hash===other.hash)))matches.push(j+1)
    })
    const hold=matches.length?'Duplicate invoice in rows '+[i+1,...matches].sort((a,b)=>a-b).join(', ')+'. Compare the supplier and invoice ID before releasing either copy.':
      !row.hash?'Could not read PDF. Replace this file and retry.':
      incomplete?'Incomplete batch. Resolve missing invoice identities and retry.':''
    return {...row,row:i+1,matches,hold,clear:!hold&&row.decision==='approve'}
  })
}
