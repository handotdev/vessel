import { cloneElement, isValidElement } from 'react'
import { wrapLayouts } from './tree.mjs'

// Called only on compiler-proven server shells. Keep the surrounding React
// tree intact, including metadata, forms, images and interactive roots.
const containers = new Set('article aside dd div dl main nav ol section tbody ul'.split(' '))
const tags = new Set(('article aside b blockquote code dd div dl dt em figcaption figure footer ' +
  'h1 h2 h3 h4 h5 h6 header i li main nav ol p section small span strong td th time tr ul').split(' '))
const fields = /^(?:id|role|title|className|(?:data|aria)-[a-z][a-z0-9_-]*)$/
const unsafe = /[&<>"']/
const entities = { '&':'&amp;', '<':'&lt;', '>':'&gt;', '"':'&quot;', "'":'&#x27;' }
const entity = key => entities[key]
const escape = s => typeof s !== 'string' || !unsafe.test(s) ? s : s.replace(/[&<>"']/g,entity)

// A row can contain only ordinary host elements and primitive children.
// Abort the entire list on the first unsupported value. Nothing has been
// streamed or attached yet and React can still render the original tree.
function rows(items) {
  let html = '', text = false
  function emit(item,depth) {
    if (item == null || typeof item === 'boolean' || item === '') return true
    if (typeof item === 'string' || typeof item === 'number') {
      if (text) html += '<!-- -->'
      html += escape(item)
      text = true
      return true
    }
    if (depth > 64) return false
    if (Array.isArray(item)) {
      for (let i = 0; i < item.length; i++) if (!emit(item[i],depth+1)) return false
      return true
    }
    if (!isValidElement(item) || !tags.has(item.type)) return false
    const {type,props} = item
    html += '<' + type
    for (const key in props) {
      if (key === 'children' || !Object.hasOwn(props,key)) continue
      const value = props[key]
      if (!fields.test(key) || typeof value !== 'string' && typeof value !== 'number') return false
      html += ' ' + (key === 'className' ? 'class' : key) + '="' + escape(value) + '"'
    }
    html += '>'
    text = false
    if (!emit(props.children,depth+1)) return false
    text = false
    html += '</' + type + '>'
    return true
  }
  for (const item of items) {
    if (!isValidElement(item) || !emit(item,0)) return
  }
  return html
}

// Only compiler-proven, layout-free views of validated loader data enter
// here. If React owns any part of the output (including metadata or form
// fields), give it the original elements without calling the page twice.
export function renderDocumentBody(components, data, render) {
  const component = components[0].default
  const view = component({ data })
  const html = rows([view])
  if (html === undefined) return render(wrapLayouts(components,view))
  return '<div id="bless">' + html + '</div>'
}

export function compactLists(view, depth = 0) {
  if (depth > 48 || !isValidElement(view) || !containers.has(view.type)) return view
  const children = view.props.children
  if (Array.isArray(children)) {
    if (children.length >= 4) {
      const __html = rows(children)
      if (__html !== undefined) return cloneElement(view,{children:undefined,dangerouslySetInnerHTML:{__html}})
    }
    if (children.length > 16) return view
    let result
    for (let i = 0; i < children.length; i++) {
      const child = compactLists(children[i],depth+1)
      if (child !== children[i]) (result ??= children.slice())[i] = child
    }
    return result ? cloneElement(view,null,...result) : view
  }
  const next = compactLists(children,depth+1)
  return next === children ? view : cloneElement(view,null,next)
}
