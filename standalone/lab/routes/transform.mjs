import {join} from 'node:path'
import {text,replace,root} from '../../vessel/shared.mjs'

export const local=file=>join(import.meta.dirname,file)
export const indexCode=local('index.blood')
export const original=join(root,'native/src/routes.blood')
export function indexed(source=text(original),index=text(indexCode)){
  let s=replace(source,'    dynamic: Vec<Pattern>,','    dynamic: Vec<Pattern>,\n    index: RouteIndex = RouteIndex {},')
  s=replace(s,'    .Some(move result)','    result.index = compile_index(result.dynamic)\n    .Some(move result)')
  s=replace(s,'\n    let parts = path.split("/")','\n    let parts = path.split("/")\n    if !routes.index.links.is_empty() { return indexed_choice(routes, parts) }')
  return s+'\n'+index
}
export function library(){
  const before=text(original)
  const slow=before.slice(before.indexOf('pub fn choose('),before.indexOf('test "path decoding'))
  const production=replace(slow,'pub fn choose(','priv fn production_choice(')
  let reference=replace(slow,'pub fn choose(','priv fn ordered_choice(')
  reference=replace(reference,/    if routes\.dynamic\.len\(\) == 1 \{[^]*?\n    \}\n/,'')
  reference=replace(reference,'    if !routes.lookup.active.is_empty() { return indexed_match(routes, parts) }','')
  return indexed(before)+'\n'+production+'\n'+reference+'\n@derive(Copy)\npub struct StaticFile {}\n'
}
