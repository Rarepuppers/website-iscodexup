import test from 'node:test';
import assert from 'node:assert/strict';
import worker,{tick,recoveryEmailHtml} from './src/worker.js';
test('scoped recovery, confirmation, duplicate suppression, ambiguous delivery and QA isolation', async t=>{
  let saved, feed, now=1800000000000,fail=false;
  const sent=[];
  const env={STATE:{get:async()=>saved,put:async(k,v)=>{saved=v}},STATUS_URL:'https://example.test',COMPONENT_INCLUDE:'A,B',PRODUCT:'Codex',BREVO_LIST_ID:'10',QA_LIST_ID:'16',ADMIN_KEY:'mock',SITE_URL:'https://example.test',NOTIFY_COOLDOWN_MINUTES:'180'};
  t.mock.method(Date,'now',()=>now);
  t.mock.method(globalThis,'fetch',async (url,opt)=>{
    if(url===env.STATUS_URL) return Response.json(feed);
    if(url.endsWith('sendNow')) return new Response(null,{status:fail?500:204});
    const body=JSON.parse(opt.body);
    assert.match(body.htmlContent,/recovery-header/);
    sent.push(body.recipients.listIds[0]);
    return Response.json({id:sent.length});
  });
  async function poll(status='operational',id='one',minutes=1){
    now+=minutes*60000;
    feed={status:{indicator:'none'},components:[{name:'A',id:'a',status},{name:'B',status:'operational'}],incidents:[{id,components:[{id:'a'}]}]};
    if(status==='missing') feed.components.shift();
    if(status==='cloud') {feed.components[0].status='operational';feed.incidents[0].name='Codex Cloud failure';}
    return (await tick(env)).action;
  }
  await poll('major_outage');await poll();await poll();
  assert.equal(sent.length,0);
  await poll('partial_outage');await poll('operational','one',3);
  assert.equal(await poll('missing'),'feed-error');
  assert.equal(await poll('nonsense'),'feed-error');
  await poll('cloud');await poll();
  assert.equal(sent.length,0);
  await poll();await poll();
  assert.deepEqual(sent,[10]);
  for(const id of ['one','two']){
    await poll('major_outage',id);await poll('operational',id,3);await poll();
  }
  assert.deepEqual(sent,[10,10]);
  fail=true;
  await poll('major_outage','three');await poll('operational','three',3);
  await assert.rejects(poll(),/brevo/i);
  await poll();await poll();
  assert.equal(JSON.parse(saved).delivery,'review');
  assert.deepEqual(sent,[10,10,10]);
  fail=false;
  const url='https://example.test/test-send';
  assert.equal((await worker.fetch(new Request(url),env)).status,401);
  assert.equal((await worker.fetch(new Request(url,{method:'POST',headers:{Authorization:'Bearer mock'}}),env)).status,200);
  assert.deepEqual(sent,[10,10,10,16]);
});

test('recovery email shows observed times without claiming continuous downtime', () => {
  const c = {product:'Codex',siteUrl:'https://example.test'};
  const outageStart = Date.parse('2026-11-24T17:20Z');
  const long = recoveryEmailHtml(c,{outageStart,now:Date.parse('2026-11-30T20:47Z')});
  assert.match(long,/2026-11-24 17:20 UTC<br>All clear 2026-11-30 20:47 UTC/);
  assert.doesNotMatch(long,/147 hours|was down/);
  assert.match(long,/href="{{ unsubscribe }}"/);
  assert.match(long,/View live status/);
  assert.match(recoveryEmailHtml(c,{outageStart,now:outageStart+29*60000}),/29 minutes<br>17:20 to 17:49 UTC/);
  assert.doesNotMatch(recoveryEmailHtml(c),/Observed incident window/);
});
