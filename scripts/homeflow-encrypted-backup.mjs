// Runs in Node or the authenticated Cloudflare connector. No filesystem or
// credential access is needed here. Only ciphertext and aggregate counts leave
// this function; SQL, object keys, signed URLs and photo bytes stay encrypted.
export async function createEncryptedHomeflowBackup({request, fetcher, accountId,
  databaseId, bucketName, publicKeyBase64, expectedMigrations, sourceCommit,
  now = () => new Date().toISOString(), pause = ms => new Promise(r => setTimeout(r, ms)),
  deferSqlDownload = false}) {
  const FORMAT = 'homeflow-d1-r2-backup';
  const MAX_SQL = 8 * 1024 * 1024, MAX_TOTAL = 24 * 1024 * 1024;
  const MAX_OBJECT = 1024 * 1024, MAX_OBJECTS = 4096;
  const enc = new TextEncoder();
  const fail = code => { throw new Error(code); };
  const b64 = bytes => {
    let s = '';
    for (let i = 0; i < bytes.length; i += 8192) s += String.fromCharCode(...bytes.subarray(i, i + 8192));
    return btoa(s);
  };
  const unb64 = s => {
    if (typeof s !== 'string' || !/^[A-Za-z0-9+/]+={0,2}$/.test(s)) fail('BACKUP_PUBLIC_KEY_INVALID');
    return Uint8Array.from(atob(s), c => c.charCodeAt(0));
  };
  const sha = async data => [...new Uint8Array(await crypto.subtle.digest('SHA-256', data))]
    .map(n => n.toString(16).padStart(2, '0')).join('');
  if (!/^[a-f0-9]{32}$/.test(accountId) || !/^[a-f0-9-]{36}$/.test(databaseId) ||
      bucketName !== 'homeflow-family-media' || !/^[a-f0-9]{40}$/.test(sourceCommit) ||
      !Array.isArray(expectedMigrations) || !expectedMigrations.length ||
      new Set(expectedMigrations).size !== expectedMigrations.length ||
      expectedMigrations.some(x => !/^\d{4}_[\w]+\.sql$/.test(x))) fail('BACKUP_TARGET_INVALID');
  const publicBytes = unb64(publicKeyBase64);
  const recipient = await crypto.subtle.importKey('spki', publicBytes,
    {name:'RSA-OAEP',hash:'SHA-256'}, false, ['encrypt']);
  if (recipient.algorithm.modulusLength < 3072) fail('BACKUP_KEY_TOO_SMALL');
  const recipientSha256 = await sha(publicBytes), id = crypto.randomUUID();
  const aadBase = `${FORMAT}\n1\n${id}\n${recipientSha256}`;
  const rawKey = crypto.getRandomValues(new Uint8Array(32));
  const key = await crypto.subtle.importKey('raw', rawKey, 'AES-GCM', false, ['encrypt']);
  const wrappedKey = b64(new Uint8Array(await crypto.subtle.encrypt(
    {name:'RSA-OAEP',label:enc.encode(aadBase)}, recipient, rawKey)));
  rawKey.fill(0);
  const noncePrefix = crypto.getRandomValues(new Uint8Array(8));
  let counter = 0;
  const seal = async (data, label) => {
    const iv = new Uint8Array(12); iv.set(noncePrefix);
    new DataView(iv.buffer).setUint32(8, counter++);
    const cipher = new Uint8Array(await crypto.subtle.encrypt(
      {name:'AES-GCM',iv,additionalData:enc.encode(`${aadBase}\n${label}`),tagLength:128}, key, data));
    return {iv:b64(iv),ciphertext:b64(cipher)};
  };
  const api = async (method,path,body,query) => {
    let value;
    try { value = await request({method,path,...(body ? {body} : {}),...(query ? {query} : {})}); }
    catch { fail('BACKUP_CLOUDFLARE_REQUEST_FAILED'); }
    return value;
  };
  const base = `/accounts/${accountId}`, dbPath = `${base}/d1/database/${databaseId}`;
  const metadata = await api('GET',dbPath);
  if (metadata?.success !== true || metadata.result?.name !== 'homeflow' || metadata.result?.version !== 'production') fail('BACKUP_DATABASE_IDENTITY_MISMATCH');
  const listObjects = async () => {
    const rows = [], seen = new Set(), cursors = new Set(); let cursor;
    do {
      const r = await api('GET',`${base}/r2/buckets/${bucketName}/objects`,null,
        {per_page:1000,...(cursor ? {cursor} : {})});
      if (r?.success !== true || !Array.isArray(r.result)) fail('BACKUP_R2_LIST_INVALID');
      for (const o of r.result) {
        if (!o || typeof o.key !== 'string' || !o.key || enc.encode(o.key).length > 1024 ||
            /[\u0000-\u001f]/.test(o.key) || o.key.split('/').some(p => p === '.' || p === '..') ||
            seen.has(o.key) || !Number.isSafeInteger(o.size) || o.size < 0 || o.size > MAX_OBJECT ||
            typeof o.etag !== 'string' || o.ssec === true ||
            (o.storage_class && o.storage_class !== 'Standard')) fail('BACKUP_R2_OBJECT_UNSUPPORTED');
        seen.add(o.key); rows.push(o);
      }
      if (rows.length > MAX_OBJECTS || rows.reduce((n,o) => n + o.size,0) > MAX_TOTAL) fail('BACKUP_R2_LIMIT_EXCEEDED');
      if (!r.result_info?.is_truncated && !r.result_info?.cursor) {
        if (r.result.length === 1000 && r.result_info?.is_truncated !== false) fail('BACKUP_R2_PAGINATION_UNPROVEN');
        break;
      }
      cursor = r.result_info.cursor;
      if (typeof cursor !== 'string' || !cursor || cursors.has(cursor)) fail('BACKUP_R2_CURSOR_INVALID');
      cursors.add(cursor);
    } while (true);
    return rows.sort((a,b) => a.key < b.key ? -1 : a.key > b.key ? 1 : 0);
  };
  const inventory = await listObjects();
  let state = (await api('POST',`${dbPath}/export`,{output_format:'polling'}))?.result;
  const bookmark = state?.at_bookmark;
  if (typeof bookmark !== 'string' || !bookmark) fail('BACKUP_EXPORT_BOOKMARK_MISSING');
  for (let attempt=0; state?.status !== 'complete' && state?.status !== 'error' && attempt<40; attempt++) {
    await pause(1000);
    state = (await api('POST',`${dbPath}/export`,{output_format:'polling',current_bookmark:bookmark}))?.result;
  }
  if (state?.status !== 'complete' || typeof state?.result?.signed_url !== 'string') fail('BACKUP_EXPORT_INCOMPLETE');
  const url = new URL(state.result.signed_url);
  if (url.protocol !== 'https:' || url.username || url.password) fail('BACKUP_EXPORT_URL_INVALID');
  let response;
  // The API connector intentionally cannot download from the R2 data host.
  // In that environment seal a short-lived ticket; the offline companion
  // downloads it without exposing its signed URL, then verifies and reseals.
  if (deferSqlDownload) response = new Response(JSON.stringify({signed_url:url.href}));
  else try { response = await fetcher(url.href,{redirect:'manual',signal:AbortSignal.timeout(60000)}); }
  catch { fail('BACKUP_EXPORT_DOWNLOAD_TRANSPORT_FAILED'); }
  if (!response.ok || !response.body) fail('BACKUP_EXPORT_DOWNLOAD_HTTP_'+response.status);
  const reader = response.body.getReader(), parts = []; let sqlBytes = 0;
  try {
    while (true) {
      let next;
      try { next = await reader.read(); } catch { fail('BACKUP_EXPORT_STREAM_FAILED'); }
      const {value,done} = next; if (done) break;
      sqlBytes += value.byteLength;
      if (sqlBytes > MAX_SQL) { await reader.cancel(); fail('BACKUP_SQL_LIMIT_EXCEEDED'); }
      parts.push(value);
    }
  } finally { reader.releaseLock(); }
  if (sqlBytes < (deferSqlDownload ? 1 : 256) || sqlBytes + inventory.reduce((n,o)=>n+o.size,0) > MAX_TOTAL) fail('BACKUP_TOTAL_LIMIT_EXCEEDED');
  const sql = new Uint8Array(sqlBytes); let offset=0;
  for (const part of parts) { sql.set(part,offset); offset+=part.length; }
  const entries = [await seal(sql,'entry:0')];
  const sqlHash = await sha(sql);
  const objects = []; let mediaBytes=0;
  for (const object of inventory) {
    const pathKey = object.key.split('/').map(encodeURIComponent).join('/');
    const raw = await api('GET',`${base}/r2/buckets/${bucketName}/objects/${pathKey}`);
    const bytes = raw instanceof Uint8Array ? raw : raw instanceof ArrayBuffer ? new Uint8Array(raw) : null;
    if (!bytes || bytes.byteLength !== object.size) fail('BACKUP_R2_DOWNLOAD_MISMATCH');
    const index = entries.length;
    entries.push(await seal(bytes,`entry:${index}`));
    objects.push({key:object.key,entry:index,bytes:bytes.length,sha256:await sha(bytes),
      etag:object.etag,http_metadata:object.http_metadata??{},custom_metadata:object.custom_metadata??{},
      last_modified:object.last_modified??null,storage_class:object.storage_class??'Standard'});
    mediaBytes += bytes.length;
  }
  const after = await listObjects();
  const signature = rows => JSON.stringify(rows.map(o=>[o.key,o.etag,o.size,o.last_modified??null,o.http_metadata??{},o.custom_metadata??{}]));
  if (signature(inventory) !== signature(after)) fail('BACKUP_R2_CHANGED_DURING_CAPTURE');
  const manifest = {format:FORMAT,version:1,id,created_at:now(),source_commit:sourceCommit,
    stage:deferSqlDownload?'awaiting-sql-download':'complete',
    database:{name:'homeflow',kind:deferSqlDownload?'download-ticket':'sql',entry:0,bytes:sqlBytes,sha256:sqlHash,bookmark},
    bucket:{name:bucketName,inventory_stable:true,objects},expected_migrations:expectedMigrations};
  const manifestBytes = enc.encode(JSON.stringify(manifest));
  // Format v1 recovery accepts at most 2 MiB of authenticated metadata. Object
  // count/byte limits alone do not bound long keys and custom metadata; never
  // emit a successful backup that our recovery tool would reject.
  if (manifestBytes.byteLength > 2 * 1024 * 1024) fail('BACKUP_MANIFEST_LIMIT_EXCEEDED');
  const sealedManifest = await seal(manifestBytes,'manifest');
  const envelope={format:FORMAT,version:1,id,recipient_sha256:recipientSha256,
    key_algorithm:'RSA-OAEP-SHA256',data_algorithm:'AES-256-GCM',wrapped_key:wrappedKey,
    entries,manifest:sealedManifest};
  return {...(deferSqlDownload?{transfer_envelope:envelope}:{envelope}),summary:{created_at:manifest.created_at,
    stage:manifest.stage,...(deferSqlDownload?{}:{sql_bytes:sqlBytes}),media_objects:objects.length,
    media_bytes:mediaBytes,inventory_stable:true,production_writes:false}};
}
