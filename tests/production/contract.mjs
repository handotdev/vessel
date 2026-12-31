// The offline check should also fail if routing or compiler diagnostics
// were skipped. These reports cover the current pack and its V8 host.
import assert from 'node:assert/strict'

export function verifyContract(routing,compat,pins,browser){
  const {current,target}=pins
  const checkBuild=r=>{
    assert.equal(r.target,target)
    assert.equal(r.version,current.version)
    assert.equal(r.hostSha256,current.host)
    assert.match(r.build,/^[a-f0-9]{16}$/)
    assert.match(r.sha256,/^[a-f0-9]{64}$/)
    assert.match(r.js,/^V8 /)
  }
  for(const r of [routing,compat]){
    assert.equal(r.node,process.version)
    assert.equal(r.sdk,current.framework.integrity)
  }
  assert.ok(browser)
  assert.equal(routing.browser,browser)
  const policies=[]
  assert.equal(routing.policies.length,3)
  for(const policy of ['always','never','ignore']){
    const r=routing.policies.find(p=>p.policy===policy)
    checkBuild(r)
    assert.equal(r.prerender.pages,2)
    assert.ok(r.prerender.bytes>370000)
    assert.deepEqual(r.servers.map(s=>s.engine),['standalone','blood','node'])
    const expected=policy==='ignore'?132:153
    const statuses={}
    for(const row of r.servers){
      assert.equal(row.replies.length,expected)
      assert.deepEqual(row.replies,r.servers[0].replies)
      assert.deepEqual(row.visits,policy==='always'?['Docs','Missing','Failure','Failed form','Partner']:[])
    }
    for(const [method,path,accept,encoding,code,location] of r.servers[0].replies){
      assert.ok(['GET','POST','HEAD'].includes(method))
      assert.match(path,/^\//)
      assert.ok(['','text/html','application/vnd.vessel+json','application/vnd.bless+json'].includes(accept))
      assert.ok(['','identity','gzip'].includes(encoding))
      if([301,302,303,307,308].includes(code))assert.ok(location)
      else assert.equal(location,null)
      statuses[code]=(statuses[code]??0)+1
    }
    assert.deepEqual(statuses,{200:policy==='ignore'?63:72,301:1,302:1,303:4,307:16,308:policy==='ignore'?4:16,
      400:1,404:27,405:3,422:2,500:10})
    policies.push({policy,build:r.build,executable:r.sha256,expected,statuses})
  }
  assert.equal(new Set(policies.map(p=>p.executable)).size,3)
  assert.equal(new Set(policies.map(p=>p.build)).size,3)
  const last=policies.at(-1).executable
  assert.equal(routing.restored,last)
  assert.deepEqual(routing.rejections,['response header set-cookie','generateStaticParams','Duplicate, shadowed']
    .map(reason=>({reason,retained:last})))

  checkBuild(compat)
  assert.equal(compat.packaged,'packaged')
  assert.equal(compat.failures.length,5)
  for(const {previous,message} of compat.failures){
    assert.match(message,/Node\.js/)
    assert.equal(previous.length,2)
    assert.match(previous[0],/^[a-f0-9]{64}$/)
    assert.equal(previous[1],compat.sha256)
    assert.deepEqual(previous,compat.failures[0].previous)
  }
  const reasons=[/onShutdown.*shutdown/i,/readFileSync.*literal.*node:fs\/promises/,
    /node:net.*TCP.*fetch/,/worker_threads.*Node\.js.*worker/i]
  for(const [i,reason] of reasons.entries()){
    const {message}=compat.failures[i]
    assert.match(message,/app\/audit\/route\.ts → lib\/audit\.server\.ts/)
    assert.match(message,reason)
    assert.match(message,/npx vessel build --runtime node and npm start/)
  }
  assert.match(compat.failures[4].message,/Streaming HTML in app\/list\/page\.tsx \(\/list\)/)
  assert.match(compat.failures[4].message,/Multipart actions in app\/upload\/page\.tsx \(\/upload\)/)
  assert.deepEqual(compat.routes,[{path:'list',feature:'stream',state:'requires-node'},
    {path:'upload',feature:'multipart',state:'requires-node'}])
  return {policies,responses:policies.reduce((n,p)=>n+p.expected*3,0),
    rejected:routing.rejections.length+compat.failures.length,compatibilityExecutable:compat.sha256}
}
