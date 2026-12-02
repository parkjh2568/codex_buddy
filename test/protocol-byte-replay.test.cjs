const test=require('node:test'),assert=require('node:assert/strict'),path=require('node:path'),fs=require('node:fs'),os=require('node:os');
const {CodexConnection}=require('../src/codex.cjs');

test('seed 1424521559 replays immutable UTF-8 JSONL bytes through a real child pipe',async t=>{
  const root=fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(),'onggi-byte-replay-'))),bridge=new CodexConnection(),events=[],raw=[],chunks=[],receipts=[];
  // Retain this run's wire corpus, actual reads and child closure, including failures.
  t.diagnostic('retained byte replay: '+root);
  bridge.on('notification',event=>events.push(event));
  const connecting=bridge.connect(path.join(__dirname,'fixtures/byte-replay-codex.cjs'),root),child=bridge.process;
  const closed=new Promise(resolve=>child.once('close',(code,signal)=>resolve({code,signal}))),exited=new Promise(resolve=>child.once('exit',(code,signal)=>resolve({code,signal})));
  child.stderr.on('data',bytes=>receipts.push(Buffer.from(bytes)));
  const decoder=child.stdout._readableState.decoder,decode=decoder.write;
  decoder.write=function(bytes){raw.push(Buffer.from(bytes));return decode.call(this,bytes);};
  child.stdout.on('data',text=>chunks.push(text));
  try{
    await connecting;
    let state=1424521559;
    for(let draw=0;draw<32;draw++){
      const caseId='seed1424521559/draw'+draw,alphabet=['ASCII','한글','🙂🚀','e\u0301','\"\\\n'],itemId=['i','한'.repeat(341)+'x','🙂'.repeat(256),'  '][draw%4];
      state=(Math.imul(state,1664525)+1013904223)>>>0;
      const text=alphabet[state%alphabet.length]+' / '+caseId+' / 한🙂';
      const notification={method:'item/agentMessage/delta',params:{threadId:'owned',turnId:'turn',itemId,delta:text}},result={caseId,text,itemId};
      const wire=Buffer.from('\n \t\n'+JSON.stringify(notification)+'\n'+JSON.stringify({id:draw+2,result})+'\n');
      const cuts=new Set([1,wire.indexOf(Buffer.from('한🙂'))+1]);
      for(let i=0;i<5;i++){state=(Math.imul(state,1664525)+1013904223)>>>0;cuts.add(1+state%(wire.length-1));}
      const ends=[...cuts].sort((a,b)=>a-b).concat(wire.length),parts=ends.map((end,i)=>end-(ends[i-1]??0));
      fs.writeFileSync(path.join(root,'draw-'+draw+'.json'),JSON.stringify({caseId,seed:1424521559,wire:wire.toString('base64'),parts,notification,result}));
      assert.deepEqual(await bridge.request('test/replay',{wire:wire.toString('base64'),parts,pause:draw===0?4:0}),result,caseId);
      assert.deepEqual(events[draw],notification,caseId);
    }
    assert.equal(events.length,32);
  }finally{
    child.stdin.end();
    const exit=await exited,close=await closed;
    fs.writeFileSync(path.join(root,'observation.json'),JSON.stringify({pid:child.pid,exit,close,stdinClosed:child.stdin.closed,stdoutClosed:child.stdout.closed,stderrClosed:child.stderr.closed,rawReadLengths:raw.map(b=>b.length),decodedDataChunks:chunks.length,peerReceipts:Buffer.concat(receipts).toString()},null,2));
    fs.writeFileSync(path.join(root,'actual-stdout.bin'),Buffer.concat(raw));
    assert.deepEqual(close,{code:0,signal:null});assert.deepEqual(exit,close);
    assert.equal(child.stdin.closed&&child.stdout.closed&&child.stderr.closed,true);
  }
  const actual=Buffer.concat(raw),expected=[Buffer.from('{"id":1,"result":{}}\n')];
  for(let draw=0;draw<32;draw++)expected.push(Buffer.from(JSON.parse(fs.readFileSync(path.join(root,'draw-'+draw+'.json'))).wire,'base64'));
  assert.deepEqual(actual,Buffer.concat(expected));
  let offset=0,midCodepointReads=0;
  for(const bytes of raw){offset+=bytes.length;if(offset<actual.length&&(actual[offset]&0xc0)===0x80)midCodepointReads++;}
  const writes=Buffer.concat(receipts).toString().trim().split('\n').map(line=>JSON.parse(line));
  assert.equal(writes.length,32);
  t.diagnostic(JSON.stringify({draws:32,peerWrites:writes.reduce((sum,row)=>sum+row.parts.length,0),rawReads:raw.length,decodedDataChunks:chunks.length,midCodepointReads}));
});

test('real pipe preserves whitespace IDs, rejects numeric and over-byte IDs, and bounds start replies',async t=>{
  for(const [caseId,value,location,accepted] of [
    ['space','  ','event',true],['number',7,'event',false],['emoji1025','🙂'.repeat(256)+'x','event',false],
    ['start1024','한'.repeat(341)+'x','start',true],['start1025','한'.repeat(341)+'xy','start',false],['start-empty','','start',false]
  ]){
    const bridge=new CodexConnection(),events=[];bridge.on('notification',event=>events.push(event));
    const connecting=bridge.connect(path.join(__dirname,'fixtures/byte-replay-codex.cjs'),__dirname),child=bridge.process;
    const closed=new Promise(resolve=>child.once('close',(code,signal)=>resolve({code,signal})));
    try{
      await connecting;
      const event={method:'item/agentMessage/delta',params:{itemId:value,delta:'original 한🙂'}},result=location==='start'?{turn:{id:value}}:{caseId};
      const wire=Buffer.from((location==='event'?JSON.stringify(event)+'\n':'')+JSON.stringify({id:2,result})+'\n');
      const request=bridge.request(location==='start'?'turn/start':'test/replay',{threadId:'owned',wire:wire.toString('base64'),parts:[wire.length]});
      if(accepted){assert.deepEqual(await request,result,caseId);if(location==='event')assert.deepEqual(events,[event]);else assert.deepEqual(bridge.active,{threadId:'owned',turnId:value});}
      else{await assert.rejects(request,/식별자|시작 응답 ID/,caseId);assert.equal(bridge.process,null);assert.equal(bridge.pending.size,0);assert.equal(bridge.active,null);}
    }finally{
      if(!child.stdin.destroyed)child.stdin.end();
      const close=await closed;
      if(accepted)assert.deepEqual(close,{code:0,signal:null});
      t.diagnostic(JSON.stringify({caseId,pid:child.pid,close,protocolRejection:!accepted,stdioClosed:child.stdin.closed&&child.stdout.closed&&child.stderr.closed}));
      assert.equal(child.stdin.closed&&child.stdout.closed&&child.stderr.closed,true);
    }
  }
});

test('frame byte cap and malformed UTF-8 replacement are observed on real pipes',async t=>{
  for(const mode of ['cap-1','cap','cap+1','malformed-utf8','valid-prefix-invalid-body']){
    const bridge=new CodexConnection({maxFrameBytes:256}),events=[];bridge.on('notification',event=>events.push(event));
    const connecting=bridge.connect(path.join(__dirname,'fixtures/byte-replay-codex.cjs'),__dirname),child=bridge.process;
    const closed=new Promise(resolve=>child.once('close',(code,signal)=>resolve({code,signal})));
    try{
      await connecting;
      const result={text:'한🙂'},base=Buffer.from(JSON.stringify({id:2,result}));
      let wire;
      if(mode.startsWith('cap')){const target=256+({'cap-1':-1,cap:0,'cap+1':1}[mode]);wire=Buffer.concat([base,Buffer.alloc(target-base.length,32),Buffer.from('\n')]);}
      else if(mode==='malformed-utf8')wire=Buffer.concat([Buffer.from('{"id":2,"result":{"text":"'),Buffer.from([0xff]),Buffer.from('"}}\n')]);
      else wire=Buffer.from(JSON.stringify({method:'test/prefix',params:{text:'kept'}})+'\n'+JSON.stringify({id:2,result:{text:'x'.repeat(256)}})+'\n'+JSON.stringify({method:'test/late',params:{text:'must not escape'}})+'\n');
      const request=bridge.request('test/replay',{wire:wire.toString('base64'),parts:[7,wire.length-7],pause:1});
      if(mode==='cap+1'||mode==='valid-prefix-invalid-body'){
        await assert.rejects(request,/프레임/);assert.equal(bridge.pending.size,0);
        assert.deepEqual(events,mode==='cap+1'?[]:[{method:'test/prefix',params:{text:'kept'}}]);
      }else assert.deepEqual(await request,mode==='malformed-utf8'?{text:'\ufffd'}:result);
    }finally{
      if(!child.stdin.destroyed)child.stdin.end();const close=await closed;
      if(mode!=='cap+1'&&mode!=='valid-prefix-invalid-body')assert.deepEqual(close,{code:0,signal:null});
      if(mode==='valid-prefix-invalid-body')assert.deepEqual(events,[{method:'test/prefix',params:{text:'kept'}}]);
      assert.equal(child.stdin.closed&&child.stdout.closed&&child.stderr.closed,true);
      t.diagnostic(JSON.stringify({mode,pid:child.pid,close}));
    }
  }
});

test('a timed-out pre-ACK owner excludes another turn and ignores its late reply as ownership',async t=>{
  const bridge=new CodexConnection(),events=[];bridge.on('notification',event=>events.push(event));
  const connecting=bridge.connect(path.join(__dirname,'fixtures/byte-replay-codex.cjs'),__dirname),child=bridge.process;
  const closed=new Promise(resolve=>child.once('close',(code,signal)=>resolve({code,signal})));
  try{
    await connecting;
    await assert.rejects(bridge.request('turn/start',{threadId:'owned',hold:true},20),/시간 초과/);
    await assert.rejects(bridge.request('turn/start',{threadId:'owned'}),/이전 턴/);
    const late={method:'turn/started',params:{threadId:'owned',turn:{id:'late-turn'}}};
    const wire=Buffer.from(JSON.stringify({id:2,result:{turn:{id:'late-turn'}}})+'\n'+JSON.stringify(late)+'\n'+JSON.stringify({id:3,result:{barrier:true}})+'\n');
    assert.deepEqual(await bridge.request('test/replay',{wire:wire.toString('base64'),parts:[wire.length]}),{barrier:true});
    assert.equal(bridge.active,null);assert.deepEqual(events,[]);
    await assert.rejects(bridge.request('review/start',{threadId:'owned'}),/이전 턴/);
  }finally{
    child.stdin.end();assert.deepEqual(await closed,{code:0,signal:null});
    assert.equal(child.stdin.closed&&child.stdout.closed&&child.stderr.closed,true);
    t.diagnostic(JSON.stringify({pid:child.pid,normalClose:true}));
  }
});
