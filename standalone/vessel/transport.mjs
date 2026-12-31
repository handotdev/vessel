// Materialize only the chosen runtime features over the common listener.
// Every replacement is checked to flag drift in the shared sources.
import {replace} from './shared.mjs'
const select={
  vector:['file'],direct:['reply'],mapped:['file','reply'],
  paths:['path'],prefix:['head'],parser:['path','head'],
  wired:['path','head','file','reply']
}
export const transports=Object.keys(select)
export function transport(variant,code,bridge,read,recipe){
  const options=select[variant]??[]
  const has=key=>options.includes(key)
  let server=code['transport.blood'],asset=code['static.blood']
  if(variant==='wired'){
    code['snapshots.blood']=read('snapshots.blood')
    let routes=replace(code['routes.blood'],'pub struct Routes {',
      'pub struct Routes {\n    pages: Map<str, Snapshot> = Map.new(),')
    routes=replace(routes,'            if kind == "dev" {',
      '            if kind == "snapshot" { continue }\n            if kind == "dev" {')
    code['routes.blood']=routes
    server=replace(server,'    asset: u64 = 0,','    download: PublicReply = PublicReply {},\n    asset: u64 = 0,')
    server=replace(server,'    c.asset = 0\n    c.offset = 0','    c.download = PublicReply {}\n    c.asset = 0\n    c.offset = 0')
    server=replace(server,'direct(runtime.routes, mut c) { c.status = 200; return }',
      'direct(runtime.routes, mut c) { return }')
    server=replace(server,'    c.route_ns = std.sys.Clock.now() - before',
      '    if serve_snapshot(runtime.routes, mut c, end) { c.inbuf.consume(end); return }\n'+
      '    select_download(runtime.routes, mut c, end)\n'+
      '    c.route_ns = std.sys.Clock.now() - before')
  }
  if(has('file')||has('reply')){
    bridge['queue.c']+='\n'+read('write.c')
    recipe=replace(recipe,'"bless_release"]','"bless_release", "vessel_write_reply", "vessel_write_file"]')
    code['embedded.blood']=replace(code['embedded.blood'],'    fn release()',
      '    fn write_reply(fd: i32) -> i64 = "vessel_write_reply"\n'+
      '    fn write_file(fd: i32, id: u64, offset: u64, amount: u64, prefix: [u8]) -> i64 = "vessel_write_file"\n'+
      '    fn release()')
  }
  if(has('file')){
    const writer=read('file.blood')
    if(variant==='wired'){
      // The mapped writer uses an exclusive end. Continue to give it the
      // full size for snapshots and for each unmodified 200 response.
      const slice=replace(writer,'let total = Embedded.size(c.asset)',
        'let total = if c.download.status == 206 { c.download.end } else { Embedded.size(c.asset) }')
      asset=replace(asset,/^[^]*?(?=test "gzip agreement")/,
        read('downloads.blood')+'\n'+read('prefix.blood')+'\n'+slice+'\n')
    }else{
      asset=replace(asset,/pub fn next_block\([^]*?(?=\/\/ Both kinds of reply)/,writer+'\n')
      asset=replace(asset,'        if !next_block(mut c) { return false }\n','')
    }
    server=replace(server,'c.phase != WAIT && c.to_client.len() > 0','c.phase != WAIT && (c.to_client.len() > 0 || c.asset != 0)')
    server=replace(server,/        if c.asset != 0 \{\n            if !next_block[^]*?            continue\n        \}\n/,'')
    server=replace(server,'        if c.to_client.len() > 0 {\n            if !send(',
      '        if c.asset != 0 {\n'+
      '            if !send_file(mut c) { return false }\n'+
      '            if c.asset != 0 { return true }\n'+
      '        } else if c.to_client.len() > 0 {\n            if !send(')
  }
  if(has('reply')){
    server=replace(server,/    c.to_client.resize\(n, 0\)[^]*?(?=    c.deadline = now)/,read('reply.blood'))
  }
  if(has('path')){
    // Ordinary and escaped paths now share the production Blood parser.
    let http=code['http.blood']
    // The packager has resolved redirects on canonical public URLs. Only a
    // shadowed path or a different slash form has to consult the renderer.
    http=replace(http,'    let req = RequestHead {',
      '    if id == "__add" || id == "__strip" {\n'+
      '        let end = std.bytes.find_byte(target, 0, target.len, \'?\')\n'+
      '        let slash = end > 1 && target[end - 1] == \'/\'\n'+
      '        id = if slash == (id == "__add") { "__public" } else { "__check" }\n'+
      '    }\n    let req = RequestHead {')
    http=replace(http,'    send.push_bytes(bytes[0..last])\n    send.push_str(" HTTP/1.1\\r\\n")',
      '    let forward = req.id != "__assets" && req.id != "__public"\n'+
      '    if forward { send.push_bytes(bytes[0..last]); send.push_str(" HTTP/1.1\\r\\n") }')
    http=replace(http,'if copy { send.push_bytes','if forward && copy { send.push_bytes')
    http=replace(http,'    if req.close { send.push_str','    if !forward { return req }\n    if req.close { send.push_str')
    code['http.blood']=http
  }
  if(has('head')&&variant!=='wired'){
    asset=replace(asset,'    media: str,\n    cache: str,','    identity: str,\n    encoded: str,')
    asset=replace(asset,'pub fn load_routes()',read('prefix.blood')+'\npub fn load_routes()')
    asset=replace(asset,'                media: fields[4].clone(), cache: fields[5].clone(), raw: id, zipped: zipped,',
      '                identity: asset_header(fields[4], fields[5], id, zipped > 0, false),\n'+
      '                encoded: if zipped > 0 { asset_header(fields[4], fields[5], zipped, true, true) } else { "" },\n'+
      '                raw: id, zipped: zipped,')
    asset=replace(asset,/    c.to_client.push_str\("HTTP\/1\.1 200 OK[^]*?(?=    if !c.request.head_only)/,
      '    if compressed { c.to_client.push_str(file.encoded) }\n'+
      '    else { c.to_client.push_str(file.identity) }\n'+
      '    c.to_client.push_str("X-Vessel-Request-Id: ${c.request_id}\\r\\n")\n'+
      '    if c.request.close { c.to_client.push_str("Connection: close\\r\\n") }\n'+
      '    c.to_client.push_str("\\r\\n")\n'+
      '    let item = if compressed { file.zipped } else { file.raw }\n')
  }
  let loop=code['server.blood']
  loop=replace(loop,'listener: std.os.Fd, now: u64)','listener: std.os.Fd, now: u64, limit: u64)')
  loop=replace(loop,'for _ in 0..64 {','for _ in 0..limit {')
  loop=replace(loop,'accept_ready(mut runtime, mut server, mut p, listener, now)','accept_ready(mut runtime, mut server, mut p, listener, now, 64)')
  loop=replace(loop,'priv fn dispatch_event(',read('drain.blood')+'\npriv fn dispatch_event(')
  loop=replace(loop,'server.stop_after = now + 2000000000',
    'server.stop_after = now + 2000000000\n                admit_pending(mut runtime, mut server, mut p, listener, now)')
  code['server.blood']=loop
  code['transport.blood']=server+'\n'+read('pending.blood')
  code['static.blood']=asset
  return recipe
}
