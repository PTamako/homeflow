#!/usr/bin/env node
// Explicit, read-only snapshot command. Never runs as part of deployment.
import {readFile,writeFile,realpath} from 'node:fs/promises';
import {existsSync} from 'node:fs';
import {resolve,dirname,join} from 'node:path';
import {createEncryptedHomeflowBackup} from './homeflow-encrypted-backup.mjs';
import {EXPECTED_D1_IDS} from './release-g8-source-plan.mjs';

async function main(){
  const [recipientPath,outputPath]=process.argv.slice(2);
  if(!recipientPath||!outputPath||process.argv.length!==4)throw new Error('BACKUP_USAGE: node scripts/create-homeflow-backup.mjs RECIPIENT_PUBLIC_KEY NEW_ENCRYPTED_FILE');
  const output=resolve(outputPath),parent=await realpath(dirname(output));
  for(let p=parent;;p=dirname(p)){
    if(existsSync(join(p,'.git')))throw new Error('BACKUP_OUTPUT_INSIDE_GIT');
    if(dirname(p)===p)break;
  }
  if(existsSync(output))throw new Error('BACKUP_OUTPUT_ALREADY_EXISTS');
  const accountId=(process.env.CLOUDFLARE_ACCOUNT_ID||'').trim();
  const token=(process.env.CLOUDFLARE_API_TOKEN||'').trim();
  if(!accountId||!token||/^Bearer\s/i.test(token)||/\s/.test(token))throw new Error('BACKUP_CLOUDFLARE_CREDENTIALS_MISSING_OR_INVALID');
  const source=await readFile(new URL('./check_migrations.py',import.meta.url),'utf8');
  const match=source.match(/MIGRATIONS=\[([\s\S]*?)\]\s*\nfiles=/);
  if(!match)throw new Error('BACKUP_MIGRATION_MANIFEST_MISSING');
  const expectedMigrations=[...match[1].matchAll(/"([^"\n]+\.sql)"/g)].map(x=>x[1]);
  const {spawnSync}=await import('node:child_process');
  const git=spawnSync('git',['rev-parse','HEAD'],{encoding:'utf8'});
  if(git.status!==0)throw new Error('BACKUP_SOURCE_COMMIT_MISSING');
  const request=async options=>{
    const prefix=`/accounts/${accountId}/`;
    if(!options.path.startsWith(prefix)||!(options.method==='GET'||
      (options.method==='POST'&&options.path===`${prefix}d1/database/${EXPECTED_D1_IDS.homeflow}/export`)))throw new Error('BACKUP_OPERATION_FORBIDDEN');
    const url=new URL('https://api.cloudflare.com/client/v4'+options.path);
    for(const [key,value] of Object.entries(options.query??{}))url.searchParams.set(key,String(value));
    const response=await fetch(url,{method:options.method,headers:{Authorization:`Bearer ${token}`,'content-type':'application/json'},
      ...(options.body?{body:JSON.stringify(options.body)}:{}),redirect:'error',signal:AbortSignal.timeout(60000)});
    if(!response.ok)throw new Error('BACKUP_CLOUDFLARE_HTTP_FAILED');
    if(options.path.includes('/objects/')){
      const reader=response.body.getReader(),chunks=[];let length=0;
      try{while(true){const {value,done}=await reader.read();if(done)break;length+=value.length;
        if(length>1024*1024){await reader.cancel();throw new Error('BACKUP_OBJECT_TOO_LARGE')}chunks.push(value);}}
      finally{reader.releaseLock()}
      const bytes=new Uint8Array(length);let offset=0;for(const part of chunks){bytes.set(part,offset);offset+=part.length}return bytes;
    }
    return response.json();
  };
  const result=await createEncryptedHomeflowBackup({request,fetcher:fetch,accountId,
    databaseId:EXPECTED_D1_IDS.homeflow,bucketName:'homeflow-family-media',
    publicKeyBase64:(await readFile(recipientPath,'utf8')).trim(),expectedMigrations,sourceCommit:git.stdout.trim()});
  await writeFile(output,JSON.stringify(result.envelope)+'\n',{mode:0o600,flag:'wx'});
  console.log(JSON.stringify({ok:true,...result.summary,encrypted_file_created:true}));
}
main().catch(error=>{const message=String(error?.message||'');console.error(/^BACKUP_[A-Z_]+/.test(message)?message:'BACKUP_OPERATION_FAILED');process.exitCode=1});
