import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {spawnSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import test from 'node:test';
import {TaskListStore, replay} from './index.mjs';

const row = (id, title, archived = true) => ({id, title, archived, updatedAt:42});
const example = JSON.parse(readFileSync(new URL('./example.json',import.meta.url),'utf8'));
const cli = fileURLToPath(new URL('./cli.mjs', import.meta.url));
const ids = rows => rows.map(r => r.id);

test('naive control restores a removed row; guarded archive, search and detail responses do not', () => {
  const old = row('x','old');
  const naive = new Map([[old.id,old]]);
  naive.delete('x');
  for (const r of [old]) naive.set(r.id,r);
  assert.equal(naive.get('x').title,'old');

  const {final,checkpoints} = replay(example);
  assert.deepEqual(ids(checkpoints[0].archived), ['two']);
  assert.deepEqual(checkpoints[0].active, []);
  assert.deepEqual(final.active,[row('one','Recreated row',false)]);
  assert.deepEqual(final.archived,[row('two','Normal row')]);
});

test('all arrival orders keep the newest requested payload for the shared row', () => {
  const permutations = [[0,1,2],[0,2,1],[1,0,2],[1,2,0],[2,0,1],[2,1,0]];
  for (const order of permutations) {
    const s=new TaskListStore();
    const tokens=[s.begin({kind:'archive'}),s.begin({kind:'search'}),s.begin({kind:'detail',id:'x'})];
    for (const i of order) s.complete(tokens[i],[row('x','v'+i)]);
    assert.deepEqual(s.snapshot().archived,[row('x','v2')]);
  }
});

test('active full replaces only old active membership and ignores an older full reply', () => {
  const s=new TaskListStore();
  s.upsert(row('a','old',false));
  s.upsert(row('z','archived'));
  const old=s.begin({kind:'active'}), fresh=s.begin({kind:'active'});
  s.upsert(row('b','live',false));
  s.complete(fresh,[row('c','fresh',false)]);
  assert.equal(s.complete(old,[row('d','stale',false)]),false);
  assert.deepEqual(ids(s.snapshot().active),['b','c']);
  assert.deepEqual(ids(s.snapshot().archived),['z']);
});

test('partial absence is not a deletion; full active absence blocks obsolete payloads', () => {
  const s=new TaskListStore();
  s.upsert(row('known','active',false));
  const stale=s.begin({kind:'search'});
  s.complete(s.begin({kind:'active'}),[]);
  s.complete(stale,[row('known','old archive'),row('unseen','old active',false),row('other','legitimate archive')]);
  s.complete(s.begin({kind:'detail',id:'other'}),[]);
  s.complete(s.begin({kind:'archive'}),[]);
  assert.deepEqual(s.snapshot(),{active:[],archived:[row('other','legitimate archive')]});
});

test('deletion has no clock timeout; explicit live recreation survives old responses', () => {
  const s=new TaskListStore(), veryOld=s.begin({kind:'detail',id:'x'});
  s.remove('x');
  for (let i=0;i<5000;i++) s.upsert(row('neighbor',String(i)));
  const afterDeletion=s.begin({kind:'archive'});
  s.complete(afterDeletion,[row('x','retained by stale source')]);
  assert.deepEqual(ids(s.snapshot().archived),['neighbor']);
  s.upsert(row('x','recreated',false));
  s.complete(veryOld,[row('x','old')]);
  assert.deepEqual(s.snapshot().active,[row('x','recreated',false)]);
});

test('cancel and failure close a request; other requests still complete', () => {
  const s=new TaskListStore();
  for (const method of ['cancel','fail']) {
    const t=s.begin({kind:'search'});
    assert.equal(s[method](t),true);
    assert.equal(s.complete(t,[row('x','late')]),false);
  }
  const t=s.begin({kind:'search'});
  assert.equal(s.complete(t,[row('ok','normal')]),true);
  assert.equal(s.complete(t,[]),false);
  assert.deepEqual(ids(s.snapshot().archived),['ok']);
});

test('validation is all-or-nothing and a rejected response may be corrected', () => {
  const s=new TaskListStore();
  s.upsert(row('old','kept',false));
  const t=s.begin({kind:'active'});
  const newest=row('new','valid',false);
  assert.throws(()=>s.complete(t,[newest,row('wrong','archived')]));
  assert.deepEqual(ids(s.snapshot().active),['old']);
  assert.throws(()=>s.complete(t,[newest,{...newest,title:'different'}]));
  assert.deepEqual(ids(s.snapshot().active),['old']);
  s.complete(t,[newest,{title:newest.title,archived:false,updatedAt:42,id:'new'}]);
  assert.deepEqual(s.snapshot().active,[newest]);
  assert.throws(()=>s.complete(s.begin({kind:'detail',id:'new'}),[row('other','wrong')]));
});

test('validated objects are independent; invalid live payloads do not change state', () => {
  const s=new TaskListStore();
  const nested={...row('x','v'),labels:['one']};
  s.upsert(nested); nested.labels.push('changed');
  s.snapshot().archived[0].labels.push('changed');
  assert.deepEqual(s.snapshot().archived[0].labels,['one']);
  assert.throws(()=>s.upsert({...row('x','bad'),labels:undefined}));
  assert.throws(()=>s.remove(' '));
  assert.equal(s.snapshot().archived[0].title,'v');
});

test('CLI emits final state and checkpoints, or an input error without a partial trace', () => {
  const run=(args,input)=>spawnSync(process.execPath,[cli,...args],{input,encoding:'utf8'});
  const fromStdin=run(['-'],JSON.stringify(example));
  const fromFile=run([fileURLToPath(new URL('./example.json',import.meta.url))]);
  assert.equal(fromStdin.status,0);
  assert.equal(fromFile.stdout,fromStdin.stdout);
  assert.deepEqual(JSON.parse(fromFile.stdout),replay(example));
  for (const input of ['not JSON',JSON.stringify({events:[...example.events,{op:'cancel',key:'unknown'}]}),
                       JSON.stringify({events:[{op:'begin',kind:'archive',key:'a'},{op:'begin',kind:'archive',key:'a'}]})]) {
    const r=run([],input); assert.equal(r.status,2); assert.equal(r.stdout,'');
  }
});
