import test from 'node:test'
import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'

const backup=readFileSync(new URL('../src/components/BackupPanel.vue',import.meta.url),'utf8')
const template=backup.slice(backup.indexOf('<template>'),backup.indexOf('</template>')+11)
const style=backup.slice(backup.lastIndexOf('<style scoped>'))

test('backup page has two compact action areas rather than inline buttons embedded in paragraphs',()=>{
 assert.match(template,/<h2 id="backup-title" class="backup-title"/)
 assert.equal((template.match(/class="backup-section"/g)||[]).length,2)
 assert.match(template,/<h3>下载备份<\/h3>/)
 assert.match(template,/<EditBottomSheet v-if="restoreSheetOpen" title="恢复备份"/)
 assert.match(template,/class="backup-download" :disabled="pending" @click="exportArchive"/)
 assert.match(template,/class="backup-file-picker"/)
 assert.match(template,/@change="selectArchiveFile"/)
 assert.doesNotMatch(template,/<p[^>]*>[^<]*<button/)
})

test('less prominent file chooser remains accessible and shows the chosen filename',()=>{
 assert.match(template,/<input class="backup-file-native" type="file"/)
 assert.match(template,/aria-label="选择 HomeFlow 备份文件"/)
 assert.match(template,/:disabled="pending"/)
 assert.match(template,/selectedFile\?\.name\|\|'未选择文件'/)
 assert.match(style,/\.backup-file-native\{position:absolute;inset:0/)
 assert.match(style,/opacity:0;cursor:pointer/)
 assert.match(style,/\.backup-file-row\{display:flex;align-items:center;gap:10px;min-width:0\}/)
 assert.match(style,/\.backup-file-name\{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis/)
 assert.match(style,/min-height:44px/)
})

test('essential recovery warnings remain available without flooding the main UI',()=>{
 assert.match(template,/<h2 id="backup-title" class="backup-title"/)
 assert.match(template,/class="backup-help-trigger" aria-label="查看备份与恢复说明"/)
 assert.match(template,/:aria-expanded="helpOpen" @click="helpOpen=!helpOpen"/)
 assert.match(template,/<div v-if="helpOpen" id="backup-help-popover" class="backup-help-popover" role="note">/)
 assert.doesNotMatch(template,/<details class="backup-notes">/)
 assert.match(style,/\.backup-help-glyph\{display:inline-flex;align-items:center;justify-content:center;/)
 assert.match(style,/\.backup-help-popover\{position:absolute;top:calc\(100% \+ 6px\);right:0;/)
 assert.match(style,/\.backup-heading\{position:relative;display:flex;/)
 assert.match(style,/\.backup-help\{position:static;display:inline-flex;/)
 assert.match(style,/width:min\(310px,100%\);box-sizing:border-box;/)
 assert.match(backup,/document\.addEventListener\('pointerdown',closeHelpOnOutside\)/)
 assert.match(backup,/document\.addEventListener\('keydown',closeHelpOnEscape\)/)
 assert.match(template,/恢复不会覆盖原记录/)
 assert.match(template,/两位家庭成员需各自备份/)
 assert.match(template,/不含密码与未同步任务/)
 assert.match(template,/<div v-if="preview" class="backup-preview">/)
 assert.match(template,/previewRecordCount/)
 assert.match(template,/previewPhotoCount/)
 assert.match(template,/class="backup-restore" :disabled="pending" @click="restore"/)
 assert.match(backup,/title:'确认恢复备份',confirmLabel:'开始恢复'/)
 assert.match(backup,/await confirmAction\(\{/)
 assert.doesNotMatch(backup,/if\(!confirm\(/)
 const requests=[...backup.matchAll(/await api\((chunk\.single\?'\/portable\/restore-single':'\/portable\/restore'),'POST',\{\.\.\.chunk,(preview|confirm):true\}\)/g)]
 assert.deepEqual(requests.map(match=>match[2]),['preview','confirm'])
 assert.equal(new Set(requests.map(match=>match[1])).size,1,'preview and confirmation select the same chunk route')
 const previewCode=backup.slice(backup.indexOf('async function chooseArchive('),backup.indexOf('async function restore()'))
 assert.doesNotMatch(previewCode,/confirm:true|\/api\/media\/upload/,'choosing a file only previews records')
 // The real SQLite tests cover readOnly=true, zero preview writes and
 // idempotent confirmation on both ordinary and large single-trip routes.
})

test('backup reads legacy local photos but restores photos only to private cloud',()=>{
 assert.match(backup,/listLocalPhotos\(props.userId,id\)/)
 assert.doesNotMatch(backup,/restoreLocalPhoto\(/)
 assert.match(backup,/\/api\/media\/upload\?memoryId=/)
 assert.match(backup,/restoreKey/)
 assert.match(backup,/snapshot.format!=='homeflow.portable'/)
 assert.match(backup,/zipSync\(files,\{level:0\}\)/)
 assert.match(backup,/unzipSync\(raw,/)
 assert.match(backup,/PageToast :toast="toast"/)
})

test('backup download entry is concise, with details only in the help popover',()=>{
  assert.doesNotMatch(template,/<p class="backup-caption">备份当前账号及可访问的云端照片/)
  assert.doesNotMatch(template,/请先同步待办/)
  assert.match(template,/<h3>下载备份<\/h3>/)
  assert.match(template,/<p>包含当前账号可读取的云端及旧本机照片/)
  assert.match(template,/不含密码与未同步任务/)
})
