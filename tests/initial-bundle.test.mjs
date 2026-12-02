import test from 'node:test'
import assert from 'node:assert/strict'
import {fileURLToPath} from 'node:url'
import {build} from 'vite'

test('production entry really defers optional panels and fits the initial asset budget',async()=>{
  const root=fileURLToPath(new URL('../',import.meta.url))
  // Inspect a real production compilation without changing dist or warming
  // panels in the page. The SW separately prepares all static files offline.
  const result=await build({root,logLevel:'silent',build:{write:false}})
  const output=(Array.isArray(result)?result:[result]).flatMap(bundle=>bundle.output)
  const manifestAsset=output.find(asset=>asset.fileName==='asset-manifest.json')
  assert.ok(manifestAsset,'the service worker needs the generated static graph')
  const manifest=JSON.parse(String(manifestAsset.source))
  const entry=manifest['index.html']
  assert.equal(entry.isEntry,true)
  const initial=new Set(),visit=key=>{
    if(initial.has(key))return
    initial.add(key)
    for(const dependency of manifest[key].imports||[])visit(dependency)
  }
  visit('index.html')
  const files=new Map(output.map(item=>[item.fileName,item]))
  const initialJs=[...initial].map(key=>files.get(manifest[key].file))
  const jsBytes=initialJs.reduce((sum,chunk)=>sum+Buffer.byteLength(chunk.code),0)
  const cssFiles=new Set([...initial].flatMap(key=>manifest[key].css||[]))
  const cssBytes=[...cssFiles].reduce((sum,name)=>sum+Buffer.byteLength(files.get(name).source),0)
  // Baseline: 550,954 JS bytes and 184,985 CSS bytes in the critical graph.
  // Budgets allow ordinary changes but forbid simply repartitioning that same
  // eager workload or masking Vite's 500 kB warning with a higher threshold.
  assert.ok(jsBytes<450_000,`initial JS ${jsBytes} bytes must stay below 450,000`)
  assert.ok(cssBytes<140_000,`initial CSS ${cssBytes} bytes must stay below 140,000`)
  const eagerModules=initialJs.flatMap(chunk=>Object.keys(chunk.modules))
  for(const component of ['ManagePage','BackupPanel','HouseholdPoints','PetHealthPanel','ProfileEditor','OAuthConsent']){
    assert.equal(eagerModules.some(id=>id.endsWith('/'+component+'.vue')),false,component+' must be deferred')
  }
  assert.equal(eagerModules.some(id=>id.includes('/node_modules/fflate/')),false,'ZIP belongs to the backup panel')
  for(const component of ['ManagePage','HouseholdPoints','PetHealthPanel','ProfileEditor','OAuthConsent']){
    const key='src/components/'+component+'.vue'
    assert.equal(manifest[key]?.isDynamicEntry,true,component+' is a real dynamic entry')
    assert.equal(initial.has(key),false)
  }
})
