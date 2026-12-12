import test from 'node:test'
import assert from 'node:assert/strict'
import {reconcile} from '../web/batch.js'

const bill={supplier:'A B',invoice:'inv-1',hash:'a',decision:'approve'}
test('a reissued PDF matches by identity, with no cross-supplier collision',()=>{
  const rows=reconcile([bill,{...bill,hash:'b',invoice:'INV-1',supplier:'a  b'},{...bill,hash:'c',supplier:'B'}])
  assert.deepEqual(rows.map(r=>r.matches),[[2],[1],[]])
  assert.deepEqual(rows.map(r=>r.clear),[false,false,true])
})
test('incomplete identities block clearance without manufacturing matches',()=>{
  assert.deepEqual(reconcile([bill,{},{}]).map(r=>[r.clear,r.matches]),[[false,[]],[false,[]],[false,[]]])
  assert.equal(reconcile([bill,{...bill,hash:'b',invoice:''}])[0].clear,false)
})
