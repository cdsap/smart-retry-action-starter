import {open} from 'node:fs/promises';
import {classify} from '../dist/inference.js';
async function read(path,limit) {
  const f=await open(path,'r');
  try {
    const b=Buffer.alloc(limit+1);
    let n=0;
    while(n<b.length) {
      const {bytesRead}=await f.read(b,n,b.length-n,null);
      if(!bytesRead) break;
      n+=bytesRead;
    }
    if(n>limit) throw new Error('oversized input');
    return new TextDecoder('utf-8',{fatal:true}).decode(b.subarray(0,n));
  } finally {await f.close();}
}
try {
  const model=JSON.parse(await read(process.env.MODEL_PATH,250000));
  const result=classify(model,await read(process.env.LOG_PATH,65536));
  console.log(JSON.stringify({mode:'shadow',decision:result?(result.aboveThreshold?'candidate':'below_threshold'):'abstain',score:result?.score??null,retryRequested:false}));
} catch {
  console.error('Shadow classification unavailable');
  process.exitCode=1;
}
