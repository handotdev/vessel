import { cloneElement, createElement, isValidElement } from 'react'
import { serialize } from './serialize.mjs'
import { pageElement, wrapLayouts } from './tree.mjs'

// Only the compiler-proven, hook-free JSX shell is evaluated here. Each
// interactive component is rendered by React as the root of its own tree.
// The host remains an ordinary element from the original JSX. Its inner
// HTML comes exclusively from React's server renderer.
export function renderWidgets(components, data, actionData, count, render, layers, lists, prepared) {
  const page = components.at(-1)
  const props = page.action ? {data,actionData,pending:false} : {data}
  const islands = []
  function shell() {
    const view = visit(page.default(props))
    return lists ? lists(view) : view
  }
  // Only call components whose JSX shells were proved by the compiler.
  // A distinct placeholder preserves the layout's children position even
  // if its only child is itself a React component.
  function layer(index) {
    const component = components[index].default
    const last = index === components.length - 1
    if (!layers.includes(index))
      return last ? prepared ?? pageElement(component,props,lists) : createElement(component,null,layer(index+1))
    if (last) return shell()
    const slot = { next:index+1 }
    return visit(component({children:slot}),slot)
  }
  function visit(item, slot) {
    if (slot && item === slot) return layer(slot.next)
    if (!slot && islands.length === count) return item
    if (Array.isArray(item)) {
      let copy
      for (let i = 0; i < item.length && (slot || islands.length < count); i++) {
        const value = visit(item[i],slot)
        if (item[i] !== value) (copy ??= item.slice())[i] = value
      }
      return copy ?? item
    }
    if (!isValidElement(item)) return item
    const child = item.props.children
    if (isValidElement(child) && typeof child.type === 'function') {
      const index = islands.length
      // A missing optional field and a prop explicitly set to undefined
      // are distinguishable. A one-item entry preserves the latter.
      const keys = Object.keys(child.props)
      islands.push(keys.length ? keys.map(key =>
        child.props[key] === undefined ? [key] : [key,child.props[key]]) : [])
      const __html = render(child, {identifierPrefix:'v' + index + '-'})
      return cloneElement(item, {
        'data-vessel-root':String(index), children:undefined, dangerouslySetInnerHTML:{__html}
      })
    }
    const children = visit(child,slot)
    if (child === children) return item
    // These are fixed JSX siblings. Keep React's static-children key checks.
    return Array.isArray(children) ? cloneElement(item,null,...children) : cloneElement(item,null,children)
  }
  const view = layers ? layer(0) : shell()
  if (islands.length !== count) throw new Error('The page no longer matches its compiled interactive components. Rebuild it.')
  const markup = render(wrapLayouts(layers ? [] : components,view))
  // One control with no props has a fixed wire format. A prop explicitly
  // set to undefined still has an entry and goes through the full encoder.
  const state = count === 1 && islands[0].length === 0 ? '{"islands":[[]]}' : serialize({islands})
  return { markup, state }
}
