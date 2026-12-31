// Build the offline report only from a full replay of the pinned inputs.
// The display gets a small subset of the checked values, never local paths,
// HTTP headers or the raw process environment.
import assert from 'node:assert/strict'
import {readFileSync,writeFileSync} from 'node:fs'
import {resolve} from 'node:path'
import {pathToFileURL} from 'node:url'
import {edge,inspectStudy} from './review.mjs'

const metrics=['p95','p99','p50','rate','first95','cpu','rss']
const engines=['vessel','standalone']

export function displayData({report,result}) {
  const {header,comparisons,summary}=report
  assert.equal(result.mode,'study','The comparison requires a full study')
  assert.equal(header.rounds,24)
  assert.equal(result.raw,report.sha256)
  assert.equal(result.input,header.input)
  const values={},pairs={}
  for(const [tag,entries] of Object.entries(summary)){
    values[tag]={}
    pairs[tag]={vessel:{},standalone:{}}
    const fields=metrics.filter(k=>k!=='rate'||tag!=='paced')
    for(const id of header.ids){
      const row=entries[id]
      const out=values[tag][id]={}
      assert.equal(row.failed,0)
      for(const k of fields){
        assert(Number.isFinite(row[k])&&row[k]>=0)
        out[k]=k==='cpu'&&row.cpuTicks<10?null:row[k]
      }
    }
    for(const arm of engines){
      for(const id of header.ids.filter(id=>id!==arm)){
        const record=pairs[tag][arm][id]={}
        for(const key of fields){
          const data=comparisons[tag][arm][id]
          assert(Object.hasOwn(data,key),'Missing paired metric '+key)
          const coarse=[arm,id].some(name=>values[tag][name][key]===null)
          record[key]=edge(coarse?null:data[key])
        }
      }
    }
  }
  const {candidate,control,commit,raw,input,traffic,regressions,watch,firstMs,compare}=result
  const {node,cores,rounds,builds}=header
  const versions={next:builds.next.versions.next,router:builds.router.versions['react-router'],
    start:builds.start.versions['@tanstack/react-start'],react:builds.vessel.versions.react}
  return {candidate,control,commit,raw,input,traffic,regressions,watch,firstMs,compare,
    node,cores,rounds,versions,values,pairs}
}

export function render(data) {
  const template=readFileSync(new URL('./report.html',import.meta.url),'utf8')
  const marker='<!--verified-study-->'
  assert.equal(template.split(marker).length,2)
  return template.replace(marker,()=>JSON.stringify(data).replaceAll('<','\\u003c'))
}

if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href){
  const [input,dir,digest,file,...extra]=process.argv.slice(2)
  assert(input&&dir&&digest&&file?.endsWith('.html')&&!extra.length,
    'Use report.mjs input study input-sha256 new-report.html')
  const study=await inspectStudy(resolve(input),resolve(dir),digest)
  const data=displayData(study)
  writeFileSync(file,render(data),{flag:'wx',mode:0o600})
  console.log('Wrote',file,'from trace',data.raw)
  if(data.regressions.length)process.exitCode=1
}
