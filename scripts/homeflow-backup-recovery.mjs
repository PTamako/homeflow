#!/usr/bin/env node
// Verification/restoration are offline. complete-transfer only downloads the
// already-authorized export ticket; no API credential or production restore
// operation exists in this utility. Never print private row contents.
import {readFile,writeFile,mkdir,mkdtemp,rm,stat,realpath} from 'node:fs/promises';
import {existsSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {resolve,join,dirname} from 'node:path';
import {fileURLToPath,pathToFileURL} from 'node:url';
import {createHash,createPrivateKey,createPublicKey,generateKeyPairSync,privateDecrypt,
  constants,createDecipheriv,publicEncrypt,randomBytes,createCipheriv} from 'node:crypto';
import {spawnSync} from 'node:child_process';

const FORMAT='homeflow-d1-r2-backup',MAX_FILE=48*1024*1024,MAX_RAW=24*1024*1024;
const fail=code=>{throw new Error(code)};
const hash=bytes=>createHash('sha256').update(bytes).digest('hex');
async function privateDirectory(path){
  const directory=resolve(path),parent=await realpath(dirname(directory));
  for(let p=parent;;p=dirname(p)){
    if(existsSync(join(p,'.git')))fail('BACKUP_OUTPUT_INSIDE_GIT');
    if(dirname(p)===p)break;
  }
  await mkdir(directory,{mode:0o700});return directory;
}
const decode=(s,max)=>{
  if(typeof s!=='string'||s.length>Math.ceil(max/3)*4||!/^[A-Za-z0-9+/]+={0,2}$/.test(s))fail('BACKUP_ENCODING_INVALID');
  const b=Buffer.from(s,'base64');if(b.length>max||b.toString('base64')!==s)fail('BACKUP_ENCODING_INVALID');return b;
};
export function decryptHomeflowBackup(envelope,privateDer,{allowTransfer=false}={}){
  const e=envelope;
  if(!e||e.format!==FORMAT||e.version!==1||e.key_algorithm!=='RSA-OAEP-SHA256'||e.data_algorithm!=='AES-256-GCM'||
    !/^[a-f0-9-]{36}$/.test(e.id)||!/^[a-f0-9]{64}$/.test(e.recipient_sha256)||
    !Array.isArray(e.entries)||e.entries.length<1||e.entries.length>4097)fail('BACKUP_FORMAT_INVALID');
  const privateKey=createPrivateKey({key:privateDer,format:'der',type:'pkcs8'});
  const publicKey=createPublicKey(privateKey).export({format:'der',type:'spki'});
  if(hash(publicKey)!==e.recipient_sha256)fail('BACKUP_RECIPIENT_MISMATCH');
  const aadBase=`${FORMAT}\n1\n${e.id}\n${e.recipient_sha256}`;
  const key=privateDecrypt({key:privateKey,padding:constants.RSA_PKCS1_OAEP_PADDING,
    oaepHash:'sha256',oaepLabel:Buffer.from(aadBase)},decode(e.wrapped_key,1024));
  if(key.length!==32)fail('BACKUP_KEY_INVALID');
  const usedNonces=new Set();let total=0;
  const open=(entry,label,max)=>{
    if(!entry||typeof entry!=='object')fail('BACKUP_ENTRY_INVALID');
    const iv=decode(entry.iv,12),cipher=decode(entry.ciphertext,max+16);
    if(iv.length!==12||cipher.length<16||usedNonces.has(entry.iv))fail('BACKUP_NONCE_INVALID');
    usedNonces.add(entry.iv);
    const d=createDecipheriv('aes-256-gcm',key,iv,{authTagLength:16});
    d.setAAD(Buffer.from(`${aadBase}\n${label}`));d.setAuthTag(cipher.subarray(-16));
    return Buffer.concat([d.update(cipher.subarray(0,-16)),d.final()]);
  };
  try{
    const manifest=JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(open(e.manifest,'manifest',2*1024*1024)));
    if(manifest.format!==FORMAT||manifest.version!==1||manifest.id!==e.id||manifest.database?.name!=='homeflow'||
      manifest.stage!==(allowTransfer?'awaiting-sql-download':'complete')||manifest.database.kind!==(allowTransfer?'download-ticket':'sql')||
      manifest.database.entry!==0||manifest.bucket?.name!=='homeflow-family-media'||manifest.bucket.inventory_stable!==true||
      !Array.isArray(manifest.bucket.objects)||manifest.bucket.objects.length!==e.entries.length-1||
      !Array.isArray(manifest.expected_migrations)||!manifest.expected_migrations.length||
      new Set(manifest.expected_migrations).size!==manifest.expected_migrations.length||
      manifest.expected_migrations.some(x=>!/^\d{4}_[\w]+\.sql$/.test(x)))fail('BACKUP_MANIFEST_INVALID');
    const specs=[manifest.database,...manifest.bucket.objects],usedKeys=new Set();
    const files=specs.map((spec,index)=>{
      if(spec.entry!==index||!Number.isSafeInteger(spec.bytes)||spec.bytes<0||!/^[a-f0-9]{64}$/.test(spec.sha256))fail('BACKUP_MANIFEST_INVALID');
      if(index&& (typeof spec.key!=='string'||!spec.key||usedKeys.has(spec.key)))fail('BACKUP_OBJECT_KEY_INVALID');
      if(index)usedKeys.add(spec.key);
      const bytes=open(e.entries[index],`entry:${index}`,index?1024*1024:8*1024*1024);
      total+=bytes.length;
      if(total>MAX_RAW||bytes.length!==spec.bytes||hash(bytes)!==spec.sha256)fail('BACKUP_CONTENT_MISMATCH');
      return {bytes,filename:index?`objects/${hash(Buffer.from(spec.key))}.bin`:'database.sql'};
    });
    return {manifest,files};
  }finally{key.fill(0)}
}

async function downloadExportTicket(signedUrl){
  const directory=await mkdtemp(join(tmpdir(),'homeflow-sql-download-'));
  const output=join(directory,'snapshot.sql');
  try{
    await writeFile(output,'',{mode:0o600,flag:'wx'});
    // The URL goes only to curl's stdin, never its command line or logs.
    const config='url = "'+signedUrl.replace(/\\/g,'\\\\').replace(/"/g,'\\"')+'"\n';
    // --disable MUST be first: an existing curlrc could enable plaintext trace
    // logging or disable TLS verification even when --config - is supplied.
    const run=spawnSync('curl',['--disable','--globoff','--config','-','--proto','=https','--tlsv1.2',
      '--connect-timeout','15','--max-time','60','--max-filesize',String(8*1024*1024),
      '--fail','--silent','--show-error','--output',output],
      {input:config,encoding:'utf8',maxBuffer:8192,timeout:65000});
    if(run.status!==0)fail('BACKUP_EXPORT_HOST_DOWNLOAD_FAILED');
    const size=(await stat(output)).size;
    if(size<256||size>8*1024*1024)fail('BACKUP_SQL_LIMIT_EXCEEDED');
    return await readFile(output);
  }finally{await rm(directory,{recursive:true,force:true})}
}

export async function completeHomeflowTransfer(transfer,privateDer,{download=downloadExportTicket}={}){
  const {manifest,files}=decryptHomeflowBackup(transfer,privateDer,{allowTransfer:true});
  let sql;
  try{
    const ticket=JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(files[0].bytes));
    const url=new URL(ticket.signed_url);
    if(url.protocol!=='https:'||url.username||url.password||!url.hostname.endsWith('.r2.cloudflarestorage.com'))fail('BACKUP_EXPORT_TICKET_INVALID');
    sql=Buffer.from(await download(url.href));
    if(sql.length<256||sql.length>8*1024*1024||sql.length+files.slice(1).reduce((n,f)=>n+f.bytes.length,0)>MAX_RAW)fail('BACKUP_SQL_LIMIT_EXCEEDED');
    files[0].bytes.fill(0);files[0].bytes=sql;
    manifest.database={...manifest.database,kind:'sql',bytes:sql.length,sha256:hash(sql)};
    manifest.stage='complete';
    const privateKey=createPrivateKey({key:privateDer,format:'der',type:'pkcs8'}),publicKey=createPublicKey(privateKey);
    const recipientSha=hash(publicKey.export({format:'der',type:'spki'}));
    const aadBase=`${FORMAT}\n1\n${manifest.id}\n${recipientSha}`;
    const rawKey=randomBytes(32),prefix=randomBytes(8);let counter=0;
    try{
      const seal=(bytes,label)=>{
        const iv=Buffer.alloc(12);prefix.copy(iv);iv.writeUInt32BE(counter++,8);
        const c=createCipheriv('aes-256-gcm',rawKey,iv,{authTagLength:16});c.setAAD(Buffer.from(`${aadBase}\n${label}`));
        const body=Buffer.concat([c.update(bytes),c.final(),c.getAuthTag()]);
        return {iv:iv.toString('base64'),ciphertext:body.toString('base64')};
      };
      const wrapped=publicEncrypt({key:publicKey,padding:constants.RSA_PKCS1_OAEP_PADDING,
        oaepHash:'sha256',oaepLabel:Buffer.from(aadBase)},rawKey);
      const entries=files.map((file,index)=>seal(file.bytes,`entry:${index}`));
      const manifestBytes=Buffer.from(JSON.stringify(manifest));
      if(manifestBytes.length>2*1024*1024)fail('BACKUP_MANIFEST_LIMIT_EXCEEDED');
      return {format:FORMAT,version:1,id:manifest.id,recipient_sha256:recipientSha,
        key_algorithm:'RSA-OAEP-SHA256',data_algorithm:'AES-256-GCM',wrapped_key:wrapped.toString('base64'),
        entries,manifest:seal(manifestBytes,'manifest')};
    }finally{rawKey.fill(0)}
  }finally{for(const file of files)file.bytes.fill(0);sql?.fill(0)}
}

export async function verifyHomeflowBackup(envelope,privateDer,{outputDirectory}={}){
  const {manifest,files}=decryptHomeflowBackup(envelope,privateDer);
  let directory,keep=false;
  try{
    directory=outputDirectory?await privateDirectory(outputDirectory):await mkdtemp(join(tmpdir(),'homeflow-private-restore-'));
    await mkdir(join(directory,'objects'),{mode:0o700});
    for(const file of files)await writeFile(join(directory,file.filename),file.bytes,{mode:0o600,flag:'wx'});
    await writeFile(join(directory,'manifest.json'),JSON.stringify(manifest),{mode:0o600,flag:'wx'});
    const verifier=join(dirname(fileURLToPath(import.meta.url)),'verify-homeflow-backup.py');
    const run=spawnSync('python3',[verifier,directory],{encoding:'utf8',maxBuffer:8192,timeout:120000});
    if(run.status!==0)fail('BACKUP_LOCAL_RESTORE_FAILED');
    const result=JSON.parse(run.stdout);
    if(result.ok!==true)fail('BACKUP_LOCAL_RESTORE_FAILED');
    keep=Boolean(outputDirectory);
    return {...result,created_at:manifest.created_at,source_commit:manifest.source_commit,
      retained_plaintext:keep,production_writes:false};
  }finally{
    for(const file of files)file.bytes.fill(0);
    if(directory&&!keep)await rm(directory,{recursive:true,force:true});
  }
}

async function main(args){
  const [command,...rest]=args;
  if(command==='keygen'&&rest.length===1){
    const directory=await privateDirectory(rest[0]);
    const keys=generateKeyPairSync('rsa',{modulusLength:4096,
      publicKeyEncoding:{format:'der',type:'spki'},privateKeyEncoding:{format:'der',type:'pkcs8'}});
    await writeFile(join(directory,'homeflow-recovery.key'),keys.privateKey,{mode:0o600,flag:'wx'});
    await writeFile(join(directory,'homeflow-recipient.pub'),keys.publicKey.toString('base64')+'\n',{mode:0o600,flag:'wx'});
    console.log(JSON.stringify({ok:true,algorithm:'RSA-OAEP-SHA256',recipient_sha256:hash(keys.publicKey)}));return;
  }
  if(!['verify','restore-local','complete-transfer'].includes(command)||rest.length!==(command==='verify'?2:3))fail('USAGE: keygen DIR | verify BACKUP KEY | restore-local BACKUP KEY NEW_LOCAL_DIR | complete-transfer TRANSFER KEY NEW_BACKUP');
  const [backupPath,keyPath,directory]=rest;
  const info=await stat(backupPath);
  if(!info.isFile()||info.size>MAX_FILE)fail('BACKUP_FILE_TOO_LARGE');
  const keyInfo=await stat(keyPath);if(!keyInfo.isFile()||keyInfo.size>16384)fail('BACKUP_KEY_INVALID');
  const envelope=JSON.parse(await readFile(backupPath,'utf8')),key=await readFile(keyPath);
  try{
    if(command==='complete-transfer'){
      const final=await completeHomeflowTransfer(envelope,key);
      const result=await verifyHomeflowBackup(final,key);
      const output=resolve(directory),parent=await realpath(dirname(output));
      for(let p=parent;;p=dirname(p)){if(existsSync(join(p,'.git')))fail('BACKUP_OUTPUT_INSIDE_GIT');if(dirname(p)===p)break;}
      await writeFile(output,JSON.stringify(final)+'\n',{mode:0o600,flag:'wx'});
      console.log(JSON.stringify({...result,encrypted_backup_created:true}));
    }else console.log(JSON.stringify(await verifyHomeflowBackup(envelope,key,{outputDirectory:directory})));
  }
  finally{key.fill(0)}
}
if(process.argv[1]&&import.meta.url===pathToFileURL(resolve(process.argv[1])).href){
  main(process.argv.slice(2)).catch(error=>{
    const message=String(error?.message||'');
    console.error(/^(BACKUP_[A-Z_]+|USAGE:)/.test(message)?message:'BACKUP_OPERATION_FAILED');process.exitCode=1;
  });
}
