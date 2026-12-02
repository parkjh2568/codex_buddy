// Synthetic peer only: bytes and write boundaries come from the test oracle.
const readline=require('node:readline');
let pending=Promise.resolve();
readline.createInterface({input:process.stdin}).on('line',line=>{
  const request=JSON.parse(line);
  pending=pending.then(async()=>{
    if(request.method==='initialize'){
      await new Promise((resolve,reject)=>process.stdout.write(JSON.stringify({id:request.id,result:{}})+'\n',error=>error?reject(error):resolve()));
    }else if(request.method==='test/replay'||request.method==='turn/start'){
      if(request.params.hold)return;
      const bytes=Buffer.from(request.params.wire,'base64'),parts=request.params.parts;
      if(!Array.isArray(parts)||parts.some(n=>!Number.isSafeInteger(n)||n<=0)||parts.reduce((sum,n)=>sum+n,0)!==bytes.length)throw Error('Invalid synthetic byte partitions');
      process.stderr.write(JSON.stringify({requestId:request.id,bytes:bytes.length,parts})+'\n');
      let offset=0;
      for(const length of parts){
        await new Promise((resolve,reject)=>process.stdout.write(bytes.subarray(offset,offset+length),error=>error?reject(error):resolve()));
        offset+=length;
        if(request.params.pause)await new Promise(resolve=>setTimeout(resolve,request.params.pause));
      }
    }else if(request.method!=='initialized')throw Error('Unexpected synthetic method '+request.method);
  }).catch(error=>{process.stderr.write(error.stack+'\n');process.exitCode=1;process.stdin.destroy();});
}).on('close',()=>{pending.then(()=>process.stdout.end());});
