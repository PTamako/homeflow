import {json,readBody} from './security.js'

export const jstNotificationDay=(now=Date.now())=>
  new Date(now+9*3600000).toISOString().slice(0,10)

const PAGE_SIZE=5
const UUID=/^[0-9a-f-]{36}$/i
const CURSOR=/^(?:[01]\|)?\d{4}-\d\d-\d\d \d\d:\d\d:\d\d\|[0-9a-f-]{36}$/i
// Financial reminders lead the received inbox across pages, not just within
// the first five visible items. Household/recipient filters stay unchanged.
const LEDGER_KEY=/^scheduled:system:(?:kakeibo:|prepaid-(?:low|high)-balance-|credit-card-spending-)/
const noticePriority=item=>item.kind==='system'&&LEDGER_KEY.test(item.dedupeKey||'')?0:1

// The retired lower-limit milestone fired at amount >= lower, the opposite of
// the current below-lower condition. Hide those false alarms even when already
// read or pushed, while retaining stored history and annual delivery markers.
// Apply before pagination and consistently to counts, focus and read actions.
const retiredLowerKey='scheduled:system:credit-card-spending-lower-'
const belowLowerKey=retiredLowerKey+'below-'
// Exact prefixes avoid D1's bounded LIKE/GLOB pattern length.
const visibleNoticeSql=(prefix='')=>`NOT (${prefix}kind='system'
  AND substr(COALESCE(${prefix}dedupe_key,''),1,${retiredLowerKey.length})='${retiredLowerKey}'
  AND substr(COALESCE(${prefix}dedupe_key,''),1,${belowLowerKey.length})<>'${belowLowerKey}')`

// One record per *logical* push, not per subscribed device.
export async function saveNotification(db,item){
  const day=item.localDay||jstNotificationDay()
  const status=item.sentDevices>0
    ?(item.failedDevices>0?'partial':'sent'):
    item.failedDevices>0?'failed':item.deliveryReason==='quiet'?'quiet':'app_only'
  await db.prepare(`INSERT INTO notification_inbox
    (id,household_id,sender_user_id,recipient_user_id,kind,source_id,title,message,
      delivery_status,sent_devices,failed_devices,local_day,dedupe_key,last_completion_key)
    VALUES(?1,?2,?3,?4,?5,?6,?7,?8,?9,?10,?11,?12,?13,?15)
    -- The first write reserves the inbox ID before Push is sent. A second write
    -- with that same ID must update its sent/failed counts even when
    -- dedupe_key is NULL (family messages and one-off task notifications).
    -- Catch both primary-key and logical-dedupe conflicts without changing ID.
    ON CONFLICT DO UPDATE SET
      sender_user_id=CASE WHEN ?14=1 THEN excluded.sender_user_id ELSE notification_inbox.sender_user_id END,
      title=CASE WHEN ?14=1 THEN excluded.title ELSE notification_inbox.title END,
      message=CASE WHEN ?14=1 THEN excluded.message ELSE notification_inbox.message END,
      created_at=CASE WHEN ?14=1 AND ?15 IS NOT NULL AND
        COALESCE(notification_inbox.last_completion_key,'')<>?15
        THEN CURRENT_TIMESTAMP ELSE notification_inbox.created_at END,
      -- A NEW completion in the same inbox row is unread for its recipient.
      -- Reconciliation for the SAME completion key cannot clear read_at again.
      read_at=CASE WHEN ?14=1 AND ?16=1 AND ?15 IS NOT NULL AND
        COALESCE(notification_inbox.last_completion_key,'')<>?15
        THEN NULL ELSE notification_inbox.read_at END,
      last_completion_key=CASE WHEN ?14=1 AND ?15 IS NOT NULL
        THEN ?15 ELSE notification_inbox.last_completion_key END,
      delivery_status=CASE WHEN
        (notification_inbox.sent_devices>0 OR notification_inbox.failed_devices>0)
        AND excluded.sent_devices=0 AND excluded.failed_devices=0
        THEN notification_inbox.delivery_status ELSE excluded.delivery_status END,
      sent_devices=MAX(notification_inbox.sent_devices,excluded.sent_devices),
      failed_devices=CASE WHEN excluded.sent_devices=0 AND excluded.failed_devices=0
        THEN notification_inbox.failed_devices ELSE excluded.failed_devices END`)
    .bind(item.id,item.householdId,item.senderId||null,item.recipientId,
      item.kind,item.sourceId||null,String(item.title||'').slice(0,90),
      String(item.message||'').slice(0,160),status,
      item.sentDevices||0,item.failedDevices||0,day,item.dedupeKey||null,
      item.mergeCompletion?1:0,item.completionKey||null,item.unreadOnCompletion?1:0).run()
}

// Scheduled reminders are insert-once for each member/day/occurrence.
// Hourly quiet-hour catch-up must never rewrite the same inbox row, reset
// completion text or read state, or bump household revisions on a no-op.
export async function ensureScheduledNotification(db,item){
  const status=item.deliveryReason==='quiet'?'quiet':'app_only'
  const result=await db.prepare(`INSERT INTO notification_inbox
    (id,household_id,sender_user_id,recipient_user_id,kind,source_id,title,message,
     delivery_status,sent_devices,failed_devices,local_day,dedupe_key)
    VALUES(?1,?2,NULL,?3,?4,?5,?6,?7,?8,0,0,?9,?10)
    ON CONFLICT DO NOTHING`)
    .bind(item.id,item.householdId,item.recipientId,item.kind,item.sourceId||null,
      String(item.title||'').slice(0,90),String(item.message||'').slice(0,160),
      status,item.localDay,item.dedupeKey).run()
  return Number(result.meta?.changes||0)===1
}

// During hourly catch-up, one indexed lookup avoids repeating an INSERT
// for every already-registered event. The INSERT remains the concurrency guard
// if a different Worker creates an event after this snapshot.
export async function existingScheduledDedupeKeys(db,householdId,recipientId,localDay){
  const {results=[]}=await db.prepare(`SELECT dedupe_key FROM notification_inbox
    WHERE household_id=?1 AND recipient_user_id=?2 AND local_day=?3
      AND dedupe_key LIKE 'scheduled:%'
    ORDER BY created_at DESC,id DESC LIMIT 1000`)
    .bind(householdId,recipientId,localDay).all()
  return new Set(results.map(row=>row.dedupe_key).filter(Boolean))
}

// Find this recipient's scheduled reminder for the same task occurrence. A
// completion may update that inbox row without suppressing the separate Push.
// This lookup is limited to a recipient's current-day indexed inbox entries.
export async function findScheduledNotification(db,{householdId,recipientId,kind,sourceId,periodOn=null,localDay=jstNotificationDay()}){
  const prefix='scheduled:'+kind+':'+sourceId+':'+
    (kind==='routine'&&periodOn?periodOn+':':'')
  return db.prepare(`SELECT id,dedupe_key AS dedupeKey FROM notification_inbox
    WHERE household_id=?1 AND recipient_user_id=?2 AND local_day=?3
      AND kind=?4 AND source_id=?5
      AND substr(dedupe_key,1,length(?6))=?6
    ORDER BY created_at DESC,id DESC LIMIT 1`)
    .bind(householdId,recipientId,localDay,kind,sourceId,prefix).first()
}

// Called in the existing 06:00 JST schedule, not on every page request.
export async function purgeOldNotifications(db,now=Date.now()){
  // An unread credit-card alert held by quiet hours or a failed Push keeps its
  // original ID for bounded catch-up. Other notifications remain daily-only.
  return db.prepare(`DELETE FROM notification_inbox WHERE local_day<?1
    AND NOT (kind='system' AND COALESCE(dedupe_key,'') LIKE 'scheduled:system:credit-card-spending-%'
      AND sent_devices=0 AND read_at IS NULL AND local_day>=date(?1,'-7 days'))`)
    .bind(jstNotificationDay(now)).run()
}
export async function notificationsRoute(request,db,path,session){
  const day=jstNotificationDay()
  // Small, authenticated, account-scoped query for iOS home-screen badge sync.
  // Also used by the service worker after a Push event; no full inbox scan.
  if(path==='/api/notifications/badge'){
    if(request.method!=='GET')return json({error:'method_not_allowed'},405)
    const summary=await db.prepare(`SELECT COUNT(*) AS count FROM notification_inbox
      WHERE household_id=?1 AND recipient_user_id=?2 AND local_day=?3
        AND read_at IS NULL AND ${visibleNoticeSql()}`).bind(session.household_id,session.user_id,day).first()
    return json({day,unreadCount:Number(summary?.count||0)})
  }
  // One click marks every unread notice in today's inbox, including unloaded pages.
  // Never change a sender-only copy or another household member's read state.
  if(path==='/api/notifications/today/read-all'){
    if(request.method!=='POST')return json({error:'method_not_allowed'},405)
    const updated=await db.prepare(`UPDATE notification_inbox
      SET read_at=CURRENT_TIMESTAMP
      WHERE household_id=?1 AND recipient_user_id=?2 AND local_day=?3
        AND read_at IS NULL AND ${visibleNoticeSql()}`)
      .bind(session.household_id,session.user_id,day).run()
    const remaining=await db.prepare(`SELECT COUNT(*) AS count FROM notification_inbox
      WHERE household_id=?1 AND recipient_user_id=?2 AND local_day=?3
        AND read_at IS NULL AND ${visibleNoticeSql()}`)
      .bind(session.household_id,session.user_id,day).first()
    return json({ok:true,markedCount:Number(updated.meta?.changes||0),
      unreadCount:Number(remaining?.count||0)})
  }
  if(path==='/api/notifications/today'&&request.method==='GET'){
    const params=new URL(request.url).searchParams
    const view=params.get('view')||'received'
    if(view!=='received'&&view!=='sent')return json({error:'invalid_input'},400)
    const before=params.get('before')
    if(before&&!CURSOR.test(before))return json({error:'invalid_input'},400)
    const focus=params.get('focus')
    if(focus&&(view!=='received'||!UUID.test(focus)))return json({error:'invalid_input'},400)
    const cursorParts=before?.split('|')||[]
    const beforeRank=cursorParts.length===3?Number(cursorParts[0]):1
    const beforeAt=cursorParts.length===3?cursorParts[1]:cursorParts[0]||null
    const beforeId=cursorParts.length===3?cursorParts[2]:cursorParts[1]||null
    const column=view==='sent'?'n.sender_user_id':'n.recipient_user_id'
    const prioritySql=`CASE WHEN n.kind='system' AND (
      n.dedupe_key LIKE 'scheduled:system:kakeibo:%'
      OR n.dedupe_key LIKE 'scheduled:system:prepaid-low-balance-%'
      OR n.dedupe_key LIKE 'scheduled:system:prepaid-high-balance-%'
      OR n.dedupe_key LIKE 'scheduled:system:credit-card-spending-%'
      ) THEN 0 ELSE 1 END`
    const beforeWhere=view==='received'
      ?`AND (${prioritySql}>?4 OR (${prioritySql}=?4 AND
          (n.created_at<?5 OR (n.created_at=?5 AND n.id<?6))))`
      :'AND (n.created_at<?4 OR (n.created_at=?4 AND n.id<?5))'
    const orderBy=view==='received'
      ?`${prioritySql} ASC,n.created_at DESC,n.id DESC`
      :'n.created_at DESC,n.id DESC'
    const select=`SELECT n.id,n.kind,n.source_id AS sourceId,n.dedupe_key AS dedupeKey,n.title,n.message,
       n.delivery_status AS deliveryStatus,n.sent_devices AS sentDevices,
       n.failed_devices AS failedDevices,n.created_at AS createdAt,
       n.read_at AS readAt,n.last_completion_key AS lastCompletionKey,
       n.sender_user_id AS senderUserId,
       n.recipient_user_id AS recipientUserId,
       COALESCE(s.login_name,'系统') AS senderName,r.login_name AS recipientName
       FROM notification_inbox n
       LEFT JOIN users s ON s.id=n.sender_user_id
       JOIN users r ON r.id=n.recipient_user_id`
    const sql=`${select}
       WHERE n.household_id=?1 AND n.local_day=?2 AND ${column}=?3
       AND ${visibleNoticeSql('n.')}
       ${view==='sent'?"AND (n.dedupe_key IS NULL OR n.dedupe_key NOT LIKE 'lottery:%' OR n.recipient_user_id<>n.sender_user_id)":''}
       ${before?beforeWhere:''}
       ORDER BY ${orderBy} LIMIT 6`
    const query=db.prepare(sql).bind(...(before?
      view==='received'
        ?[session.household_id,day,session.user_id,beforeRank,beforeAt,beforeId]
        :[session.household_id,day,session.user_id,beforeAt,beforeId]:
      [session.household_id,day,session.user_id]))
    const unread=db.prepare(`SELECT COUNT(*) AS count FROM notification_inbox
      WHERE household_id=?1 AND recipient_user_id=?2 AND local_day=?3
        AND read_at IS NULL AND ${visibleNoticeSql()}`)
      .bind(session.household_id,session.user_id,day)
    // The extra lookup runs only for a clicked push deep-link, not regular page loads.
    const focused=focus?db.prepare(`${select}
      WHERE n.id=?1 AND n.household_id=?2 AND n.recipient_user_id=?3
        AND n.local_day=?4 AND ${visibleNoticeSql('n.')} LIMIT 1`)
      .bind(focus,session.household_id,session.user_id,day):null
    const [result,summary,focusResult]=await db.batch(focused?[query,unread,focused]:[query,unread])
    const rows=result.results||[],items=rows.slice(0,PAGE_SIZE)
    const last=items[items.length-1]
    return json({day,view,items,unreadCount:Number(summary.results?.[0]?.count||0),
      focusItem:focusResult?.results?.[0]||null,
      nextCursor:rows.length>PAGE_SIZE&&last?
         (view==='received'?noticePriority(last)+'|':'')+last.createdAt+'|'+last.id:null})
  }
  const match=path.match(/^\/api\/notifications\/([0-9a-f-]{36})\/(read|unread)$/i)
  if(match&&request.method==='POST'){
    if(!UUID.test(match[1]))return json({error:'invalid_input'},400)
    const markUnread=match[2].toLowerCase()==='unread'
    // An in-app read belongs to the EXACT notification revision the recipient saw.
    // Scheduled reminders can be replaced by a newly completed task in the same
    // inbox row; a stale click must not silently read that new completion.
    const guarded=(request.headers.get('content-type')||'').includes('application/json')
    let expectedCompletionKey=null
    if(guarded){
      const payload=await readBody(request)
      if(!payload||!Object.hasOwn(payload,'expectedCompletionKey')||
        !(payload.expectedCompletionKey===null||
          (typeof payload.expectedCompletionKey==='string'&&payload.expectedCompletionKey.length<=160)))
        return json({error:'invalid_input'},400)
      expectedCompletionKey=payload.expectedCompletionKey
    }
    // Both state transitions are limited to today's inbox row for the signed-in
    // recipient. The sender cannot change another household member's read status.
    const result=await db.prepare(`UPDATE notification_inbox
      SET read_at=${markUnread?'NULL':'COALESCE(read_at,CURRENT_TIMESTAMP)'}
      WHERE id=?1 AND household_id=?2 AND recipient_user_id=?3
      AND local_day=?4 AND ${visibleNoticeSql()}
      ${guarded?"AND COALESCE(last_completion_key,'')=?5":''}`)
      .bind(match[1],session.household_id,session.user_id,day,
        ...(guarded?[expectedCompletionKey||'']:[])).run()
    // Do not acknowledge a stale click as success. The UI will refresh the
    // current row and invite the user to review the new completion.
    if(!result.meta?.changes)return json({error:guarded?'notification_changed':'not_found'},guarded?409:404)
    const count=await db.prepare(`SELECT COUNT(*) AS count FROM notification_inbox
      WHERE household_id=?1 AND recipient_user_id=?2 AND local_day=?3
        AND read_at IS NULL AND ${visibleNoticeSql()}`)
      .bind(session.household_id,session.user_id,day).first()
    return json({ok:true,notificationId:match[1],read:!markUnread,unreadCount:Number(count?.count||0)})
  }
  return json({error:'not_found'},404)
}
