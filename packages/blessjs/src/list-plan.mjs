import { tags, fields } from './list-shape.mjs'

// A server page can reuse the literal parts of a mapped list. Build a
// data-only plan for a single unconditional map, with no app code to run.
// Call only after staticView proves that the full page is inert.
const simpleText = /^[^<>&"'\u0000-\u001f\u007f\u2028\u2029]+$/
const identifier = item => item?.type === 'Identifier' ? item.name : undefined
function field(item, owner) {
  if (!owner || item?.type !== 'MemberExpression' || item.computed || identifier(item.object) !== owner) return
  const key = identifier(item.property)
  if (key && !['prototype','__proto__','constructor'].includes(key)) return key
}

export function listPlan(ast, source) {
  const fn = ast.program.body.find(item=>item.type==='ExportDefaultDeclaration')?.declaration
  const props = fn?.params?.[0], binding = props?.properties?.[0]
  if (source.length > 65536 || props?.type !== 'ObjectPattern' || props.properties.length !== 1 ||
      !binding.shorthand || identifier(binding.value) !== 'data') return
  let root = fn.body
  if (root.type === 'BlockStatement') {
    if (root.body.length !== 1 || root.body[0].type !== 'ReturnStatement') return
    root = root.body[0].argument
  }
  if (root?.type !== 'JSXElement' || root.openingElement.attributes.length) return
  let html = '', row, plan
  // A page may print the visitor's name before a list or totals after it.
  // Store only literal markup and property names in the build manifest.
  const leading = [], trailing = []
  // An insertion may read one property or format a number with a
  // literal precision. Text boundaries use React's separator comment.
  function insert(expr, neighbor) {
    let key = field(expr,row), divisor, digits
    if (!key && expr?.type==='CallExpression' && expr.callee.type==='MemberExpression' &&
        !expr.callee.computed && identifier(expr.callee.property)==='toFixed' && expr.arguments.length===1) {
      const [precision] = expr.arguments
      if (precision.type !== 'NumericLiteral' || !Number.isInteger(precision.value) || precision.value>100) return false
      digits = precision.value
      const x = expr.callee.object
      divisor = 1
      if (x.type === 'BinaryExpression' && x.operator === '/' && x.right.type === 'NumericLiteral' &&
          Number.isSafeInteger(x.right.value) && x.right.value>0) {
        key = field(x.left,row)
        divisor = x.right.value
      } else key = field(x,row)
    }
    if (!key) return false
    if (plan.fields.length) plan.fields.at(-1).after = html
    else plan.start = html
    if (plan.fields.length >= 64) return false
    plan.fields.push({key,neighbor,divisor,digits})
    html = ''
    return true
  }
  function repeat(call) {
    const {callee,arguments:args} = call
    if (plan || callee.type !== 'MemberExpression' || callee.computed ||
        identifier(callee.property) !== 'map' || args.length !== 1) return false
    const list = field(callee.object,'data'), [item] = args
    if (!list || item.type !== 'ArrowFunctionExpression' || item.async || item.params.length !== 1 ||
        item.body.type !== 'JSXElement') return false
    row = identifier(item.params[0])
    if (!row) return false
    plan = {source:list,before:html,fields:[]}
    html = ''
    if (!element(item.body,true) || !plan.fields.length) return false
    plan.fields.at(-1).after = html
    html = ''
    row = undefined
    return true
  }
  function element(node, repeated = false) {
    const {name,attributes} = node.openingElement
    if (name.type !== 'JSXIdentifier' || !tags.has(name.name)) return false
    if (node !== root) html += '<'+name.name
    const used = new Set()
    for (const attr of attributes) {
      if (attr.type !== 'JSXAttribute' || attr.name.type !== 'JSXIdentifier') return false
      const key = attr.name.name
      if (used.has(key)) return false
      used.add(key)
      const value = attr.value
      if (key === 'key' && row && repeated) {
        const property = field(value?.expression,row)
        if (!property) return false
        plan.key = property
        continue
      }
      if (!fields.test(key)) return false
      html += ' '+(key==='className'?'class':key)+'="'
      if (value?.type === 'StringLiteral' && simpleText.test(value.value) &&
          source.slice(value.start+1,value.end-1) === value.value) html += value.value
      else if (!row || !insert(value?.expression,false)) return false
      html += '"'
    }
    if (node !== root) html += '>'
    const children = node.children.filter(c=>c.type!=='JSXText'||!/^[\t \r\n]*[\r\n][\t \r\n]*$/.test(source.slice(c.start,c.end)))
    let text = false, previous
    function separator() {
      if (!text) return
      // React inserts a separator only between nonempty text children.
      // Mark both sides so an empty expression falls back to React.
      if (previous) previous.neighbor = true
      html += '<!-- -->'
    }
    for (const child of children) {
      if (child.type === 'JSXElement') {
        if (!element(child)) return false
        text = false
        previous = undefined
      } else if (child.type === 'JSXText') {
        if (!simpleText.test(child.value) || child.value!==source.slice(child.start,child.end)) return false
        if (text && !previous) return false
        separator()
        html += child.value
        text = true
        previous = undefined
      } else if (child.type === 'JSXExpressionContainer') {
        if (!row && child.expression.type === 'CallExpression') {
          if (children.length !== 1 || !repeat(child.expression)) return false
          continue
        }
        separator()
        if (row) {
          if (!insert(child.expression,text)) return false
          previous = plan.fields.at(-1)
        } else {
          const key = field(child.expression,'data')
          if (!key || leading.length + trailing.length >= 32) return false
          previous = {key,neighbor:text,before:html}
          if (plan) trailing.push(previous)
          else leading.push(previous)
          html = ''
        }
        text = true
      } else return false
    }
    if (node !== root) html += '</'+name.name+'>'
    return true
  }
  if (!element(root) || !plan) return
  if (leading.length) plan.leading = leading
  if (trailing.length) plan.trailing = trailing
  return {...plan,root:root.openingElement.name.name,after:html}
}
