const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),os=require('node:os');
const {readBoundedFile}=require('../src/bounded-file.cjs');

test('ordinary native bounded reads preserve bytes at finite caps and opened inodes survive path replacement',t=>{
  const root=fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(),'onggi-fd-native-')));
  t.diagnostic('retained native fixtures: '+root);
  for(const size of [0,1,17,65535,65536,65537]){
    const bytes=Buffer.alloc(size);for(let i=0;i<size;i++)bytes[i]=(i*37+11)%256;
    const file=path.join(root,'size-'+size);fs.writeFileSync(file,bytes);
    assert.deepEqual(readBoundedFile(file,size),bytes);
    assert.deepEqual(readBoundedFile(file,size+1),bytes);
    if(size)assert.throws(()=>readBoundedFile(file,size-1),/크기/);
  }
  const file=path.join(root,'inode'),old=Buffer.from('old inode'),replacement=Buffer.from('new inode');fs.writeFileSync(file,old);
  const fd=fs.openSync(file,'r');
  try{fs.renameSync(file,file+'.original');fs.writeFileSync(file,replacement);const actual=Buffer.alloc(old.length);assert.equal(fs.readSync(fd,actual,0,actual.length,0),old.length);assert.deepEqual(actual,old);assert.deepEqual(fs.readFileSync(file),replacement);}
  finally{fs.closeSync(fd);}
  assert.throws(()=>fs.fstatSync(fd),{code:'EBADF'});
});

test('seeded finite native FD schedules close the exact opened descriptor after return or injected failure',t=>{
  const root=fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(),'onggi-fd-schedules-'))),rows=[];
  t.diagnostic('retained FD schedules: '+root);
  const nativeOpen=fs.openSync,nativeRead=fs.readSync,nativeStat=fs.fstatSync,nativeClose=fs.closeSync,nativeLstat=fs.lstatSync;
  let state=1424521559;
  const modes=['short','short','short','short','grow-first','grow-later','shrink-first','shrink-later','replace-first','replace-later','read-throw-first','read-throw-later','stat-throw-first','stat-throw-after','path-throw-after','native-open-missing','replace-before-open','over-cap'];
  for(const [index,mode] of modes.entries()){
    state=(Math.imul(state,1664525)+1013904223)>>>0;
    const size=index<4?[0,1,65536,65537][index]:4+state%60,short=1+state%7,initial=Buffer.alloc(size);
    for(let i=0;i<size;i++)initial[i]=(i+state)%256;
    const file=path.join(root,index+'-'+mode);fs.writeFileSync(file,initial);fs.writeFileSync(file+'.initial',initial);
    let descriptor,readCalls=0,statCalls=0,nativeReadCalls=0,closeCalls=0,maxAllocation=0,totalRead=0,mutated=false,openedSnapshot,thrown;
    const opened=t.mock.method(fs,'openSync',(target,...args)=>{
      const helperOpen=target===file&&descriptor===undefined&&args[0]===(fs.constants.O_RDONLY|(fs.constants.O_NOFOLLOW??0)|(fs.constants.O_NONBLOCK??0));
      if(helperOpen&&mode==='native-open-missing')fs.renameSync(file,file+'.original');
      if(helperOpen&&mode==='replace-before-open'){fs.renameSync(file,file+'.original');fs.writeFileSync(file,Buffer.alloc(size,91));}
      const fd=nativeOpen(target,...args);
      if(helperOpen){descriptor=fd;const stat=nativeStat(fd);openedSnapshot={dev:stat.dev,ino:stat.ino,size:stat.size};}
      return fd;
    });
    const stating=t.mock.method(fs,'fstatSync',(fd,...args)=>{
      if(fd===descriptor){statCalls++;if(mode==='stat-throw-first'&&statCalls===1||mode==='stat-throw-after'&&statCalls===2)throw Error('explicit fstat boundary fault');}
      return nativeStat(fd,...args);
    });
    const reading=t.mock.method(fs,'readSync',(fd,bytes,offset,length,position)=>{
      if(fd===descriptor){
        readCalls++;maxAllocation=Math.max(maxAllocation,bytes.length);
        const at=mode.endsWith('later')?2:1;
        if(!mutated&&readCalls===at){
          mutated=true;
          if(mode.startsWith('grow'))fs.appendFileSync(file,Buffer.from([99]));
          else if(mode.startsWith('shrink'))fs.truncateSync(file,size-1);
          else if(mode.startsWith('replace')){fs.renameSync(file,file+'.original');fs.writeFileSync(file,Buffer.alloc(size,92));}
          else if(mode.startsWith('read-throw'))throw Error('explicit read boundary fault');
        }
      }
      const count=nativeRead(fd,bytes,offset,Math.min(length,short),position);
      if(fd===descriptor){nativeReadCalls++;totalRead+=count;}
      return count;
    });
    const closing=t.mock.method(fs,'closeSync',fd=>{const result=nativeClose(fd);if(fd===descriptor)closeCalls++;return result;});
    const statingPath=t.mock.method(fs,'lstatSync',(target,...args)=>{if(target===file&&mode==='path-throw-after'&&readCalls)throw Error('explicit final pathname boundary fault');return nativeLstat(target,...args);});
    try{
      if(mode==='short')assert.deepEqual(readBoundedFile(file,size),initial,mode);
      else assert.throws(()=>readBoundedFile(file,mode==='over-cap'?size-1:size),error=>{thrown={message:error.message,code:error.code};return mode==='native-open-missing'?error.code==='ENOENT':mode.includes('throw')?/explicit/.test(error.message):/변경|크기/.test(error.message);},mode);
    }finally{
      statingPath.mock.restore();closing.mock.restore();reading.mock.restore();stating.mock.restore();opened.mock.restore();
      if(descriptor!==undefined){assert.equal(closeCalls,1,mode);assert.throws(()=>nativeStat(descriptor),{code:'EBADF'},mode);}
      else assert.equal(mode,'native-open-missing');
      const row={caseId:'seed1424521559/fd'+index,mode,size,short,openedSnapshot,opened:descriptor!==undefined,descriptor,readCalls,nativeReadCalls,statCalls,closeCalls,maxAllocation,totalRead,thrown};rows.push(row);
      fs.writeFileSync(path.join(root,'observations.json'),JSON.stringify(rows,null,2));
    }
    if(mode==='over-cap'||mode==='replace-before-open'||mode==='stat-throw-first'||mode==='native-open-missing'){assert.equal(maxAllocation,0,mode);assert.equal(nativeReadCalls,0,mode);}
    else{assert.equal(maxAllocation,size+1,mode);assert.ok(totalRead<=size+1,mode);}
    if(mode.startsWith('replace')){assert.deepEqual(fs.readFileSync(file+'.original'),initial);assert.notEqual(fs.statSync(file).ino,fs.statSync(file+'.original').ino);}
  }
  assert.equal(rows.filter(row=>row.opened).length,17);assert.equal(rows.reduce((sum,row)=>sum+row.closeCalls,0),17);
  t.diagnostic(JSON.stringify({schedules:rows.length,opened:17,actualClose:17,noFD:1}));
});
