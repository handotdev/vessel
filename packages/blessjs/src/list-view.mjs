import { cloneElement, createElement, isValidElement } from 'react'
import { tags, fields } from './list-shape.mjs'
import { wrapLayouts } from './tree.mjs'

// Called only on compiler-proven server shells. Keep the surrounding React
// tree intact, including metadata, forms, images and interactive roots.
const containers = new Set('article aside dd div dl main nav ol section tbody ul'.split(' '))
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

// Fill the text around a list once per render. Missing fields and empty
// neighbors must keep React's normal child and text separator behavior.
function pageText(parts, data, tail) {
  let result = ''
  for (const part of parts) {
    if (!Object.hasOwn(data,part.key)) return
    const value = data[part.key]
    if (typeof value !== 'number' &&
        (typeof value !== 'string' || value === '' && part.neighbor)) return
    result += part.before + escape(value)
  }
  return result + tail
}

// The caller passes the private, validated loader snapshot. A different
// shape on a later request can still fall back to the original component.
// Never interpret a value as a tag, attribute name or markup.
const standardMap = Array.prototype.map
const standardFixed = Number.prototype.toFixed
export function renderListPlan(plan, data, documentRoot = false) {
  if (!data || !Object.hasOwn(data,plan.source) ||
      Array.prototype.map !== standardMap || Number.prototype.toFixed !== standardFixed) return
  const items = data[plan.source]
  // A whole document can write the empty container or any number of rows.
  // In a layout, keep small lists with React to avoid an extra wrapper.
  if (!Array.isArray(items) || (!documentRoot && items.length < 4)) return
  const fields = plan.fields
  let html = plan.leading ? pageText(plan.leading,data,plan.before) : plan.before
  const after = plan.trailing ? pageText(plan.trailing,data,plan.after) : plan.after
  if (html === undefined || after === undefined) return
  for (let i = 0; i < items.length; i++) {
    const row = items[i]
    if (!row || typeof row !== 'object' || Array.isArray(row)) return
    if (plan.key && (!Object.hasOwn(row,plan.key) ||
        typeof row[plan.key] !== 'number' && typeof row[plan.key] !== 'string')) return
    html += plan.start
    for (let j = 0; j < fields.length; j++) {
      const field = fields[j]
      if (!Object.hasOwn(row,field.key)) return
      const value = row[field.key]
      if (typeof value === 'number') {
        // Finite numbers come from the checked snapshot. A formatted
        // value is still text and must pass through the same escaping.
        if (field.divisor === undefined) html += value
        else {
          const label = (value / field.divisor).toFixed(field.digits)
          if (typeof label !== 'string') return
          html += escape(label)
        }
      } else if (typeof value === 'string' && field.divisor === undefined &&
                 (value !== '' || !field.neighbor)) html += escape(value)
      else return
      html += field.after
    }
  }
  // A compiler-checked, attribute-free root can be the whole page.
  // Keep React in charge of layout composition and interactive roots.
  if (documentRoot)
    return '<div id="bless"><' + plan.root + '>' + html + after + '</' + plan.root + '></div>'
  return createElement(plan.root,{dangerouslySetInnerHTML:{__html:html+after}})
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
