import { createElement } from 'react'

// Keep evaluation inside React, at the same point in the layout tree.
function ListPage({component,props,lists}) {
  return lists(component(props))
}

export function pageElement(component,props,lists) {
  return lists ? createElement(ListPage,{component,props,lists}) : createElement(component,props)
}

export function pageTree(components, data, actionData, lists) {
  const page = components.at(-1)
  const view = pageElement(page.default, page.action ? { data, actionData, pending:false } : { data }, lists)
  return wrapLayouts(components,view)
}

export function wrapLayouts(components,tree) {
  for (let i = components.length - 2; i >= 0; i--)
    tree = createElement(components[i].default, null, tree)
  // React puts hoisted tags before this root. Scripts with handlers stay inside it.
  return createElement('div', { id:'bless' }, tree)
}
