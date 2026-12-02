import test from 'node:test';
import assert from 'node:assert/strict';
import {generateKeyPairSync,createHash} from 'node:crypto';
import {mkdtemp,readFile,rm,writeFile,mkdir,readdir} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createEncryptedHomeflowBackup} from '../scripts/homeflow-encrypted-backup.mjs';
import {decryptHomeflowBackup,verifyHomeflowBackup,completeHomeflowTransfer} from '../scripts/homeflow-backup-recovery.mjs';

const keys=generateKeyPairSync('rsa',{modulusLength:3072,
  publicKeyEncoding:{format:'der',type:'spki'},privateKeyEncoding:{format:'der',type:'pkcs8'}});
const photo=Buffer.concat([Buffer.from('synthetic-photo-only'),Buffer.from([0,1,2])]),objectKey='family/照片.jpeg';
const fixtureSql=()=>`PRAGMA foreign_keys=OFF;
CREATE TABLE d1_migrations(id INTEGER PRIMARY KEY,name TEXT);
INSERT INTO d1_migrations VALUES(1,'0001_core.sql');
CREATE TABLE household_members(id TEXT PRIMARY KEY);
INSERT INTO household_members VALUES('synthetic-member');
CREATE TABLE notification_inbox(id TEXT);
CREATE TABLE household_approval_requests(id TEXT);
CREATE TABLE media_assets(storage_key TEXT,byte_size INTEGER,deleted_at TEXT);
INSERT INTO media_assets VALUES('${objectKey}',${photo.length},NULL);
`;
const object={key:objectKey,size:photo.length,etag:'synthetic-etag',storage_class:'Standard',
  http_metadata:{contentType:'image/jpeg'},custom_metadata:{purpose:'synthetic'}};
function fixture({sql=fixtureSql(),changed=false,bytes=photo,inventory=[object],fetcher}={}){
  const calls=[];let lists=0,exports=0;
  const request=async options=>{
    calls.push(options);
    if(options.method==='GET'&&options.path.endsWith('/objects')){
      lists++;
      return {success:true,result:structuredClone(changed&&lists>1?[{...object,etag:'changed'}]:inventory),result_info:{is_truncated:false}};
    }
    if(options.method==='GET'&&options.path.includes('/objects/'))return new Uint8Array(bytes);
    if(options.method==='GET')return {success:true,result:{name:'homeflow',version:'production'}};
    assert.equal(options.method,'POST');assert.ok(options.path.endsWith('/export'));
    exports++;
    return {success:true,result:exports===1?{at_bookmark:'private-bookmark',status:'running'}:
      {at_bookmark:'private-bookmark',status:'complete',result:{signed_url:'https://synthetic.r2.cloudflarestorage.com/private-signed-url'}}};
  };
  return {calls,options:{request,fetcher:fetcher??(async()=>new Response(sql)),
    accountId:'a'.repeat(32),databaseId:'11111111-1111-1111-1111-111111111111',
    bucketName:'homeflow-family-media',publicKeyBase64:keys.publicKey.toString('base64'),
    expectedMigrations:['0001_core.sql'],sourceCommit:'b'.repeat(40),pause:async()=>{},
    now:()=> '2026-12-02T00:00:00.000Z'}};
}

test('encrypted backup contains full SQL and every object, and exposes no plaintext metadata',async()=>{
  const f=fixture(),result=await createEncryptedHomeflowBackup(f.options),encoded=JSON.stringify(result);
  for(const value of [objectKey,'synthetic-member','private-bookmark','private-signed-url','CREATE TABLE'])assert.ok(!encoded.includes(value));
  assert.equal(result.summary.production_writes,false);assert.equal(result.summary.media_objects,1);
  const restored=decryptHomeflowBackup(result.envelope,keys.privateKey);
  assert.equal(restored.files[0].bytes.toString(),fixtureSql());
  assert.deepEqual(restored.files[1].bytes,photo);
  assert.equal(restored.manifest.bucket.objects[0].http_metadata.contentType,'image/jpeg');
  assert.ok(f.calls.every(c=>c.method==='GET'||(c.method==='POST'&&c.path.endsWith('/export'))));
});

test('real offline SQLite/media restore verifies complete snapshot and can retain only a new local directory',async()=>{
  const {envelope}=await createEncryptedHomeflowBackup(fixture().options);
  const root=await mkdtemp(join(tmpdir(),'hf-backup-test-'));
  try{
    const check=await verifyHomeflowBackup(envelope,keys.privateKey);
    assert.equal(check.ok,true);assert.equal(check.active_media_verified,1);assert.equal(check.tracked_migrations,1);
    assert.equal(check.retained_plaintext,false);assert.equal(check.production_writes,false);
    const output=join(root,'restored');
    const kept=await verifyHomeflowBackup(envelope,keys.privateKey,{outputDirectory:output});
    assert.equal(kept.retained_plaintext,true);
    assert.deepEqual(await readFile(join(output,'objects',createHash('sha256').update(objectKey).digest('hex')+'.bin')),photo);
    const previous=await readFile(join(output,'database.sqlite'));
    await assert.rejects(verifyHomeflowBackup(envelope,keys.privateKey,{outputDirectory:output}));
    assert.deepEqual(await readFile(join(output,'database.sqlite')),previous);
  }finally{await rm(root,{recursive:true,force:true})}
});

test('ciphertext modification, header modification and a different recovery key are rejected',async()=>{
  const {envelope}=await createEncryptedHomeflowBackup(fixture().options);
  const altered=structuredClone(envelope),b=Buffer.from(altered.entries[1].ciphertext,'base64');b[0]^=1;
  altered.entries[1].ciphertext=b.toString('base64');
  assert.throws(()=>decryptHomeflowBackup(altered,keys.privateKey));
  const header=structuredClone(envelope);header.id='22222222-2222-2222-2222-222222222222';
  assert.throws(()=>decryptHomeflowBackup(header,keys.privateKey));
  const other=generateKeyPairSync('rsa',{modulusLength:3072,privateKeyEncoding:{format:'der',type:'pkcs8'}});
  assert.throws(()=>decryptHomeflowBackup(envelope,other.privateKey),/BACKUP_RECIPIENT_MISMATCH/);
});

test('changed bucket inventory or mismatching object size aborts the complete capture',async()=>{
  await assert.rejects(createEncryptedHomeflowBackup(fixture({changed:true}).options),/BACKUP_R2_CHANGED_DURING_CAPTURE/);
  await assert.rejects(createEncryptedHomeflowBackup(fixture({bytes:Buffer.from('wrong')}).options),/BACKUP_R2_DOWNLOAD_MISMATCH/);
  const f=fixture({inventory:[{...object,size:1024*1024+1}]});
  await assert.rejects(createEncryptedHomeflowBackup(f.options),/BACKUP_R2_OBJECT_UNSUPPORTED/);
  assert.ok(f.calls.every(c=>c.method==='GET'));
});

test('SQL stream is stopped at the byte budget even when the response length lies',async()=>{
  let cancelled=false,pulls=0;
  const fetcher=async()=>new Response(new ReadableStream({pull(c){pulls++;c.enqueue(new Uint8Array(1024*1024));},cancel(){cancelled=true;}}),{headers:{'content-length':'1'}});
  await assert.rejects(createEncryptedHomeflowBackup(fixture({fetcher}).options),/BACKUP_SQL_LIMIT_EXCEEDED/);
  assert.equal(cancelled,true);assert.ok(pulls<=11);
});

test('offline verification refuses missing active photos and does not execute SQL filesystem escapes',async()=>{
  const missing=await createEncryptedHomeflowBackup(fixture({sql:fixtureSql().replace(objectKey,'missing/photo.jpeg')}).options);
  await assert.rejects(verifyHomeflowBackup(missing.envelope,keys.privateKey),/BACKUP_LOCAL_RESTORE_FAILED/);
  const root=await mkdtemp(join(tmpdir(),'hf-escape-test-'));
  try{
    const escaped=join(root,'escaped.sqlite');
    const attack=await createEncryptedHomeflowBackup(fixture({sql:fixtureSql()+`ATTACH DATABASE '${escaped}' AS outside; CREATE TABLE outside.bad(x);`}).options);
    await assert.rejects(verifyHomeflowBackup(attack.envelope,keys.privateKey),/BACKUP_LOCAL_RESTORE_FAILED/);
    assert.deepEqual(await readdir(root),[]);
  }finally{await rm(root,{recursive:true,force:true})}
});

test('private restored data is refused inside a Git checkout',async()=>{
  const {envelope}=await createEncryptedHomeflowBackup(fixture().options);
  const root=await mkdtemp(join(tmpdir(),'hf-git-test-'));
  try{
    await mkdir(join(root,'.git'));await writeFile(join(root,'sentinel'),'unchanged');
    await assert.rejects(verifyHomeflowBackup(envelope,keys.privateKey,{outputDirectory:join(root,'output')}),/BACKUP_OUTPUT_INSIDE_GIT/);
    assert.equal(await readFile(join(root,'sentinel'),'utf8'),'unchanged');
    assert.deepEqual((await readdir(root)).sort(),['.git','sentinel']);
  }finally{await rm(root,{recursive:true,force:true})}
});

test('connector transfer seals its download ticket and cannot be mistaken for a complete backup',async()=>{
  const f=fixture();let fetched=false;
  const result=await createEncryptedHomeflowBackup({...f.options,deferSqlDownload:true,
    fetcher:async()=>{fetched=true;throw Error('must not fetch outside API connector')}});
  assert.equal(fetched,false);assert.equal(result.envelope,undefined);assert.ok(result.transfer_envelope);
  assert.ok(!JSON.stringify(result).includes('private-signed-url'));
  assert.throws(()=>decryptHomeflowBackup(result.transfer_envelope,keys.privateKey),/BACKUP_MANIFEST_INVALID/);
  const final=await completeHomeflowTransfer(result.transfer_envelope,keys.privateKey,{download:async url=>{
    assert.equal(new URL(url).hostname,'synthetic.r2.cloudflarestorage.com');return Buffer.from(fixtureSql());
  }});
  const check=await verifyHomeflowBackup(final,keys.privateKey);
  assert.equal(check.ok,true);assert.equal(check.active_media_verified,1);
  const data=decryptHomeflowBackup(final,keys.privateKey);
  assert.equal(data.manifest.stage,'complete');assert.equal(data.manifest.database.kind,'sql');
  assert.equal(data.files[0].bytes.toString(),fixtureSql());assert.deepEqual(data.files[1].bytes,photo);
});

test('valid long object keys and metadata cannot produce a manifest larger than recovery accepts',async()=>{
  // Each key is below R2's 1 KiB key limit and each custom metadata value is
  // below 2 KiB; the inventory also fits the existing 4,096-object/raw limits.
  const inventory=Array.from({length:1000},(_,i)=>({...object,
    key:String(i).padStart(4,'0')+'x'.repeat(990),
    custom_metadata:{note:'x'.repeat(1300)}
  }));
  const f=fixture({inventory});
  await assert.rejects(createEncryptedHomeflowBackup(f.options),/BACKUP_MANIFEST_LIMIT_EXCEEDED/);
  assert.ok(f.calls.every(c=>c.method==='GET'||(c.method==='POST'&&c.path.endsWith('/export'))));
});
