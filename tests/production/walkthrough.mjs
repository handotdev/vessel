// Optional offline record of the guided demo. Screens and counters come
// from the same two runs. No request bodies, cookies, URLs or live assets.
import assert from 'node:assert/strict'
import { pathToFileURL } from 'node:url'

const chapters=[
  ['First visitor','The old tab stays open','Two visitors opened the original shop. Both servers answered a request before traffic moved to the executable. The first visitor still has the original page.'],
  ['First visitor','One save survives a restart','The proxy received the save response from B. It held that reply while B stopped. A and a fresh B both read Blue Hour before the browser got its reply.'],
  ['Second visitor','Two separate shelves','The second visitor saved After Rain. Each session returned only its own record. A separate anonymous read returned an empty shelf.'],
  ['First visitor','Back on the previous build','The first visitor reopened Saved picks after rollback. Blue Hour is still there. The third form submission was an intentional validation check, rejected with HTTP 422.'],
  ['Second visitor','The second save stays put','The first visitor removed Blue Hour and went Back. The second visitor still has After Rain on the original server.']
]

const css=`
*{box-sizing:border-box}
:root{--paper:#f8f6f0;--muted:#625f57;--line:#d1cec4;--ink:#1b1b18;--red:#b82f20}
body{margin:0;background:var(--paper);color:var(--ink);font:17px/1.5 "Helvetica Neue",Arial,sans-serif}
main{width:min(1250px,91%);margin:auto}
small,nav,label,code,dt,.proof,.track{font:600 12px/1.5 ui-monospace,"Courier New",monospace;letter-spacing:.04em}
small,nav,dt,.track{text-transform:uppercase}
header,nav,.switch,article,footer{display:flex;gap:18px}
header,nav{align-items:center;justify-content:space-between}
header{padding:21px 0;border-bottom:1px solid var(--ink)}
header strong{display:flex;align-items:center;gap:10px;font-size:20px;letter-spacing:-.045em}
header strong:before{content:"";width:31px;height:31px;border-radius:50%;background:radial-gradient(circle,var(--paper) 8%,var(--red) 9% 32%,var(--ink) 33% 47%,#484740 48% 51%,var(--ink) 52%)}
h1,h2,p,figure,dl,dd{margin:0}
h1{font-size:clamp(42px,6vw,86px);line-height:1.02;letter-spacing:-.065em;margin:32px 0 16px}
h2{font-size:clamp(28px,3vw,43px);line-height:1.02;letter-spacing:-.045em;margin:14px 0}
p{color:var(--muted);max-width:67ch}
.switch{flex-wrap:wrap;align-items:center;justify-content:space-between;margin:28px 0 0;padding:16px 0;border-top:1px solid var(--line)}
.switch label{display:inline-block;cursor:pointer;padding:8px 14px;border:1px solid var(--ink)}
.switch label+label{border-left:0}
input{position:absolute;clip-path:inset(100%)}
input:focus-visible#on~.switch label[for=on],input:focus-visible#off~.switch label[for=off]{outline:3px solid var(--red);outline-offset:4px}
#on:checked~.switch label[for=on],#off:checked~.switch label[for=off]{background:var(--ink);color:var(--paper)}
#on:checked~.off,#off:checked~.on{display:none}
nav{flex-wrap:wrap;gap:8px 19px}a{color:inherit;text-decoration-thickness:1px;text-underline-offset:4px}
a:hover{color:var(--red)}
article{align-items:flex-start;padding:35px 0;gap:5%;border-top:1px solid var(--ink)}
aside{flex:0 0 31%}
.track{color:var(--red)}
figure{flex:1;min-width:0}
img{display:block;width:100%;height:auto;border:1px solid var(--line)}
.proof{margin-top:22px;padding-top:12px;border-top:1px solid var(--line);color:var(--muted)}
.proof b{display:block;color:var(--ink);margin-bottom:3px}
footer{align-items:flex-start;justify-content:space-between;flex-wrap:wrap;border-top:1px solid var(--ink);padding:25px 0 50px}
footer p{font-size:15px}dt{margin-top:12px;color:var(--muted)}dd{font-size:14px;overflow-wrap:anywhere}
dl{flex:1;min-width:min(330px,100%)}footer>div{flex:0 1 480px}
@media(max-width:820px){article{display:block;padding:24px 0}figure{margin-top:20px}.proof{margin-top:15px}.switch,nav{font-size:11px}nav{gap:9px 16px}header small{text-align:right}body{font-size:16px}}
@media print{.switch,input{display:none}article,footer{break-inside:avoid}main{width:100%}.proof{font-size:10px}}
`

function tab(row,shots){
  assert.equal(shots.length,6)
  assert.deepEqual(shots.map(f=>f.posts),[0,0,1,2,3,4])
  assert.ok(shots.every(f=>f.js===row.js&&f.posts===f.forwarded))
  assert.ok(shots[1].a>0&&shots[1].b>0)
  assert.ok(row.writerLostBeforeBrowserAck)
  assert.deepEqual([row.proxy.posts,row.proxy.forwardedPosts,row.executions],[9,9,9])
  assert.deepEqual([row.proxy.failed,row.proxy.incomplete,row.proxy.wrongEngine],[Number(row.lostBeforeHeaders),0,0])
  assert.deepEqual([row.preparedSessions,row.firstSaves],[2,2])
  assert.equal(row.statuses['POST / 502']??0,Number(row.lostBeforeHeaders))
  const images=shots.filter(f=>f.image)
  assert.equal(images.length,chapters.length)
  const mode=row.js?'on':'off'
  const steps=chapters.map(([visitor,title,body],index)=>{
    if(index===1&&row.lostBeforeHeaders){
      title='One click, a 502 and a saved record'
      body='B committed Blue Hour and stopped before sending headers. The browser got a 502. Both A and the replacement B found the save. A fresh GET restored this view.'
    }
    const {image}=images[index]
    assert.match(image,/^iVBORw0KGgo[a-zA-Z0-9+/]*={0,2}$/)
    const {posts,forwarded,a,b}=index===0?shots[1]:images[index]
    return `<article id="${mode}-${index+1}"><aside>
    <div class="track">0${index+1} / ${visitor}</div><h2>${title}</h2><p>${body}</p>
    <div class="proof"><b>${posts} submitted · ${forwarded} forwarded</b>Upstream replies &nbsp; A ${a} &nbsp; B ${b}</div></aside>
    <figure><img alt="${visitor}, ${title.toLowerCase()}. JavaScript ${mode}." src="data:image/png;base64,${image}"></figure></article>`
  })
  return `<section class="${mode}" aria-label="JavaScript ${mode}">${steps.join('')}
  <footer><div><small>JavaScript ${mode} / Final checks</small><h2>${row.proxy.posts} submissions<br>${row.proxy.forwardedPosts} forwards<br>${row.executions} actions</h2>
  <p>The last five submissions checked a new account revision, a duplicate intent, a stale edit, validation and logout. Only one revision committed. Both logout and session expiry blocked later reads.</p></div>
  <dl><dt>Traffic through the local proxy</dt><dd>${row.proxy.completed} complete replies · ${row.proxy.incomplete} interrupted</dd>
  <dt>How to read the counters</dt><dd>Counts include browser requests and test probes. The proxy served versioned assets directly. The last five account submissions follow the screenshots.</dd>
  <dt>What this confirms</dt><dd>${row.lostBeforeHeaders?
    'The proxy returned one 502 after the writer stopped. The browser recovered with a read and sent no second save.':
    'A process stopped after the proxy got a response. Separate tests interrupt a write before and after the database commit.'}</dd></dl>
  </footer></section>`
}

const escape=value=>String(value).replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;')
export function walkthrough(report,frames){
  const {A,B}=report.builds
  assert.equal(frames.length,12)
  assert.deepEqual(report.cases.map(r=>r.js),[true,false])
  assert.match(B.executable,/^[0-9a-f]{64}$/)
  if(report.replay){
    assert.equal(report.replay.qualifies,false)
    assert.equal(B.verified.prerenderDisabled,true)
    assert.equal(B.verified.sha256,B.executable)
    assert.match(report.replay.comparison,/^[0-9a-f]{64}$/)
  }
  return `<!doctype html><html lang="en"><head><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src data:; style-src 'unsafe-inline'; base-uri 'none'">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>Vessel / Record shop rehearsal</title><style>${css}</style></head>
<body><main id="top"><header><strong>Vessel</strong><small>Release rehearsal / ${escape(report.target)} / Local</small></header>
<h1>One save, two runtimes.</h1>
<p>Follow two visitors from Blood + Node.js (A) to Blood + V8 (B) and back. ${report.isolated?
  'B ran in a Linux container with only its executable and six system libraries.':'B ran in a directory containing only its executable.'}</p>
<input id="on" name="run" type="radio" checked><input id="off" name="run" type="radio">
<div class="switch"><div><label for="on">JavaScript on</label><label for="off">JavaScript off</label></div>
<nav aria-label="Run details"><span>A / ${escape(A.version)}</span><span>B / ${escape(B.version)}</span></nav></div>
${report.cases.map(row=>tab(row,frames.filter(f=>f.js===row.js))).join('')}
<footer><dl><dt>Server B / Executable SHA-256</dt><dd><code>${B.executable}</code></dd>
${report.replay?'<dt>Live rendering / Comparison SHA-256</dt><dd><code>'+report.replay.comparison+'</code></dd>':''}
<dt>Recorded locally</dt><dd>${escape(report.browser)} ${escape(report.version)} · ${escape(report.finished)}</dd></dl>
<a href="#top">Back to top</a></footer></main></body></html>`
}

export async function verifyWalkthrough(browser,path){
  const context=await browser.newContext({javaScriptEnabled:false})
  const url=pathToFileURL(path).href
  try{
    const page=await context.newPage()
    const outside=[]
    page.on('request',req=>{
      if(req.url()!==url&&!req.url().startsWith('data:'))outside.push(new URL(req.url()).protocol)
    })
    await page.goto(url)
    assert.equal(await page.locator('script').count(),0)
    for(const width of [1440,390,320]){
      await page.setViewportSize({width,height:900})
      for(const mode of ['on','off']){
        await page.locator('label[for='+mode+']').click()
        await page.locator('section.'+mode).waitFor()
        assert.equal(await page.locator('section:visible article').count(),5)
        assert.equal(await page.locator('section:visible img').count(),5)
        assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=window.innerWidth&&
          [...document.images].every(image=>image.complete&&image.naturalWidth>0)),'Check walkthrough at '+width+'px')
      }
    }
    assert.deepEqual(outside,[])
  }finally{await context.close()}
}
