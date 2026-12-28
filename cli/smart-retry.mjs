import {open} from 'node:fs/promises';
import {classify} from '../dist/inference.js';
async function bounded(path,limit) {
  const file = await open(path,'r');
  try {
    const buf = Buffer.alloc(limit+1);
    let offset=0;
    while(offset<buf.length) {
      const {bytesRead}=await file.read(buf,offset,buf.length-offset,null);
      if(!bytesRead) break;
      offset+=bytesRead;
    }
    if(offset>limit) throw new Error('Input exceeds limit');
    return new TextDecoder('utf-8',{fatal:true}).decode(buf.subarray(0,offset));
  } finally { await file.close(); }
}
try {
  const [command,log,flag,modelPath,...rest]=process.argv.slice(2);
  if(command!=='classify'||!log||flag!=='--model'||!modelPath||rest.some(x=>x!=='--explain'))
    throw new Error('Usage: classify LOG --model MODEL [--explain]');
  const model=JSON.parse(await bounded(modelPath,250000));
  const result=classify(model,await bounded(log,65536));
  const output=result ? {decision:result.aboveThreshold?'candidate':'below_threshold',score:result.score,coverage:result.coverage,modelVersion:model.model_version} : {decision:'abstain'};
  if(result && rest.includes('--explain')) output.contributions=result.contributions.slice(0,10).map(({feature,contribution},index)=>({rank:index+1,feature,contribution}));
  console.log(JSON.stringify(output,null,2));
} catch {
  console.error('Classification failed: invalid arguments, input or model');
  process.exitCode=2;
}
